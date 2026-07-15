# Module 06 — Observability

## Learning objectives

By the end of this module you will:

- Configure **health probes** (`liveness`, `readiness`, `startup`) and know exactly what happens when each fails.
- Read and stream **logs** with `kubectl logs`, and understand cluster-level logging architecture.
- Get **metrics** with the **metrics-server** and `kubectl top`.
- Understand the **Prometheus + Grafana** stack and install `kube-prometheus-stack` via Helm.
- **Debug** broken Pods and diagnose the common failure states (`CrashLoopBackOff`, `ImagePullBackOff`, `Pending`, `OOMKilled`).

---

## 1. Health probes

Kubernetes cannot know if your process is healthy just because it is running — a JVM can be alive but deadlocked, or a server can be up but not yet ready. **Probes** let the kubelet ask the container three different questions.

| Probe | Question it answers | On failure |
|-------|---------------------|------------|
| **startupProbe** | "Has the app finished booting?" | Kills the container after `failureThreshold` (like liveness), but disables the other two probes until it first succeeds. |
| **readinessProbe** | "Can it serve traffic right now?" | Pod removed from Service **Endpoints** — no traffic. **Not** restarted. |
| **livenessProbe** | "Is it still healthy?" | kubelet **kills and restarts** the container. |

📌 **Key distinction:** readiness gates *traffic*; liveness triggers *restarts*; startup protects a slow boot from being killed prematurely.

### Probe types

Every probe uses one of four handlers:

- **`httpGet`** — HTTP GET to a path/port. Any `2xx`/`3xx` = success. Most common for web apps.
- **`tcpSocket`** — succeeds if the TCP port accepts a connection. Good for databases/brokers.
- **`exec`** — runs a command inside the container; exit code `0` = success.
- **`grpc`** — uses the standard gRPC health-checking protocol (stable since v1.27).

```yaml
readinessProbe:
  httpGet:            # or tcpSocket / exec / grpc
    path: /healthz
    port: 8080
# tcpSocket example:  tcpSocket: { port: 5432 }
# exec example:       exec: { command: ["cat", "/tmp/ready"] }
# grpc example:       grpc: { port: 9090 }
```

### Timing fields

- **`initialDelaySeconds`** — wait this long after the container starts before the first check (default `0`).
- **`periodSeconds`** — how often to probe (default `10`).
- **`timeoutSeconds`** — how long to wait for a response (default `1`).
- **`failureThreshold`** — consecutive failures before the probe is considered failed (default `3`).
- **`successThreshold`** — consecutive successes to be considered healthy again (default `1`; must be `1` for liveness/startup).

⚠️ Prefer a **startupProbe** over a large `initialDelaySeconds`. A startup probe with `failureThreshold: 30, periodSeconds: 5` gives up to 150s to boot, then hands off to fast liveness checks — a fixed delay can't do both.

### Full example — Deployment with all three probes

Saved as [`manifests/labs/06-probes.yaml`](../../manifests/labs/06-probes.yaml):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: probes-demo
  labels: { app: probes-demo }
spec:
  replicas: 2
  selector:
    matchLabels: { app: probes-demo }
  template:
    metadata:
      labels: { app: probes-demo }
    spec:
      containers:
        - name: web
          image: nginx:1.27
          ports:
            - containerPort: 80
          startupProbe:            # up to 30*5s = 150s to boot
            httpGet: { path: /, port: 80 }
            periodSeconds: 5
            failureThreshold: 30
          readinessProbe:          # gate traffic
            httpGet: { path: /, port: 80 }
            periodSeconds: 10
            failureThreshold: 3
          livenessProbe:           # restart if unhealthy
            httpGet: { path: /, port: 80 }
            periodSeconds: 10
            failureThreshold: 3
          resources:
            requests: { cpu: "50m", memory: "64Mi" }
            limits:   { cpu: "200m", memory: "128Mi" }
```

---

## 2. 🧪 Lab: probes in action

```bash
# Deploy and expose it
kubectl apply -f manifests/labs/06-probes.yaml
kubectl expose deployment probes-demo --port=80

# Watch pods become Ready (READY column 1/1)
kubectl get pods -w -l app=probes-demo
```

**Observe readiness gating traffic.** Break the readiness endpoint inside one container:

```bash
POD=$(kubectl get pod -l app=probes-demo -o jsonpath='{.items[0].metadata.name}')

# Move nginx's index away so GET / returns 404 (probe fails)
kubectl exec $POD -- sh -c 'mv /usr/share/nginx/html/index.html /tmp/i'

# Within ~30s the pod goes READY 0/1 but stays Running (NOT restarted)
kubectl get pod $POD -w
# The Endpoints object drops this pod → Service stops routing to it:
kubectl get endpoints probes-demo
```

**Observe liveness restarting a container.** Kill the process the liveness probe depends on:

```bash
# Make GET / fail for liveness too, then wait 3 * 10s
# You will see RESTARTS increment and the pod recover:
kubectl get pod $POD -w
kubectl describe pod $POD | grep -A3 "Liveness\|Restart"
# Events show: "Liveness probe failed ... Container web failed liveness probe, will be restarted"
```

📌 Readiness failure → **0/1 Ready, no restart, no traffic**. Liveness failure → **RESTARTS count goes up**.

---

## 3. Logging

### `kubectl logs`

```bash
kubectl logs <pod>                    # stdout/stderr of the (single) container
kubectl logs <pod> -c <container>     # pick a container in a multi-container pod
kubectl logs <pod> -f                 # follow (stream) like tail -f
kubectl logs <pod> --previous         # logs from the PREVIOUS crashed container
kubectl logs <pod> --since=1h         # last hour only
kubectl logs <pod> --tail=100         # last 100 lines
kubectl logs -l app=web --all-containers  # by label, across containers
```

⚠️ **`--previous` is gold for CrashLoopBackOff** — the current container may have just started; the crash reason lives in the *previous* instance's logs.

### Logs are ephemeral

The kubelet stores container logs as files on the node. When a Pod is **deleted, evicted, or rescheduled**, those files are gone. Restarts keep only the current + one previous instance. **Do not treat pod logs as durable storage.**

### Why stdout/stderr

📌 In Kubernetes you write logs to **stdout/stderr**, not to files inside the container. The container runtime captures those streams; the kubelet exposes them via `kubectl logs`; and a node agent can ship them to a central store. Logging to a file inside the container hides it from all of that.

### Cluster-level logging architecture

```
  app → stdout/stderr → container runtime → /var/log on node
                                                 │
                    node agent (DaemonSet: Fluent Bit / Promtail / Vector)
                                                 │
                         aggregator (Loki / Elasticsearch)  →  UI (Grafana / Kibana)
```

A **DaemonSet** runs one log-collector Pod per node. It tails every container's logs, adds metadata (pod, namespace, labels), and forwards to an **aggregator** — commonly **Loki** (Grafana stack) or **Elasticsearch** (ELK/EFK stack) — which you query in a dashboard. This survives pod deletion because logs left the node before the Pod died.

---

## 4. Metrics & `kubectl top`

### metrics-server

`kubectl top` needs the **metrics-server** — a cluster add-on that scrapes CPU/memory from each kubelet and exposes the **Resource Metrics API** (`metrics.k8s.io`). It is **not installed by default** on most clusters.

```bash
# Generic install
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# minikube shortcut
minikube addons enable metrics-server
```

⚠️ On kind/dev clusters the kubelet cert may be self-signed; add `--kubelet-insecure-tls` to the metrics-server args or it will report `unable to fully scrape metrics`.

```bash
kubectl top nodes            # CPU/mem per node
kubectl top pods             # per pod in current namespace
kubectl top pods -A          # all namespaces
kubectl top pod <pod> --containers
```

### Resource Metrics vs Custom Metrics

- **Resource Metrics** (`metrics.k8s.io`) — CPU & memory only, served by metrics-server. Powers `kubectl top` and basic HPA.
- **Custom Metrics** (`custom.metrics.k8s.io` / `external.metrics.k8s.io`) — any application metric (requests/sec, queue depth). Served by an adapter (e.g. **prometheus-adapter**) so the HPA can scale on business signals, not just CPU.

📌 metrics-server is for *snapshots and autoscaling*, not history. For dashboards and alerts over time, use **Prometheus**.

---

## 5. Prometheus & Grafana

**Prometheus** is a time-series database that **pulls** (scrapes) metrics over HTTP from `/metrics` endpoints. **Grafana** is the dashboard/visualization layer that queries Prometheus (via PromQL).

```
   Pod /metrics ─┐
   Pod /metrics ─┤ scrape (HTTP pull, every 15-30s)  ← Prometheus → alerts (Alertmanager)
   Pod /metrics ─┘                                          │
                                                          Grafana (dashboards, PromQL)
```

### How scraping works

Prometheus periodically GETs a target's `/metrics` endpoint (plaintext exposition format) and stores each sample with its labels. In Kubernetes, the **Prometheus Operator** turns scrape config into CRDs so you don't hand-edit `prometheus.yml`:

- **`ServiceMonitor`** — selects Services (by label) and tells Prometheus which port/path to scrape.
- **`PodMonitor`** — same idea but selects Pods directly.

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: my-app
  labels: { release: kps }   # must match the Prometheus serviceMonitorSelector
spec:
  selector:
    matchLabels: { app: my-app }
  endpoints:
    - port: web            # the Service port NAME
      path: /metrics
      interval: 30s
```

### Install kube-prometheus-stack via Helm (high level)

`kube-prometheus-stack` bundles Prometheus Operator, Prometheus, Alertmanager, Grafana, node-exporter, and kube-state-metrics with sensible dashboards.

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

kubectl create namespace monitoring
helm install kps prometheus-community/kube-prometheus-stack -n monitoring

# Watch it come up
kubectl get pods -n monitoring -w
```

Access Grafana:

```bash
kubectl port-forward -n monitoring svc/kps-grafana 3000:80
# Open http://localhost:3000  (user: admin)
# Password:
kubectl get secret -n monitoring kps-grafana \
  -o jsonpath='{.data.admin-password}' | base64 -d ; echo
```

Grafana ships with **pre-built dashboards** (cluster, node, namespace, pod views) already wired to Prometheus. Add your own app by deploying a `ServiceMonitor` whose `release: kps` label matches the stack's selector.

---

## 6. 🧪 Lab: metrics-server (+ optional Prometheus)

```bash
# 1. Enable metrics
minikube addons enable metrics-server
#   or: kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# 2. Wait ~30-60s for it to collect data, then:
kubectl top nodes
kubectl top pods -A

# 3. Generate load on the probes-demo app and watch CPU move
kubectl run load --image=busybox --restart=Never -- \
  sh -c 'while true; do wget -q -O- http://probes-demo; done'
kubectl top pods -l app=probes-demo --containers

# Optional — full stack:
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install kps prometheus-community/kube-prometheus-stack -n monitoring --create-namespace
kubectl port-forward -n monitoring svc/kps-grafana 3000:80   # explore dashboards

# Cleanup
kubectl delete pod load
```

---

## 7. Debugging Pods

### The first three commands

```bash
kubectl get pod <pod> -o wide          # status, node, restarts, IP
kubectl describe pod <pod>             # spec + recent EVENTS (scroll to bottom)
kubectl get events --sort-by=.lastTimestamp   # cluster-wide timeline
```

📌 `kubectl describe` **Events** are where 90% of failures explain themselves — always read them first.

### Ephemeral containers — `kubectl debug`

Distroless images have no shell. Attach a debug container that shares the target's process namespace:

```bash
kubectl debug -it <pod> --image=busybox --target=<container> -- sh
# Debug a node:
kubectl debug node/<node> -it --image=busybox
# Make a copy of a crashing pod with a shell to poke at it:
kubectl debug <pod> -it --copy-to=debug-pod --container=web --image=busybox -- sh
```

### Common failure states

| State | What it means | How to diagnose |
|-------|---------------|-----------------|
| **Pending** | Not scheduled to any node yet. | `kubectl describe pod` → Events: *insufficient cpu/memory*, unschedulable taint, or unbound PVC. |
| **ImagePullBackOff** / `ErrImagePull` | Can't pull the image. | Events show *not found*, *unauthorized*, or *no such host*. Check image name/tag and `imagePullSecrets`. |
| **CrashLoopBackOff** | Container starts, exits, restarts, repeatedly (kubelet backs off exponentially). | `kubectl logs <pod> --previous` for the crash reason; check command/entrypoint and config/env. |
| **OOMKilled** | Container exceeded its memory **limit**; kernel killed it. | `kubectl describe pod` → *Last State: Terminated, Reason: OOMKilled, Exit Code 137*. Raise `limits.memory` or fix the leak. |
| **CreateContainerConfigError** | Missing referenced ConfigMap/Secret. | Events name the missing object. |

```bash
# Quick triage flow
kubectl get pods                                  # find the bad state
kubectl describe pod <pod>                         # read Events + Last State
kubectl logs <pod> --previous                      # why it crashed
```

⚠️ **Exit code 137** = killed by SIGKILL, almost always **OOMKilled** (or a failed liveness probe restart). **Exit code 1** = the app itself errored — read its logs.

---

## Recap

- **startup** protects slow boots; **readiness** gates traffic (no restart); **liveness** restarts unhealthy containers.
- Probe handlers: `httpGet`, `tcpSocket`, `exec`, `grpc`; tune with `periodSeconds` / `failureThreshold` / `initialDelaySeconds`.
- Pod logs are **ephemeral** — log to **stdout/stderr** and ship them off-node with a DaemonSet agent to Loki/ELK.
- **metrics-server** powers `kubectl top`; **Prometheus + Grafana** provide history, PromQL, and dashboards via `ServiceMonitor`.
- Debug with `describe` (Events!), `logs --previous`, and `kubectl debug`; recognize `Pending`, `ImagePullBackOff`, `CrashLoopBackOff`, `OOMKilled`.

## Self-check

1. A Pod shows `READY 0/1` but `RESTARTS 0`. Which probe is failing, and is it getting traffic?
2. Why should you use `kubectl logs --previous` for a `CrashLoopBackOff` pod?
3. What does exit code 137 usually indicate?
4. What must the metrics-server be installed for before `kubectl top` works?
5. What Kubernetes object tells Prometheus (via the Operator) what to scrape?

➡️ Next: [07 — Security](../07-security/README.md)
