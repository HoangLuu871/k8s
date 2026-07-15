# Module 02 — Core Objects

In Module 01 you learned that a **Pod** is the smallest deployable unit in Kubernetes — but a bare Pod is fragile. If the node it runs on dies, or if you delete it, it is gone forever. Nothing recreates it, nothing scales it, and nothing gives it a stable network address.

This module introduces the three objects that turn fragile Pods into a resilient, scalable, reachable application: **ReplicaSets**, **Deployments**, and **Services**.

## Learning objectives

By the end of this module you will be able to:

- Explain what a ReplicaSet does and why you rarely create one directly.
- Create, scale, update, and roll back a Deployment.
- Understand the rolling update mechanics (`maxSurge` / `maxUnavailable`) and choose a strategy.
- Explain the problem Services solve and how selectors bind a Service to Pods.
- Expose a Deployment through a ClusterIP Service and resolve it by DNS from another Pod.

---

## 1. ReplicaSets

A **ReplicaSet** has exactly one job: keep a specified number of identical Pods running at all times. It watches the cluster and continuously reconciles reality against your desired state.

If you ask for 3 replicas and one Pod crashes, the ReplicaSet notices the count dropped to 2 and creates a replacement. If you somehow end up with 4, it deletes one. This continuous loop is the heart of Kubernetes: **declare the desired state, and a controller makes it true.**

A ReplicaSet identifies "its" Pods through a **label selector**:

```yaml
apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: web-rs
spec:
  replicas: 3
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web        # must match the selector above
    spec:
      containers:
        - name: nginx
          image: nginx:1.27
```

Any Pod carrying the label `app=web` is counted as belonging to this ReplicaSet — even a Pod you created by hand.

📌 **Key takeaway:** A ReplicaSet guarantees *"N copies of this Pod exist"* — nothing more. It does not know how to perform a version upgrade.

### Why you don't manage ReplicaSets directly

ReplicaSets have no concept of *change over time*. If you edit a ReplicaSet's image, existing Pods are **not** replaced — the new image only applies to Pods created afterward. There is no rolling update, no history, no rollback.

That missing capability is exactly what a **Deployment** provides. A Deployment manages ReplicaSets *for* you. In practice you almost never write a ReplicaSet by hand — you write a Deployment, and it creates and manages ReplicaSets behind the scenes.

⚠️ **Gotcha:** Once a selector is set on a ReplicaSet (or Deployment), it is **immutable**. You cannot change `spec.selector` on an existing object — you must delete and recreate it.

---

## 2. Deployments in depth

A **Deployment** is the object you will use for almost every stateless workload. It sits on top of ReplicaSets and adds declarative updates, rollout control, versioned history, and rollback.

Here is the full manifest we will use throughout this module (also saved at [`manifests/labs/02-deployment.yaml`](../../manifests/labs/02-deployment.yaml)):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app: web
spec:
  replicas: 3
  revisionHistoryLimit: 5
  selector:
    matchLabels:
      app: web
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: nginx
          image: nginx:1.27
          ports:
            - containerPort: 80
          resources:
            requests:
              cpu: "50m"
              memory: "64Mi"
            limits:
              cpu: "200m"
              memory: "128Mi"
```

### Creating and inspecting

```bash
kubectl apply -f manifests/labs/02-deployment.yaml

kubectl get deployments          # READY 3/3 when settled
kubectl get replicasets          # the Deployment created one RS
kubectl get pods -l app=web      # three Pods, names like web-<rs-hash>-<id>
```

Notice the ownership chain: **Deployment → ReplicaSet → Pods**. The Deployment created a ReplicaSet; the ReplicaSet created the Pods.

### Scaling

You can scale imperatively or declaratively:

```bash
kubectl scale deployment web --replicas=5      # imperative
# or edit replicas: 5 in the YAML and re-apply
```

The ReplicaSet immediately reconciles toward the new count. Scaling does **not** create a new revision — it is not a rollout, just a change in Pod count.

### The rollout process

When you change the Pod template (for example, a new image), the Deployment performs a **rollout**:

1. It creates a **new** ReplicaSet with the updated template.
2. It gradually scales the new ReplicaSet **up** and the old one **down**.
3. Throughout, it respects `maxSurge` and `maxUnavailable` so the app stays available.
4. When the new ReplicaSet reaches the desired count and the old one is at zero, the rollout is complete.

The old ReplicaSet is kept (scaled to 0) so you can roll back to it.

### Rolling updates: `maxSurge` and `maxUnavailable`

These two fields (under `strategy.rollingUpdate`) control the pace and safety of a rolling update. Both accept an absolute number or a percentage.

- **`maxSurge`** — how many Pods *above* the desired count may exist during the update. Higher = faster rollout, more temporary resource use.
- **`maxUnavailable`** — how many Pods *below* the desired count may be unavailable during the update. `0` means never drop capacity.

In our manifest, `maxSurge: 1` and `maxUnavailable: 0` mean: bring up one extra new Pod, wait for it to become Ready, then retire one old Pod — capacity never dips below 3. This is the safest common setting.

📌 **Key takeaway:** `maxUnavailable: 0` keeps full capacity during updates but requires room for at least one surge Pod. If both were `0`, the rollout could never make progress.

### Deployment strategies: `RollingUpdate` vs `Recreate`

`spec.strategy.type` has two options:

| Strategy | Behavior | Use when |
| --- | --- | --- |
| `RollingUpdate` (default) | Incrementally replace old Pods with new ones; both versions run briefly. | Stateless apps that tolerate two versions running at once. Zero-downtime. |
| `Recreate` | Terminate **all** old Pods first, then create new ones. | Apps that cannot run two versions simultaneously (e.g. exclusive DB migration, single-writer lock). Causes downtime. |

### Rollback: `history`, `undo`, `status`

Deployments keep a revision history, which makes recovery from a bad release trivial:

```bash
kubectl rollout status deployment/web        # watch a rollout until it finishes
kubectl rollout history deployment/web       # list revisions
kubectl rollout history deployment/web --revision=2   # detail of one revision

kubectl rollout undo deployment/web          # roll back to the previous revision
kubectl rollout undo deployment/web --to-revision=2   # roll back to a specific one
```

`kubectl rollout undo` simply scales the previous ReplicaSet back up and the current one down — the same mechanics as a forward rollout, in reverse.

⚠️ **Gotcha:** By default the change-cause is not recorded. Apply with `kubectl apply -f file --record` is deprecated; instead annotate meaningfully, e.g. `kubectl annotate deployment/web kubernetes.io/change-cause="image v1.28"` so `rollout history` shows useful context.

### `revisionHistoryLimit`

Every rollout leaves behind an old (scaled-to-zero) ReplicaSet. `revisionHistoryLimit` (default **10**) caps how many old ReplicaSets are retained for rollback. Older ones are garbage-collected. Setting it to `5` (as we did) keeps a reasonable rollback window without cluttering the cluster. Setting it to `0` disables rollback entirely.

---

## 3. Services

### The problem Services solve

Pods are **ephemeral**. Every time a Pod is rescheduled, updated, or scaled, it gets a **new IP address**. During the rolling update above, all three Pod IPs changed. So how does another component reliably reach "the web app" when the set of Pods — and their IPs — is constantly shifting?

A **Service** solves this by providing a **stable virtual IP** and a **stable DNS name** that stay constant no matter how the backing Pods come and go. Clients talk to the Service; the Service load-balances across whatever healthy Pods currently match its selector.

### How selectors map a Service to Pods

A Service selects Pods the same way a ReplicaSet does — by label selector:

```yaml
spec:
  selector:
    app: web
```

Kubernetes continuously watches for Pods matching `app=web` that are **Ready**, and registers their IP:port as the Service's backends. Add a Pod with that label and it joins the pool automatically; remove one and it drops out. No manual wiring.

### ClusterIP in detail

`ClusterIP` is the default Service type. It allocates a stable virtual IP from the cluster's service CIDR, reachable **only from inside the cluster**. That IP does not belong to any Pod or node — it is a virtual address that kube-proxy (or the CNI's service implementation) programs into every node so traffic to it is transparently load-balanced to a backend Pod.

Alongside the IP, Kubernetes creates a **DNS record**. For a Service named `web` in namespace `default`, the fully-qualified name is:

```
web.default.svc.cluster.local
```

From a Pod in the *same* namespace, the short name `web` resolves too. This DNS name is the stable handle your apps should use — never a Pod IP.

Here is the full ClusterIP Service (saved at [`manifests/labs/02-service.yaml`](../../manifests/labs/02-service.yaml)):

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web
  labels:
    app: web
spec:
  type: ClusterIP
  selector:
    app: web
  ports:
    - name: http
      protocol: TCP
      port: 80          # the port the Service listens on
      targetPort: 80    # the port on the Pod to forward to
```

`port` is what clients connect to on the Service; `targetPort` is the container port traffic is forwarded to. They are often the same but need not be.

### Endpoints

How does a Service know which Pod IPs to route to? Kubernetes maintains a companion object — an **EndpointSlice** (the modern replacement for the older `Endpoints` object) — listing the IP:port of every Ready Pod matching the selector.

```bash
kubectl get endpointslices -l kubernetes.io/service-name=web
kubectl get endpoints web       # legacy view, still works
```

📌 **Key takeaway:** A Service is just a stable front door. The **selector → EndpointSlice → Pod IPs** chain is what makes it point at the right, currently-healthy Pods. If your selector matches no Ready Pods, the endpoint list is empty and connections fail.

⚠️ **Gotcha:** A common mistake is a mismatch between the Service `selector` and the Pod labels. If they don't match exactly, the Service has zero endpoints and silently drops traffic — with no error on the Service object itself. Always check `kubectl get endpoints <svc>`.

> Other Service types — **NodePort**, **LoadBalancer** — and the **Ingress** object let you expose apps *outside* the cluster. Those are covered in **Module 04**. For in-cluster communication, ClusterIP is all you need.

---

## 4. Deployment + Service together

The two objects have complementary jobs and are designed to work as a pair:

- The **Deployment** keeps N healthy Pods running and handles version changes.
- The **Service** gives those Pods one stable IP and DNS name, load-balancing across them.

The glue between them is the **shared label** `app: web`:

```
Deployment (template labels app=web)
      │ creates
      ▼
   Pods (labeled app=web)  ◄────────── selected by ──────────  Service (selector app=web)
```

Because both reference the same label, you can independently scale the Deployment, roll it forward, or roll it back — and the Service automatically follows the current set of Ready Pods. Clients keep hitting `web.default.svc.cluster.local` and never notice the churn underneath.

---

## 🧪 Lab 1 — Deploy, scale, rolling update, rollback

**Goal:** deploy an app, scale it, update its image with a rolling update, then roll back.

```bash
# 1. Deploy
kubectl apply -f manifests/labs/02-deployment.yaml
kubectl rollout status deployment/web
kubectl get pods -l app=web

# 2. Scale to 5 and back to 3
kubectl scale deployment web --replicas=5
kubectl get pods -l app=web -w        # watch two new Pods appear, then Ctrl+C
kubectl scale deployment web --replicas=3

# 3. Rolling update to a new image
kubectl set image deployment/web nginx=nginx:1.28
kubectl annotate deployment/web kubernetes.io/change-cause="upgrade to nginx 1.28"
kubectl rollout status deployment/web       # watch the rollout complete
kubectl get replicasets                     # old RS at 0, new RS at 3

# 4. Inspect history
kubectl rollout history deployment/web

# 5. Roll back to the previous revision
kubectl rollout undo deployment/web
kubectl rollout status deployment/web
kubectl describe deployment web | grep -i image    # confirm nginx:1.27 again
```

**What to observe:** during step 3, run `kubectl get pods -l app=web` in another terminal. With `maxSurge: 1` / `maxUnavailable: 0`, you always see at least 3 Ready Pods — one extra spins up before an old one is removed.

---

## 🧪 Lab 2 — Create a Service and verify DNS resolution

**Goal:** expose the Deployment with a ClusterIP Service and resolve it by DNS from a separate Pod.

```bash
# 1. Create the Service (Deployment from Lab 1 must still be running)
kubectl apply -f manifests/labs/02-service.yaml
kubectl get service web
kubectl get endpoints web        # should list three Pod IPs on :80

# 2. Launch a throwaway client Pod in the same namespace
kubectl run client --image=busybox:1.36 --restart=Never -it --rm -- sh

# --- inside the client Pod shell ---
nslookup web                                   # resolves the short name
nslookup web.default.svc.cluster.local         # the FQDN
wget -qO- http://web                           # hits the Service, load-balanced to a Pod
wget -qO- http://web.default.svc.cluster.local # same via FQDN
exit
```

**What to observe:** `nslookup` returns the Service's stable ClusterIP — not a Pod IP. Repeated `wget` calls are load-balanced across the backing Pods. Now delete one Pod (`kubectl delete pod <name>`); the Deployment recreates it, the EndpointSlice updates, and the Service keeps serving without you touching anything.

⚠️ **Gotcha:** If `wget` hangs or `endpoints` is empty, the Service selector doesn't match the Pod labels, or the Pods aren't Ready. Check `kubectl get endpoints web` and compare the Service `selector` with the Pod labels (`kubectl get pods --show-labels`).

---

## Recap

- A **ReplicaSet** keeps N identical Pods alive via a label selector, but has no notion of updates — so you rarely create one directly.
- A **Deployment** manages ReplicaSets to give you declarative updates, scaling, versioned history, and rollback.
- **Rolling updates** replace Pods gradually; `maxSurge` / `maxUnavailable` tune speed vs. availability. `Recreate` trades downtime for never running two versions at once.
- `kubectl rollout status | history | undo` drive and reverse rollouts; `revisionHistoryLimit` caps how many old ReplicaSets are kept for rollback.
- A **Service** gives ephemeral Pods a stable virtual IP and DNS name; a **selector** binds it to Pods, and an **EndpointSlice** tracks the current Ready backends.
- **ClusterIP** exposes an app inside the cluster; Deployment + Service work together through a shared label.

## Self-check

1. Why can't you perform a rolling update by editing a ReplicaSet directly?
2. With `replicas: 3`, `maxSurge: 1`, `maxUnavailable: 0`, how many Pods can exist at the peak of a rolling update, and how many are guaranteed Ready?
3. When would you choose the `Recreate` strategy over `RollingUpdate`?
4. What command rolls a Deployment back to revision 2, and what does it do to the ReplicaSets under the hood?
5. A Service has no endpoints even though Pods are running. What are the two most likely causes?
6. What is the FQDN of a Service named `api` in the `payments` namespace, and why should apps use it instead of a Pod IP?

---

➡️ Next: [03 — Config & Storage](../03-config-storage/README.md)
