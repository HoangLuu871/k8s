# Module 01 — Fundamentals

This module builds your mental model of Kubernetes from the ground up. By the end you
will be able to read and write Kubernetes manifests, understand what a Pod really is,
and drive a cluster confidently with `kubectl`.

## Learning objectives

- Explain the Kubernetes object model: `apiVersion`, `kind`, `metadata`, `spec`, `status`.
- Understand that **everything in Kubernetes is an API object** stored in etcd and reconciled by controllers.
- Describe Pods in depth: single vs multi-container Pods, the Pod lifecycle and phases.
- Master the core `kubectl` verbs and output/inspection flags.
- Write YAML manifests by hand and understand declarative vs imperative workflows.
- Use labels, selectors, and annotations correctly.
- Understand namespaces and how they scope resources.

---

## 1. The Kubernetes object model

Kubernetes is, at its core, a **declarative API server backed by a database (etcd)**.
You describe the *desired state* of the world as objects, and a set of **controllers**
continuously work to make the *actual state* match. This loop is called
**reconciliation**.

📌 **Key takeaway:** You almost never tell Kubernetes to *do* something step by step.
You declare *what you want to exist*, and the control plane figures out the *how*.

### Every object has the same four top-level fields

No matter what kind of resource you are describing — a Pod, a Deployment, a Service, a
ConfigMap — the manifest always has the same skeleton:

```yaml
apiVersion: v1          # which API group + version defines this object
kind: Pod               # the type of object
metadata:               # identity: name, namespace, labels, annotations
  name: my-pod
spec:                   # desired state — what YOU want
  containers: [...]
status:                 # actual state — what Kubernetes REPORTS (read-only)
  phase: Running
```

- **`apiVersion`** — Objects live in *API groups*. The core group has no name and uses
  bare versions like `v1` (Pods, Services, ConfigMaps, Namespaces). Other groups are
  namespaced, e.g. `apps/v1` (Deployments, StatefulSets), `batch/v1` (Jobs),
  `networking.k8s.io/v1` (Ingress). The version (`v1`, `v1beta1`, `v1alpha1`) signals
  stability.
- **`kind`** — The object type. `apiVersion` + `kind` together tell the API server
  exactly which schema to validate against.
- **`metadata`** — Identity and organization: `name` (unique within a namespace),
  `namespace`, `labels`, `annotations`, plus system-managed fields like `uid`,
  `creationTimestamp`, and `resourceVersion`.
- **`spec`** — The *desired state* that **you** author. This is the heart of the manifest.
- **`status`** — The *observed state* that **Kubernetes** writes. You never set it by hand;
  controllers update it as the world changes.

⚠️ **Gotcha:** A very common beginner error is putting `status` in a manifest you apply,
or hand-editing it. Don't — it is owned by the control plane and your value will be
overwritten (or rejected).

📌 **Key takeaway:** `spec` = what I want. `status` = what is. The gap between them is
what controllers are constantly closing.

---

## 2. Pods in depth

A **Pod** is the smallest deployable unit in Kubernetes. It is **not** a container — it
is a *wrapper around one or more containers* that share:

- a **network namespace** (one IP address, one `localhost`, shared port space),
- **storage volumes**,
- and a lifecycle (they are scheduled together onto one node and live/die together).

### Single-container Pods

The most common case. The Pod is essentially a thin management wrapper around one
container. Kubernetes manages the Pod, not the container directly.

### Multi-container Pods

Sometimes several containers are so tightly coupled that they must run on the same node,
share the same network, and often the same volumes. This is the **sidecar** pattern.
Examples:

- A logging/shipping agent that reads a shared volume the app writes to.
- A proxy (e.g. a service-mesh sidecar) that intercepts the app's traffic on `localhost`.
- An init container that runs to completion *before* the app containers start (declared
  under `spec.initContainers`).

Because they share `localhost`, containers in the same Pod talk to each other via
`127.0.0.1:<port>` — no Service needed.

⚠️ **Gotcha:** Do not stuff unrelated services into one Pod just to "keep them together".
If they can scale or fail independently, they belong in **separate** Pods. Multi-container
Pods are for helpers that are meaningless without the main container.

### Pod lifecycle and phases

Every Pod reports a high-level `status.phase`:

| Phase        | Meaning |
|--------------|---------|
| `Pending`    | Accepted by the cluster, but not all containers are running yet — e.g. still being scheduled or pulling images. |
| `Running`    | Bound to a node; all containers created; at least one is running or starting/restarting. |
| `Succeeded`  | All containers terminated successfully and will not restart. |
| `Failed`     | All containers terminated, and at least one failed (non-zero exit) or was killed. |
| `Unknown`    | The Pod's state could not be obtained (usually a node communication problem). |

Beyond the phase, each container has its own **state** (`Waiting`, `Running`,
`Terminated`) and **conditions** (`PodScheduled`, `Initialized`, `ContainersReady`,
`Ready`). `kubectl describe pod` shows all of this.

### Why you rarely create bare Pods

A bare Pod is **not self-healing**. If the node it runs on dies, the Pod is gone — nothing
recreates it. Bare Pods also cannot be rolled out, rolled back, or scaled.

In practice you create Pods **indirectly** through controllers:

- **Deployment** → manages a **ReplicaSet** → manages Pods (stateless apps, the default).
- **StatefulSet** → Pods with stable identity and storage.
- **DaemonSet** → one Pod per node.
- **Job / CronJob** → run-to-completion / scheduled Pods.

📌 **Key takeaway:** Bare Pods are great for **learning and debugging**. For real
workloads, let a controller own your Pods so they self-heal.

---

## 3. kubectl mastery

`kubectl` is the primary CLI for talking to the API server. Learn these cold.

### Inspecting resources

```bash
kubectl get pods                     # list Pods in the current namespace
kubectl get pods -o wide             # add node, IP, and more columns
kubectl get pod my-pod -o yaml       # full manifest incl. status
kubectl get pods -o json             # JSON output (great with jq)
kubectl get all                      # common resources at a glance

kubectl describe pod my-pod          # rich, human-readable detail + events
kubectl logs my-pod                  # container stdout/stderr
kubectl logs my-pod -c sidecar       # a specific container in a multi-container Pod
kubectl logs my-pod --previous       # logs from the previous (crashed) container
kubectl logs -f my-pod               # follow (stream) logs
```

### Interacting with running containers

```bash
kubectl exec my-pod -- ls /usr/share/nginx/html   # run one command
kubectl exec -it my-pod -- /bin/sh                # interactive shell
kubectl port-forward pod/my-pod 8080:80           # tunnel local:8080 -> Pod:80
```

### Creating, changing, and deleting

```bash
kubectl apply -f pod.yaml            # declarative: create or update to match the file
kubectl delete -f pod.yaml           # delete the objects the file describes
kubectl delete pod my-pod            # delete by name
kubectl edit pod my-pod              # open the live object in $EDITOR and apply changes
```

### Discovery and validation flags

```bash
kubectl explain pod                  # what fields a Pod has
kubectl explain pod.spec.containers  # drill into nested fields
kubectl explain pod --recursive      # the full field tree

# Generate a manifest without touching the cluster:
kubectl run web --image=nginx:1.27 --dry-run=client -o yaml
kubectl apply -f pod.yaml --dry-run=server   # validate against the API server
```

📌 **Key takeaway:** `--dry-run=client -o yaml` is the fastest way to **scaffold a
manifest**: let an imperative command generate the YAML, then save and refine it.

### Contexts and namespaces

`kubectl` reads its connection settings from a **kubeconfig** file (default
`~/.kube/config`). A **context** bundles a *cluster*, a *user*, and a *default namespace*.

```bash
kubectl config get-contexts          # list contexts (* marks the current one)
kubectl config current-context       # show the active context
kubectl config use-context prod      # switch context

kubectl get pods -n kube-system      # target a namespace for one command
kubectl config set-context --current --namespace=dev   # change default namespace
```

⚠️ **Gotcha:** Forgetting which context/namespace you're in is a classic cause of
"it works on my machine but not in the cluster" — or worse, running a command against
**production** by accident. Always confirm with `kubectl config current-context` before
destructive commands.

---

## 4. Writing YAML manifests: declarative vs imperative

There are two ways to drive Kubernetes.

**Imperative** — you issue commands that *do* things:

```bash
kubectl run web --image=nginx:1.27
kubectl delete pod web
```

Fast for experiments, but there is no record of intent — the state lives only in the
cluster.

**Declarative** — you keep manifests in files and apply them:

```bash
kubectl apply -f pod.yaml
```

`apply` computes the difference between your file and the live object and makes the
minimal change. Re-running it is safe (**idempotent**). This is the professional default:
manifests live in Git, are code-reviewed, and are the single source of truth.

📌 **Key takeaway:** Use imperative commands to *explore* and *scaffold*; use declarative
`apply -f` for *anything you want to keep*.

### Labels and selectors

**Labels** are key/value pairs in `metadata.labels` used to *organize and select* objects.
They are the glue that connects Kubernetes resources — a Service finds its Pods by
matching labels, a Deployment owns Pods whose labels match its selector.

```yaml
metadata:
  labels:
    app: nginx
    tier: web
    env: lab
```

Select with them on the command line:

```bash
kubectl get pods -l app=nginx                 # equality
kubectl get pods -l 'env in (lab,dev)'        # set-based
kubectl get pods -l tier=web,env=lab          # AND of conditions
kubectl get pods --show-labels                # display each Pod's labels
kubectl label pod nginx-lab release=canary    # add/modify a label live
```

### Annotations

**Annotations** (`metadata.annotations`) are also key/value, but for *non-identifying
metadata*: build info, tooling hints, change-cause, contact emails, config for
controllers/ingress. Unlike labels, you **cannot select on annotations**, and they can
hold large or structured values.

📌 **Key takeaway:** Labels are for *selection* (small, queryable). Annotations are for
*information* (arbitrary, not queryable).

---

## 5. Namespaces

A **namespace** is a virtual cluster inside your physical cluster. It provides a scope for
names (a Pod name must be unique *within* a namespace, not across the whole cluster) and a
boundary for applying quotas, RBAC, and network policy.

Kubernetes ships with these namespaces:

- **`default`** — where your objects land if you don't specify one.
- **`kube-system`** — control-plane and system components (CoreDNS, kube-proxy, etc.).
- **`kube-public`** — world-readable, rarely used directly.
- **`kube-node-lease`** — node heartbeat/lease objects.

```bash
kubectl get namespaces                        # list them
kubectl create namespace dev                  # create one
kubectl get pods -n dev                        # scope a command
kubectl get pods -A                            # across ALL namespaces
kubectl delete namespace dev                   # deletes EVERYTHING inside it
```

⚠️ **Gotcha:** Not all resources are namespaced. **Namespaced**: Pods, Services,
Deployments, ConfigMaps… **Cluster-scoped**: Nodes, Namespaces, PersistentVolumes,
ClusterRoles. Check with `kubectl api-resources --namespaced=false`.

⚠️ **Gotcha:** `kubectl delete namespace dev` deletes *every object inside it*. Handle
with care.

---

## Full example: a Pod manifest

This is the reusable lab manifest, saved at
[`manifests/labs/01-pod.yaml`](../../manifests/labs/01-pod.yaml):

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: nginx-lab
  namespace: default
  labels:
    app: nginx
    tier: web
    env: lab
  annotations:
    course.k8s.io/module: "01-fundamentals"
    course.k8s.io/description: "Simple nginx pod for the fundamentals labs"
spec:
  containers:
    - name: nginx
      image: nginx:1.27
      ports:
        - containerPort: 80
          name: http
      resources:
        requests:
          cpu: "50m"
          memory: "64Mi"
        limits:
          cpu: "250m"
          memory: "128Mi"
```

---

## 🧪 Lab 1 — Write and apply a Pod manifest

**Goal:** author a Pod from scratch, apply it, and inspect it end to end.

1. Apply the provided manifest:

   ```bash
   kubectl apply -f manifests/labs/01-pod.yaml
   ```

2. Watch it come up and note the phase transitions (`Pending` → `Running`):

   ```bash
   kubectl get pod nginx-lab -w
   ```

3. Inspect it several ways:

   ```bash
   kubectl get pod nginx-lab -o wide          # which node? what IP?
   kubectl describe pod nginx-lab             # events, container state, conditions
   kubectl get pod nginx-lab -o yaml | less   # note the status block Kubernetes added
   ```

4. Reach into the container and view its logs:

   ```bash
   kubectl logs nginx-lab
   kubectl exec -it nginx-lab -- /bin/sh
   # inside: curl -s localhost:80 | head; exit
   ```

5. Prove `apply` is declarative and idempotent — edit the manifest (e.g. add a label
   `release: v1`), then apply again and observe that only that field changes:

   ```bash
   kubectl apply -f manifests/labs/01-pod.yaml
   kubectl get pod nginx-lab --show-labels
   ```

6. Clean up:

   ```bash
   kubectl delete -f manifests/labs/01-pod.yaml
   ```

✅ **Success criteria:** the Pod reached `Running`, you saw the `status` block, you got a
shell and logs, and re-applying was a no-op except for your added label.

---

## 🧪 Lab 2 — Labels, selectors, and namespaces

**Goal:** use labels to query, and use namespaces to scope.

1. Create a namespace and generate a second Pod into it *imperatively*, using
   `--dry-run` to scaffold YAML:

   ```bash
   kubectl create namespace dev
   kubectl run web2 --image=nginx:1.27 -n dev \
     --labels="app=nginx,tier=web,env=dev" \
     --dry-run=client -o yaml > /tmp/web2.yaml
   kubectl apply -f /tmp/web2.yaml
   ```

2. Apply the lab Pod (from Lab 1) so you have one in `default` and one in `dev`, then list
   across namespaces:

   ```bash
   kubectl apply -f manifests/labs/01-pod.yaml
   kubectl get pods -A -l app=nginx           # both, everywhere
   ```

3. Practice selectors:

   ```bash
   kubectl get pods -A -l env=lab             # only the default-ns Pod
   kubectl get pods -A -l 'env in (dev,lab)'  # both
   kubectl get pods -n dev --show-labels
   ```

4. Add a label to a live object and re-select:

   ```bash
   kubectl label pod nginx-lab release=canary
   kubectl get pods -l release=canary
   ```

5. Prove that names only need to be unique *within* a namespace — the same name can exist
   in two namespaces:

   ```bash
   kubectl run nginx-lab --image=nginx:1.27 -n dev
   kubectl get pods -A | grep nginx-lab       # two Pods, same name, different ns
   ```

6. Clean up the whole namespace in one shot:

   ```bash
   kubectl delete namespace dev               # removes everything inside dev
   kubectl delete -f manifests/labs/01-pod.yaml
   ```

✅ **Success criteria:** you selected Pods by label across namespaces, added a label live,
and saw two Pods share a name across two namespaces.

---

## Recap

- 📌 Everything in Kubernetes is an **API object** with the same skeleton:
  `apiVersion`, `kind`, `metadata`, `spec` (what you want), `status` (what is).
- 📌 A **Pod** wraps one or more co-scheduled containers that share network and storage.
  Multi-container Pods are for tightly coupled helpers (sidecars/init containers).
- 📌 Pods report a **phase** (`Pending`/`Running`/`Succeeded`/`Failed`/`Unknown`); bare
  Pods don't self-heal, so real workloads run under controllers (Deployment, etc.).
- 📌 `kubectl` verbs — `get`, `describe`, `logs`, `exec`, `apply`, `delete`, `edit` — plus
  `-o yaml/wide/json`, `explain`, and `--dry-run=client` are your daily tools.
- 📌 Prefer **declarative** `apply -f` for anything you keep; use imperative commands to
  explore and scaffold.
- 📌 **Labels** are for selection; **annotations** are for information.
- 📌 **Namespaces** scope names and are the unit for quotas/RBAC; some resources are
  cluster-scoped.

## Self-check

1. What is the difference between `spec` and `status`, and who writes each?
2. Name two reasons you would put two containers in the same Pod — and one reason you
   would *not*.
3. A Pod is stuck in `Pending`. Which two commands would you run first to find out why?
4. What does `kubectl apply -f` do that `kubectl create -f` does not?
5. When would you use a label versus an annotation?
6. `kubectl get pods` returns nothing but you know Pods exist. Give two likely reasons.
7. What happens to Pods in a namespace when you run `kubectl delete namespace`?

➡️ Next: [02 — Core Objects](../02-core-objects/README.md)
