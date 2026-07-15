# Module 00 — Introduction & Setup

## Learning objectives

By the end of this module you will:

- Understand **what problem Kubernetes solves** and when to use it.
- Know the **cluster architecture** (control plane vs. worker nodes).
- Have a **working local cluster** and `kubectl` installed.
- Run your very first Pod.

---

## 1. Why Kubernetes?

You already know Docker: you package an app into an **image** and run it as a **container**. That's great for one container on one machine. But real systems need more:

- **Many containers** across **many machines**.
- **Self-healing** — restart a container when it crashes.
- **Scaling** — run 3 copies at night, 30 at peak.
- **Zero-downtime deploys** — roll out v2 without dropping traffic.
- **Service discovery & load balancing** — how does the frontend find the API?
- **Secrets & config** — inject DB passwords without baking them into images.

Kubernetes (K8s) is a **container orchestrator**: you declare the *desired state* ("I want 3 replicas of this app, reachable at this address"), and Kubernetes continuously works to make reality match it. This is the core idea — the **reconciliation loop**.

📌 **Key idea:** You describe *what* you want (declarative YAML). Kubernetes figures out *how* to get there and keeps it that way.

### When NOT to use it

Kubernetes has real operational cost. For a single small app, a PaaS (Render, Fly.io, Cloud Run) or plain VM may be simpler. Reach for K8s when you have **multiple services, need scale/resilience, or a team standardizing deployments**.

---

## 2. Architecture

A Kubernetes **cluster** is a set of machines (nodes) split into two roles:

```
                    ┌──────────────────────── CONTROL PLANE ────────────────────────┐
                    │  kube-apiserver   ← the front door (all requests go here)      │
                    │  etcd             ← key-value store: the cluster's memory       │
                    │  kube-scheduler   ← decides which node a new Pod runs on         │
                    │  controller-mgr   ← runs reconciliation loops (keeps desired=real)│
                    └────────────────────────────────────────────────────────────────┘
                                              │  (nodes register & report)
        ┌─────────────────────────────┬───────┴───────────────────────────┐
   ┌────┴──── WORKER NODE 1 ────┐  ┌───┴──── WORKER NODE 2 ────┐   ...
   │  kubelet   (node agent)     │  │  kubelet                   │
   │  kube-proxy (networking)    │  │  kube-proxy                │
   │  container runtime (containerd) │  container runtime        │
   │  ┌─Pod─┐ ┌─Pod─┐            │  │  ┌─Pod─┐                   │
   └─────────────────────────────┘  └────────────────────────────┘
```

**Control plane** — the brain:
- **kube-apiserver** — the only component you talk to (via `kubectl`). Validates and stores everything.
- **etcd** — a consistent key-value database; the single source of truth for cluster state.
- **kube-scheduler** — picks the best node for each new Pod (based on resources, affinity, etc.).
- **kube-controller-manager** — runs controllers, each a loop reconciling desired vs. actual state.

**Worker nodes** — where your containers actually run:
- **kubelet** — the agent on each node; starts/stops containers and reports health.
- **kube-proxy** — programs networking rules so Services route traffic to Pods.
- **Container runtime** — e.g. `containerd`; the thing that actually runs containers.

📌 You interact **only** with the API server. Everything else is internal machinery.

---

## 3. Install a local cluster

Pick **one** option. We recommend **kind** or **minikube** for learning.

### Option A — kind (Kubernetes IN Docker) — lightweight, fast

Requires Docker.

```bash
# macOS
brew install kind kubectl

# Linux
curl -Lo ./kind https://kind.sigs.k8s.io/dl/latest/kind-linux-amd64
chmod +x ./kind && sudo mv ./kind /usr/local/bin/kind

# Create a cluster
kind create cluster --name k8s-course
```

### Option B — minikube — feature-rich, single-node VM

```bash
# macOS
brew install minikube kubectl
minikube start --cpus=4 --memory=6g

# Linux
curl -LO https://storage.googleapis.com/minikube/releases/latest/minikube-linux-amd64
sudo install minikube-linux-amd64 /usr/local/bin/minikube
minikube start
```

### Option C — Docker Desktop

Enable Kubernetes in **Docker Desktop → Settings → Kubernetes → Enable**.

### Verify

```bash
kubectl version --client
kubectl cluster-info
kubectl get nodes
```

You should see at least one node in `Ready` state:

```
NAME                       STATUS   ROLES           AGE   VERSION
k8s-course-control-plane   Ready    control-plane   1m    v1.31.x
```

⚠️ If `kubectl get nodes` hangs or errors, your cluster isn't running or your **kubeconfig context** is wrong. Check `kubectl config current-context`.

---

## 4. 🧪 Lab: Your first Pod

Run an nginx web server as a Pod, then reach it.

```bash
# 1. Run a pod (imperative — quick, for learning)
kubectl run hello --image=nginx --port=80

# 2. Watch it start
kubectl get pods -w
#   Press Ctrl+C once it shows "Running"

# 3. Inspect it
kubectl describe pod hello

# 4. Forward a local port to the pod and open it
kubectl port-forward pod/hello 8080:80
#   In a browser go to http://localhost:8080  → you should see the nginx welcome page

# 5. Clean up
kubectl delete pod hello
```

**What just happened?** `kubectl run` told the API server you want a Pod. The scheduler placed it on a node, the kubelet pulled the nginx image and started the container, and `port-forward` tunneled your laptop's port 8080 into the Pod's port 80.

---

## Recap

- Kubernetes keeps your declared **desired state** true via reconciliation loops.
- A cluster = **control plane** (brain) + **worker nodes** (run containers).
- You talk only to the **API server**, usually through `kubectl`.
- You now have a local cluster and ran your first Pod.

## Self-check

1. What component is the single source of truth for cluster state?
2. Which node component actually starts containers?
3. What does "declarative" mean in Kubernetes?

➡️ Next: [01 — Fundamentals](../01-fundamentals/README.md)
