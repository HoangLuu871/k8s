# Module 09 — Production

You can deploy apps. Now let's make them *production-grade*: shipped automatically,
resilient to node failures and upgrades, cost-aware, and recoverable after a disaster.
This module ties everything together into how real teams run Kubernetes.

## Learning objectives

By the end you can:

- Build a CI/CD pipeline that goes build → push image → deploy.
- Explain the GitOps model and write an ArgoCD `Application`.
- Choose between managed (EKS/GKE/AKS) and self-hosted clusters.
- Make workloads reliable with PodDisruptionBudgets, replicas, anti-affinity, and graceful shutdown.
- Upgrade clusters and drain nodes safely, respecting version skew.
- Right-size requests, autoscale, and isolate tenants with ResourceQuota.
- Back up etcd and the cluster (Velero) for disaster recovery.
- Walk a production readiness checklist.

---

## 1. CI/CD for Kubernetes

📌 CI/CD turns a `git push` into a running deployment with no manual `kubectl` typing.

The pipeline has three stages:

1. **Build** — build a Docker image from your source.
2. **Push** — push the image to a registry (GHCR, Docker Hub, ECR, GCR, ACR), tagged
   with the **git SHA** so every build is immutable and traceable.
3. **Deploy** — update the cluster to run the new image, via `kubectl set image`,
   `kubectl apply`, or `helm upgrade`.

⚠️ Never deploy `:latest` in production. `:latest` is mutable — you cannot tell which
code is running, and rollbacks become guesswork. Tag by git SHA.

Here is a complete GitHub Actions workflow (also saved as
[`09-github-actions.yaml`](../../manifests/labs/09-github-actions.yaml)):

```yaml
name: build-and-deploy
on:
  push:
    branches: ["main"]
env:
  REGISTRY: ghcr.io
  IMAGE_NAME: ${{ github.repository }}
jobs:
  build-push-deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - name: Log in to registry
        uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - name: Build and push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: |
            ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:${{ github.sha }}
            ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:latest
      - uses: azure/setup-kubectl@v4
        with:
          version: "v1.31.0"
      - name: Configure kubeconfig
        run: |
          mkdir -p "$HOME/.kube"
          echo "${{ secrets.KUBE_CONFIG_DATA }}" | base64 -d > "$HOME/.kube/config"
      - name: Deploy
        run: |
          kubectl set image deployment/my-app \
            web=${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:${{ github.sha }} -n production
          kubectl rollout status deployment/my-app -n production --timeout=120s
```

`kubectl rollout status` blocks until the rollout succeeds, so the pipeline fails loudly
if the new version never becomes healthy.

---

## 2. GitOps

**Push-based** CI/CD (above) gives the pipeline cluster credentials and it pushes changes
in. **GitOps** flips this: a controller *inside* the cluster continuously pulls the desired
state from git and reconciles the cluster to match.

The GitOps model:

- **Git is the single source of truth.** The desired state of the cluster lives as manifests
  in a repo.
- **A controller syncs** the cluster to git. If someone hand-edits the cluster, the controller
  detects the **drift** and reverts it back to what git says.
- **Every change is a git commit** — reviewable, auditable, revertible with `git revert`.

Two dominant tools:

- **ArgoCD** — a controller plus a web UI that visualizes sync status and diffs. You define
  `Application` resources pointing at git repos.
- **Flux** — a set of controllers, GitOps-native, no built-in UI; configured entirely through CRDs.

Both are excellent. ArgoCD is friendlier to start with because of its UI.

An ArgoCD `Application` manifest:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: my-app
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/your-org/your-gitops-repo.git
    targetRevision: main
    path: manifests/production      # folder of manifests in the repo
  destination:
    server: https://kubernetes.default.svc   # the cluster ArgoCD runs in
    namespace: production
  syncPolicy:
    automated:
      prune: true        # delete resources removed from git
      selfHeal: true     # revert manual changes back to git state
    syncOptions:
      - CreateNamespace=true
```

With `selfHeal: true`, ArgoCD undoes any manual `kubectl edit`. With `prune: true`, deleting
a manifest from git deletes it from the cluster. This is the power *and* the discipline of GitOps.

---

## 3. Managed Kubernetes

Running the control plane (API server, etcd, scheduler, controller-manager) yourself is real
work: HA, upgrades, certificate rotation, etcd backups. **Managed Kubernetes** hands that to a
cloud provider.

| Provider | Service | Notes |
|----------|---------|-------|
| AWS | **EKS** | Control plane managed; you (or Fargate) manage nodes. Deep AWS integration. |
| Google | **GKE** | Most mature; Autopilot mode manages nodes for you too. |
| Azure | **AKS** | Free control plane; tight Azure AD / ACR integration. |

📌 With managed clusters the provider runs and upgrades the control plane. You still own your
workloads, node pools (unless fully "auto" mode), and configuration.

**Managed vs self-hosted:**

- **Choose managed** when you want to focus on apps, need HA control planes without the toil, or
  want native cloud load balancers, IAM, and storage. This is the default for most teams.
- **Choose self-hosted** (kubeadm, k3s, Talos) for on-prem/air-gapped environments, strict data
  residency, edge deployments, or when you need control-plane customization the provider won't allow.

---

## 4. Reliability

Production apps must survive node failures, upgrades, and deploys without dropping traffic.

### Multiple replicas + anti-affinity

Run **at least 2–3 replicas** so losing one Pod (or node) does not take the app down. Then spread
them across nodes and zones so a single node/zone failure can't kill them all:

```yaml
spec:
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone   # or kubernetes.io/hostname
      whenUnsatisfiable: DoNotSchedule
      labelSelector:
        matchLabels:
          app: my-app
```

`topologySpreadConstraints` is the modern replacement for pod anti-affinity — it's easier to reason
about and supports even spreading across zones.

### PodDisruptionBudget (PDB)

A PDB limits how many Pods can be down at once during **voluntary** disruptions (drains, upgrades,
autoscaler scale-down). It does **not** protect against involuntary disruptions (hardware failure,
OOM kill).

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: my-app
spec:
  minAvailable: 2          # or maxUnavailable: 1
  selector:
    matchLabels:
      app: my-app
```

⚠️ A PDB with `minAvailable` equal to your replica count will **block drains forever** — no Pod can
ever be evicted. Always leave headroom (e.g. `minAvailable: 2` for 3 replicas).

### Graceful shutdown & zero-downtime deploys

When a Pod is terminated, kubelet:

1. Removes the Pod from Service Endpoints (so new traffic stops arriving) **and** runs the `preStop`
   hook, roughly at the same time.
2. Sends **SIGTERM** to the container's main process.
3. Waits up to `terminationGracePeriodSeconds` (default 30s).
4. Sends **SIGKILL** if the process hasn't exited.

For zero downtime your app must:

- **Handle SIGTERM** — stop accepting new work, finish in-flight requests, then exit.
- Use a **`preStop` sleep** to bridge the small window where the Pod may still receive traffic before
  Endpoints propagate:

```yaml
lifecycle:
  preStop:
    exec:
      command: ["/bin/sh", "-c", "sleep 5"]
```

- Combined with a **readiness probe**, this ensures the rolling update only shifts traffic to Pods
  that are actually ready, and old Pods drain cleanly. That is what "zero-downtime deploy" means.

---

## 5. Cluster upgrades & node maintenance

To take a node out of service safely (for OS patching, hardware, or an upgrade):

```bash
$ kubectl cordon <node>     # mark unschedulable — no NEW pods land here
$ kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
                             # evict existing pods (respecting PDBs), reschedule elsewhere
# ... do maintenance ...
$ kubectl uncordon <node>   # mark schedulable again
```

- `cordon` stops new Pods scheduling; existing ones keep running.
- `drain` cordons **and** evicts Pods. Evictions honor PodDisruptionBudgets, so a well-configured
  PDB keeps your app available during the drain.
- `--ignore-daemonsets` is needed because DaemonSet Pods can't be rescheduled off the node.

📌 **Version skew:** upgrade the **control plane first**, then nodes. The kubelet may be up to
**3 minor versions behind** the API server (e.g. API v1.31, kubelet v1.28+), but **never ahead**.
Upgrade **one minor version at a time** — you cannot skip from v1.29 to v1.31 directly.

---

## 6. Cost & efficiency

Kubernetes bills for nodes, and nodes are sized to fit the **requests** you declare. Wrong requests
waste money or cause instability.

- **Right-size requests.** Set `requests` from observed real usage (use `kubectl top` or Prometheus).
  Requests that are too high strand capacity; too low causes CPU throttling and OOM kills. A good rule:
  set `requests` near the p50–p90 of real usage, and `limits` (memory) at a safe ceiling.
- **Autoscale:**
  - **HPA** scales Pod *replicas* on CPU/memory/custom metrics.
  - **VPA** recommends/adjusts Pod *requests*.
  - **Cluster Autoscaler / Karpenter** adds and removes *nodes* as Pods need them.
- **Multi-tenancy with ResourceQuota.** Give each team a namespace and cap its total consumption:

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: team-quota
  namespace: team-a
spec:
  hard:
    requests.cpu: "10"
    requests.memory: 20Gi
    limits.cpu: "20"
    limits.memory: 40Gi
    pods: "50"
```

Pair it with a `LimitRange` to set default requests/limits per Pod so users can't omit them.

---

## 7. Backup & disaster recovery

Two layers to back up:

- **etcd** — the cluster's brain; it holds *all* Kubernetes state. On self-managed clusters, snapshot
  it regularly:

```bash
$ ETCDCTL_API=3 etcdctl snapshot save snapshot.db \
    --endpoints=https://127.0.0.1:2379 \
    --cacert=/etc/kubernetes/pki/etcd/ca.crt \
    --cert=/etc/kubernetes/pki/etcd/server.crt \
    --key=/etc/kubernetes/pki/etcd/server.key
```

  On managed clusters (EKS/GKE/AKS) the provider backs up etcd for you.

- **Velero** — backs up Kubernetes objects **and** PersistentVolume data to object storage (S3, GCS).
  It can back up a whole namespace or cluster, restore into a new cluster (migration/DR), and run on
  a schedule:

```bash
$ velero backup create prod-daily --include-namespaces production
$ velero restore create --from-backup prod-daily
```

📌 A backup you have never restored is not a backup. Test restores regularly.

---

## 8. Production readiness checklist

Before you call a workload production-ready:

- [ ] **≥ 2 replicas**, spread across nodes/zones (`topologySpreadConstraints`).
- [ ] **PodDisruptionBudget** with headroom (won't block drains).
- [ ] **Resource `requests` and `limits`** set from real usage.
- [ ] **Liveness, readiness, (and startup) probes** configured.
- [ ] **Graceful shutdown**: SIGTERM handling + `preStop` + sane `terminationGracePeriodSeconds`.
- [ ] **Rolling update** strategy tuned (`maxUnavailable` / `maxSurge`).
- [ ] **HPA** (or manual scaling plan) for expected load.
- [ ] **Images pinned by digest/SHA**, pulled from a private registry; no `:latest`.
- [ ] **CI/CD or GitOps** pipeline — no manual `kubectl apply` to prod.
- [ ] **Secrets** managed properly (sealed-secrets / external secrets, not committed to git).
- [ ] **Monitoring & alerting** (Prometheus/Grafana) and centralized logs.
- [ ] **NetworkPolicies** restricting traffic; RBAC least-privilege.
- [ ] **Backups** (etcd + Velero) with a **tested** restore.
- [ ] **Runbook** for on-call: how to roll back, drain, and restore.

---

## 🧪 Lab 1 — PDB respected during a node drain

Requires a multi-node cluster (`kind create cluster --config` with workers, or a cloud cluster).

```bash
$ kubectl apply -f manifests/labs/09-pdb.yaml
$ kubectl get pods -o wide -l app=pdb-demo      # note which nodes they land on

# Pick a node that hosts a pdb-demo pod:
$ kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
```

Watch what happens: the drain evicts Pods **one at a time**, always keeping `minAvailable: 2` up.
If evicting the next Pod would drop below 2, the drain **waits** (you'll see "Cannot evict pod as it
would violate the pod's disruption budget"). Meanwhile new Pods are scheduled onto other nodes.

```bash
$ kubectl get pods -l app=pdb-demo -w     # in another terminal, watch the dance
$ kubectl uncordon <node>                  # restore the node when done
```

📌 You just watched the PDB guarantee availability during a voluntary disruption.

---

## 🧪 Lab 2 — CI workflow + ArgoCD app

**Part A — CI pipeline.** In any repo with a `Dockerfile`, drop the reference workflow into
`.github/workflows/deploy.yaml`:

```bash
$ mkdir -p .github/workflows
$ cp manifests/labs/09-github-actions.yaml .github/workflows/deploy.yaml
```

Edit `IMAGE_NAME` and the deploy step to match your app, add the `KUBE_CONFIG_DATA` secret in
GitHub → Settings → Secrets, then `git push` to `main` and watch the Actions tab build, push, and deploy.

**Part B — ArgoCD (optional).** Install ArgoCD and point an `Application` at the course manifests:

```bash
$ kubectl create namespace argocd
$ kubectl apply -n argocd \
    -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml

# Create an Application (edit repoURL/path to your fork of these manifests):
$ kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: course-app
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/your-org/k8s-course.git
    targetRevision: main
    path: manifests/labs
  destination:
    server: https://kubernetes.default.svc
    namespace: default
  syncPolicy:
    automated: { prune: true, selfHeal: true }
EOF

$ kubectl -n argocd get applications
```

Open the ArgoCD UI (`kubectl -n argocd port-forward svc/argocd-server 8080:443`) and watch it sync
the cluster to git. Try `kubectl delete` on a synced resource — `selfHeal` recreates it.

---

## Recap

- **CI/CD** ships code automatically: build → push (SHA-tagged) → deploy.
- **GitOps** makes git the source of truth; ArgoCD/Flux reconcile the cluster to it.
- **Managed** clusters (EKS/GKE/AKS) remove control-plane toil; self-host for on-prem/edge.
- **Reliability** = replicas + spread + **PDB** + graceful shutdown + probes.
- **Drain/cordon/uncordon** move Pods safely; respect **version skew** (control plane first, one minor at a time).
- **Right-size** requests, **autoscale** (HPA/VPA/Cluster Autoscaler), isolate with **ResourceQuota**.
- **Back up** etcd + Velero, and **test restores**.

## Self-check

1. Why tag images by git SHA instead of `:latest`?
2. What's the difference between push-based CI/CD and GitOps?
3. What does `selfHeal: true` do in an ArgoCD `Application`?
4. Which disruptions does a PDB protect against — and which does it *not*?
5. Why can a badly configured PDB block a node drain forever?
6. Put these in order for a cluster upgrade: nodes, control plane. What's the max kubelet version skew?
7. What two things does a `preStop` sleep + SIGTERM handling achieve during a rolling update?
8. Why is "a backup you've never restored" not really a backup?

---

➡️ Next: [10 — Fullstack Capstone](../10-fullstack-project/README.md)
