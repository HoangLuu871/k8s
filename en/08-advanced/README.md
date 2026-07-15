# Module 08 — Advanced

By now you can deploy, configure, expose, observe, and secure workloads. This module is about making a cluster **efficient and elastic**: scaling automatically to match demand, sharing node resources fairly, placing Pods deliberately, packaging apps with **Helm**, and extending Kubernetes itself with **Operators** and **CRDs**.

## Learning objectives

By the end of this module you will be able to:

- Autoscale a workload with a **HorizontalPodAutoscaler** (HPA) on CPU, memory, and custom metrics, and explain how **VPA** and the **Cluster Autoscaler** complement it.
- Set **requests** and **limits** correctly and predict a Pod's **QoS class**.
- Constrain a namespace with **LimitRange** and **ResourceQuota**.
- Control scheduling with **nodeSelector**, **node/pod affinity & anti-affinity**, **taints & tolerations**, and **topology spread constraints**.
- Install and template applications with **Helm** charts, values, and releases.
- Explain the **Operator pattern** and define a **CustomResourceDefinition (CRD)**.

---

## 1. Autoscaling

Kubernetes autoscales along three independent axes. Don't confuse them:

| Autoscaler | Scales | Adjusts |
| --- | --- | --- |
| **HPA** (Horizontal Pod Autoscaler) | number of **Pods** | `replicas` of a Deployment/StatefulSet |
| **VPA** (Vertical Pod Autoscaler) | **size** of Pods | each Pod's `requests`/`limits` |
| **Cluster Autoscaler** | number of **Nodes** | adds/removes nodes when Pods can't be scheduled |

### HorizontalPodAutoscaler (HPA)

An HPA watches a metric (CPU by default) and raises or lowers the replica count to keep that metric near a target. The core formula is:

```
desiredReplicas = ceil( currentReplicas × ( currentMetric / targetMetric ) )
```

So if 3 Pods average 90% CPU and the target is 50%, it wants `ceil(3 × 90/50) = 6` replicas.

⚠️ **Requires metrics-server.** CPU/memory metrics come from the **metrics-server** add-on, which is not installed by default on many clusters. Install it and confirm `kubectl top pods` works before expecting an HPA to do anything — without it the HPA shows `<unknown>` for the metric.

```bash
kubectl top nodes            # errors if metrics-server is missing
kubectl top pods
```

The stable API is **`autoscaling/v2`** (do not use the older `v1`, which only supports CPU). Here is the full HPA, saved at [`manifests/labs/08-hpa.yaml`](../../manifests/labs/08-hpa.yaml):

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: php-apache
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: php-apache
  minReplicas: 1
  maxReplicas: 10
  metrics:
    - type: Resource            # CPU as % of the Pod's CPU request
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 50
    - type: Resource            # memory as an absolute average
      resource:
        name: memory
        target:
          type: AverageValue
          averageValue: 100Mi
  behavior:                     # optional v2 tuning
    scaleUp:
      stabilizationWindowSeconds: 0
    scaleDown:
      stabilizationWindowSeconds: 300   # avoid flapping down too fast
```

📌 **Key takeaway:** The target workload **must declare CPU/memory requests** — the HPA computes utilisation *relative to the request*. No requests → no utilisation → HPA can't scale.

With **multiple metrics**, the HPA computes a desired replica count for each and takes the **maximum** — it scales up if *any* metric says so.

**Custom & external metrics.** Beyond CPU/memory you can scale on application metrics (requests/sec, queue depth). Use `type: Pods` or `type: Object` for in-cluster custom metrics, or `type: External` for things outside the cluster (e.g. a cloud queue). These require a **custom-metrics adapter** (commonly Prometheus Adapter or KEDA) that implements the `custom.metrics.k8s.io` / `external.metrics.k8s.io` API.

```yaml
  metrics:
    - type: Pods                # a per-Pod custom metric
      pods:
        metric:
          name: http_requests_per_second
        target:
          type: AverageValue
          averageValue: "100"
```

### VerticalPodAutoscaler (VPA) — briefly

The VPA right-sizes Pods by recommending (or applying) better `requests`/`limits` based on observed usage. It runs in three modes: `Off` (recommendations only), `Initial` (set at creation), and `Auto` (evict and recreate Pods with new sizes). It is an **add-on**, not built in.

⚠️ Don't run HPA and VPA on the **same CPU/memory metric** — they fight each other. Combine them only when the HPA scales on a *custom* metric and the VPA tunes CPU/memory.

### Cluster Autoscaler — briefly

When Pods are stuck `Pending` because no node has room, the **Cluster Autoscaler** asks the cloud provider to add nodes; when nodes sit underused, it drains and removes them. It reacts to the **scheduler**, so accurate `requests` are what make it work. (Karpenter is a popular alternative on AWS.)

---

## 2. Resource management

### requests vs limits

Every container can declare two numbers per resource:

- **`requests`** — what the scheduler **reserves**. It picks a node with at least this much free, and this is the baseline for HPA CPU utilisation.
- **`limits`** — the **hard ceiling** the kubelet enforces at runtime.

The enforcement differs by resource:

| | Over the limit → |
| --- | --- |
| **CPU** | container is **throttled** (slowed), never killed |
| **Memory** | container is **OOMKilled** and restarted |

### QoS classes

Kubernetes assigns each Pod a **Quality of Service** class from its requests/limits. Under node memory pressure, the kubelet evicts **BestEffort first, Guaranteed last**.

| QoS class | Condition |
| --- | --- |
| **Guaranteed** | every container sets `requests == limits` for **both** CPU and memory |
| **Burstable** | at least one request/limit is set, but not qualifying as Guaranteed |
| **BestEffort** | **no** requests or limits set anywhere |

```bash
kubectl get pod <name> -o jsonpath='{.status.qosClass}{"\n"}'
```

📌 **Key takeaway:** Set requests everywhere (so the scheduler and autoscalers work), and set memory `limit == request` for critical Pods to make them **Guaranteed**.

### LimitRange and ResourceQuota

Two namespace-scoped objects keep a shared cluster fair:

- **LimitRange** applies per-container **defaults** and **min/max bounds**. Pods without explicit requests get the defaults; Pods asking for too much are rejected.
- **ResourceQuota** caps the **total** requests/limits and object counts for the whole namespace. Once a quota exists, every Pod **must** declare requests/limits or creation fails.

The full Deployment (Guaranteed QoS) plus a LimitRange and ResourceQuota are saved at [`manifests/labs/08-resources.yaml`](../../manifests/labs/08-resources.yaml):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: resources-demo
spec:
  replicas: 2
  selector:
    matchLabels:
      app: resources-demo
  template:
    metadata:
      labels:
        app: resources-demo
    spec:
      containers:
        - name: app
          image: nginx:1.27
          resources:
            requests:
              cpu: "100m"
              memory: "128Mi"
            limits:
              cpu: "100m"        # == request → Guaranteed
              memory: "128Mi"    # == request → Guaranteed
```

---

## 3. Scheduling

The scheduler decides **which node** each Pod runs on. You steer it with these tools, from simplest to most expressive.

### nodeSelector

The bluntest tool: the Pod only lands on nodes carrying **all** the given labels.

```yaml
spec:
  nodeSelector:
    disktype: ssd
```

### Node affinity / anti-affinity

`nodeAffinity` is a richer nodeSelector with operators (`In`, `NotIn`, `Exists`) and two strengths:

- `requiredDuringSchedulingIgnoredDuringExecution` — a **hard** rule; unmet ⇒ Pod stays `Pending`.
- `preferredDuringSchedulingIgnoredDuringExecution` — a **soft** preference with a `weight`.

(Anti-affinity for nodes is just `NotIn` / `DoesNotExist`.)

### Pod affinity / anti-affinity

These schedule a Pod **relative to other Pods** (by label), within a `topologyKey` (e.g. hostname, zone).

- **Pod affinity** — co-locate: "run near Pods labelled `app=cache`."
- **Pod anti-affinity** — spread: "don't put two `app=web` Pods on the same node" (classic HA pattern).

```yaml
  affinity:
    podAntiAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        - labelSelector:
            matchLabels:
              app: web
          topologyKey: kubernetes.io/hostname   # one per node
```

### Taints & tolerations

Affinity is the Pod choosing nodes. **Taints** are the *node repelling Pods*. A tainted node refuses any Pod that lacks a matching **toleration**.

```bash
kubectl taint nodes node1 gpu=true:NoSchedule     # add
kubectl taint nodes node1 gpu=true:NoSchedule-    # remove (trailing -)
```

Effects: `NoSchedule` (won't place new Pods), `PreferNoSchedule` (soft), `NoExecute` (also evicts existing non-tolerating Pods).

Here is a Pod combining **node affinity + pod anti-affinity + a toleration**:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: scheduled-pod
  labels:
    app: web
spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: disktype
                operator: In
                values: ["ssd"]
    podAntiAffinity:
      preferredDuringSchedulingIgnoredDuringExecution:
        - weight: 100
          podAffinityTerm:
            labelSelector:
              matchLabels:
                app: web
            topologyKey: kubernetes.io/hostname
  tolerations:
    - key: "gpu"
      operator: "Equal"
      value: "true"
      effect: "NoSchedule"
  containers:
    - name: web
      image: nginx:1.27
```

⚠️ **A toleration is a permission, not a magnet.** Tolerating a taint lets a Pod be *allowed* on that node — it doesn't *pull* it there. Use affinity to attract, taints/tolerations to repel/reserve.

### Topology spread constraints

The modern way to spread replicas evenly across zones or nodes. `maxSkew` is the allowed imbalance between topology domains.

```yaml
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone
      whenUnsatisfiable: DoNotSchedule     # or ScheduleAnyway (soft)
      labelSelector:
        matchLabels:
          app: web
```

---

## 4. Helm

**Helm** is the de-facto **package manager** for Kubernetes. Instead of hand-writing and applying a dozen manifests, you install a **chart** — a versioned, parameterised package.

Key concepts:

- **Chart** — a bundle of templated manifests plus metadata (`Chart.yaml`).
- **values.yaml** — the chart's default configuration; you override values per install.
- **Templating** — manifests are Go templates (`{{ .Values.image.tag }}`) rendered against the values.
- **Release** — one installed instance of a chart in a cluster (named, versioned, upgradeable, rollback-able).
- **Repository** — an HTTP index hosting charts (e.g. Bitnami).

### Using a chart

```bash
helm repo add bitnami https://charts.bitnami.com/bitnami
helm repo update

helm search repo nginx
helm install my-nginx bitnami/nginx --set service.type=ClusterIP
helm list
helm upgrade my-nginx bitnami/nginx --set replicaCount=3
helm rollback my-nginx 1
helm uninstall my-nginx
```

`--set` overrides one value; for many, pass a file with `-f my-values.yaml`.

### Creating a simple chart

```bash
helm create mychart
```

produces:

```
mychart/
├── Chart.yaml          # name, version, appVersion
├── values.yaml         # default configuration
├── templates/          # templated manifests
│   ├── deployment.yaml
│   ├── service.yaml
│   ├── _helpers.tpl    # reusable template snippets
│   └── NOTES.txt       # post-install message
└── charts/             # subchart dependencies
```

A template references values like this:

```yaml
# templates/deployment.yaml (excerpt)
spec:
  replicas: {{ .Values.replicaCount }}
  template:
    spec:
      containers:
        - name: {{ .Chart.Name }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
```

```bash
helm template mychart          # render locally without installing (great for debugging)
helm install demo ./mychart -f prod-values.yaml
```

📌 **Key takeaway:** A chart separates *structure* (templates) from *configuration* (values), so one chart deploys to dev, staging, and prod with different value files.

---

## 5. Operators & CRDs

Kubernetes is extensible: you can add your **own resource types** and your **own controllers**.

### CustomResourceDefinitions (CRDs)

A **CRD** registers a new `kind` with the API server. Afterwards `kubectl get <yourkind>` works just like a built-in. Here is a minimal CRD defining a `CronTab` resource:

```yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: crontabs.stable.example.com      # must be <plural>.<group>
spec:
  group: stable.example.com
  scope: Namespaced
  names:
    plural: crontabs
    singular: crontab
    kind: CronTab
    shortNames: ["ct"]
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                cronSpec:
                  type: string
                replicas:
                  type: integer
```

Now you can create instances of your new type:

```yaml
apiVersion: stable.example.com/v1
kind: CronTab
metadata:
  name: my-crontab
spec:
  cronSpec: "* * * * */5"
  replicas: 3
```

A CRD alone just **stores** data. It does nothing until a controller acts on it.

### The Operator pattern

An **Operator** = a **CRD** + a **custom controller** that runs the same reconciliation loop Kubernetes uses internally. The controller watches instances of the CRD and continuously drives the real world toward the declared spec — encoding the operational knowledge a human admin would otherwise apply.

```
User creates a CronTab CR
        │  watch
        ▼
 Custom controller  ──reconcile──▶  creates/updates real objects (Jobs, Pods, …)
        ▲                                        │
        └────────── observes actual state ◀──────┘
```

Real operators automate complex stateful software: `PostgreSQL` operators handle backups and failover; `Prometheus` operators manage scraping config; cert-manager reconciles TLS certificates.

### Build vs. use

⚠️ **Prefer an existing operator.** Building one is real engineering (Kubebuilder / Operator SDK, deep API knowledge, upgrade and RBAC concerns). Only build your own when you have genuinely novel operational logic that no existing operator covers. For common software (databases, queues, TLS), a mature community operator almost always exists — use it.

---

## 🧪 Lab 1 — Create an HPA, generate load, watch it scale

**Goal:** deploy a CPU-bound app with an HPA, hammer it with load, watch replicas grow, then shrink.

**Prerequisite:** metrics-server installed. On minikube: `minikube addons enable metrics-server`. On kind, apply the metrics-server manifest (with `--kubelet-insecure-tls`). Verify with `kubectl top nodes`.

```bash
# 1. Deploy the app + HPA
kubectl apply -f manifests/labs/08-hpa.yaml
kubectl get hpa php-apache        # TARGETS may show <unknown> for ~30s, then a %

# 2. Watch the HPA in one terminal
kubectl get hpa php-apache -w

# 3. Generate load from another terminal (an infinite request loop)
kubectl run -it --rm load-generator --image=busybox:1.36 --restart=Never -- \
  /bin/sh -c "while true; do wget -q -O- http://php-apache; done"

# 4. Observe: within a minute or two CPU crosses 50% and REPLICAS climbs toward 10
kubectl get pods -l app=php-apache

# 5. Stop the load (Ctrl+C the load-generator). After the 5-minute
#    scaleDown stabilization window, replicas drop back toward 1.
```

**What to observe:** the `TARGETS` column tracks CPU vs. the 50% target; `REPLICAS` rises quickly (scaleUp window 0s) and falls slowly (scaleDown window 300s) — that asymmetry prevents flapping.

⚠️ If `TARGETS` stays `<unknown>`, metrics-server isn't working (`kubectl top pods` fails) or the Deployment is missing CPU requests.

---

## 🧪 Lab 2 — Install a Helm chart and override a value

**Goal:** install nginx from Bitnami and override a value; optionally use a taint + toleration.

```bash
# 1. Add the repo and install
helm repo add bitnami https://charts.bitnami.com/bitnami
helm repo update
helm install web bitnami/nginx --set service.type=ClusterIP

# 2. Inspect the release
helm list
kubectl get deploy,svc -l app.kubernetes.io/instance=web
helm get values web            # shows only your overrides

# 3. Override another value via upgrade (scale to 3 replicas)
helm upgrade web bitnami/nginx --set service.type=ClusterIP --set replicaCount=3
kubectl get pods -l app.kubernetes.io/instance=web    # now 3 Pods

# 4. Roll back and clean up
helm rollback web 1
helm uninstall web
```

**Optional — taint a node and tolerate it:**

```bash
# Pick a node
kubectl get nodes
kubectl taint nodes <node> dedicated=web:NoSchedule

# A plain Pod won't schedule onto it; a Pod with this toleration will:
#   tolerations:
#     - key: "dedicated"
#       operator: "Equal"
#       value: "web"
#       effect: "NoSchedule"

kubectl taint nodes <node> dedicated=web:NoSchedule-   # remove when done
```

**What to observe:** `helm get values` shows only your overrides, not the full defaults; each `helm upgrade`/`rollback` creates a new **revision** you can list with `helm history web`.

---

## Recap

- **HPA** scales Pod count on CPU/memory (relative to *requests*) or custom metrics — it needs **metrics-server**; use the stable **`autoscaling/v2`** API. **VPA** resizes Pods; the **Cluster Autoscaler** adds/removes nodes.
- **requests** are reserved by the scheduler; **limits** are enforced by the kubelet (CPU throttled, memory OOMKilled). Requests/limits determine the **QoS class** (Guaranteed / Burstable / BestEffort).
- **LimitRange** sets per-container defaults/bounds; **ResourceQuota** caps a whole namespace.
- Steer scheduling with **nodeSelector**, **node/pod affinity & anti-affinity**, **taints & tolerations** (repel/reserve), and **topology spread constraints** (even distribution).
- **Helm** packages apps as **charts**; **values** parameterise them, an install is a **release**, and templates render manifests.
- An **Operator** pairs a **CRD** with a custom controller that reconciles it. Prefer existing operators over building your own.

## Self-check

1. An HPA targets 50% CPU; 4 Pods currently average 80%. How many replicas will it want, and what formula gives that?
2. Why does an HPA show `<unknown>` for its metric, and what two things must be true to fix it?
3. A Pod sets `requests: {cpu: 100m, memory: 128Mi}` and `limits: {cpu: 200m, memory: 128Mi}`. What is its QoS class and why?
4. What happens to a container that exceeds its **memory** limit vs. its **CPU** limit?
5. What is the difference between a taint/toleration and node affinity for controlling placement?
6. In Helm, what is the relationship between a chart, a release, and `values.yaml`?
7. What two pieces make up an Operator, and what does the controller do that a bare CRD does not?

---

➡️ Next: [09 — Production](../09-production/README.md)
