# TaskApp

A fullstack Task application running on Kubernetes: a React SPA calling a REST API, with PostgreSQL as the database, Redis as a cache, and exposed through an Ingress.

```
                      ┌─────────────────────────────────────────────┐
   Browser ──HTTP──▶  │  Ingress (taskapp.local)                    │
                      │    /      → frontend Service → frontend pods │  (React SPA on nginx)
                      │    /api   → api Service      → api pods      │  (Node.js + Express)
                      └──────────────────────────────┬──────────────┘
                                                     │
                          ┌──────────────────────────┼───────────────┐
                          ▼                                            ▼
                 postgres Service (headless)                  redis Service
                 → postgres StatefulSet + PVC                 → redis Deployment
```

## Project layout

```
taskapp/
├── api/            # Node.js + Express backend (GET/POST /api/tasks, /healthz/*)
│   ├── Dockerfile
│   ├── package.json
│   └── server.js
├── frontend/       # Static SPA served by unprivileged nginx, proxies /api → api Service
│   ├── Dockerfile
│   ├── index.html
│   └── nginx.conf
└── k8s/            # All Kubernetes manifests (deployed with Kustomize)
    ├── namespace.yaml
    ├── postgres.yaml       # StatefulSet + headless Service + PVC + Secret
    ├── redis.yaml          # Deployment + Service
    ├── api.yaml            # Deployment + ConfigMap + Secret + init container + probes
    ├── frontend.yaml       # Deployment + Service + probes
    ├── ingress.yaml        # Ingress (+ TLS, commented out)
    ├── hpa-pdb.yaml        # HPA + PodDisruptionBudget
    ├── networkpolicy.yaml  # NetworkPolicy (needs a CNI that enforces it; not enabled in kustomization)
    └── kustomization.yaml
```

## Components

- **Frontend** ([`frontend/`](frontend/)) — a static `index.html` SPA served by unprivileged nginx. nginx proxies `/api` to the API Service by its DNS name `api.taskapp.svc.cluster.local`.
- **API** ([`api/`](api/)) — Express server exposing `GET/POST /api/tasks` and health endpoints `/healthz/live` and `/healthz/ready`. Reads DB/Redis config from env (injected by ConfigMap + Secret). Caches the task list in Redis for 10s.
- **PostgreSQL** — durable storage, running as a StatefulSet so data survives pod restarts thanks to its PVC.
- **Redis** — ephemeral cache (no durable storage).

⚠️ The API's readiness probe checks the DB connection — API pods receive no traffic until Postgres is actually ready.

## Build & push images

The manifests reference `ghcr.io/your-org/taskapp-api:1.0.0` and `...frontend:1.0.0`. Build your own images and push them to a registry your cluster can pull from:

```bash
cd api
docker build -t ghcr.io/your-org/taskapp-api:1.0.0 .
docker push ghcr.io/your-org/taskapp-api:1.0.0

cd ../frontend
docker build -t ghcr.io/your-org/taskapp-frontend:1.0.0 .
docker push ghcr.io/your-org/taskapp-frontend:1.0.0
```

**On a local cluster (kind/minikube)** you can skip the registry and load images directly:

```bash
# kind
kind load docker-image ghcr.io/your-org/taskapp-api:1.0.0 --name k8s-course
kind load docker-image ghcr.io/your-org/taskapp-frontend:1.0.0 --name k8s-course

# minikube — build straight into the cluster's docker
eval $(minikube docker-env)
docker build -t ghcr.io/your-org/taskapp-api:1.0.0 api
docker build -t ghcr.io/your-org/taskapp-frontend:1.0.0 frontend
```

Then edit the two `image:` lines in [`k8s/api.yaml`](k8s/api.yaml) and [`k8s/frontend.yaml`](k8s/frontend.yaml) to match your tags (or use `kubectl set image` later).

## Deploy

Install an ingress controller if you don't have one:

```bash
# minikube
minikube addons enable ingress

# kind
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
```

Deploy the whole stack with Kustomize (from the repo root):

```bash
kubectl apply -k taskapp/k8s/
```

Watch it come up (ordering matters — the API's init container waits for Postgres):

```bash
kubectl -n taskapp get pods -w
```

## Access the app

Point `taskapp.local` at the cluster:

```bash
kubectl -n taskapp get ingress
minikube ip     # minikube: get the IP, e.g. 192.168.49.2

# Add a hosts entry (use the ingress IP; use 127.0.0.1 for kind)
echo "127.0.0.1 taskapp.local" | sudo tee -a /etc/hosts
```

Open `http://taskapp.local`. Add a task, refresh — the `served from:` line flips between `db` and `cache` as the Redis cache fills and expires.

No ingress? Use port-forward:

```bash
kubectl -n taskapp port-forward svc/frontend 8080:80
# http://localhost:8080
```

## Operations

**Zero-downtime rolling update** (the Deployment uses `maxUnavailable: 0` + `maxSurge: 1` with readiness probes):

```bash
kubectl -n taskapp set image deployment/api api=ghcr.io/your-org/taskapp-api:1.1.0
kubectl -n taskapp rollout status deployment/api

# Roll back if needed
kubectl -n taskapp rollout undo deployment/api
```

**Autoscaling** — the API has an HPA (70% CPU target, 2→10 replicas, needs metrics-server):

```bash
kubectl -n taskapp get hpa api -w
```

**Network isolation** (optional, needs a policy-enforcing CNI like Calico/Cilium):

```bash
kubectl apply -f taskapp/k8s/networkpolicy.yaml
```

For TLS, install cert-manager, issue a certificate into a Secret named `taskapp-tls`, and uncomment the `tls:` block in [`k8s/ingress.yaml`](k8s/ingress.yaml).

## Cleanup

```bash
kubectl delete -k taskapp/k8s/
# or: kubectl delete namespace taskapp
```

---

📚 This app is the capstone project of the Kubernetes course in this repo — see the step-by-step labs in [en/10-fullstack-project](../en/10-fullstack-project/README.md) (or the [Vietnamese version](../vi/10-fullstack-project/README.md)).
