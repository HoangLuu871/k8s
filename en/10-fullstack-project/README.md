# Module 10 — Fullstack Capstone

This is where everything comes together. You'll deploy a **complete fullstack application** to Kubernetes using every concept from modules 00–09.

## What you're building

A **Task app**: a React SPA talking to a REST API, backed by PostgreSQL and cached with Redis, exposed through an Ingress.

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

Every tier maps to concepts you've learned:

| Tier | Kubernetes objects | Module |
|------|--------------------|--------|
| Frontend | Deployment + Service + probes | 02, 06 |
| API | Deployment + ConfigMap + Secret + init container + probes | 02, 03, 05, 06 |
| PostgreSQL | StatefulSet + headless Service + PVC + Secret | 03 |
| Redis | Deployment + Service | 02 |
| Entry | Ingress (+ TLS) | 04 |
| Scale/resilience | HPA + PodDisruptionBudget | 08, 09 |
| Security | securityContext + NetworkPolicy + PSA | 07 |

📌 All manifests live in [`../../manifests/fullstack/`](../../manifests/fullstack/). The reference app source is in [`../../app/`](../../app/).

---

## Learning objectives

By the end you will have:

- Built and containerized a frontend and backend.
- Deployed a multi-tier app with **stateful** and **stateless** components.
- Wired services together using **cluster DNS**.
- Exposed the app via **Ingress**.
- Added **autoscaling, health checks, secrets, and network isolation**.
- Performed a **zero-downtime rolling update** and a **rollback**.

---

## 1. Understand the app

- **Frontend** ([`app/frontend/`](../../app/frontend/)) — a static `index.html` SPA served by unprivileged nginx. nginx proxies `/api` to the API Service by its DNS name `api.taskapp.svc.cluster.local`.
- **API** ([`app/api/`](../../app/api/)) — Express server exposing `GET/POST /api/tasks` and health endpoints `/healthz/live` and `/healthz/ready`. Reads DB/Redis config from env (injected by ConfigMap + Secret). Caches the task list in Redis for 10s.
- **PostgreSQL** — the durable store. Runs as a StatefulSet so its data survives pod restarts via a PVC.
- **Redis** — an ephemeral cache (no persistence).

⚠️ The API's readiness probe checks the DB connection — so the API pod won't receive traffic until Postgres is actually reachable. That's how you avoid serving errors during startup.

---

## 2. Build & push the images

The manifests reference `ghcr.io/your-org/taskapp-api:1.0.0` and `...frontend:1.0.0`. Build your own and push to a registry your cluster can pull from.

```bash
cd app/api
docker build -t ghcr.io/your-org/taskapp-api:1.0.0 .
docker push ghcr.io/your-org/taskapp-api:1.0.0

cd ../frontend
docker build -t ghcr.io/your-org/taskapp-frontend:1.0.0 .
docker push ghcr.io/your-org/taskapp-frontend:1.0.0
```

**On a local cluster (kind/minikube)** you can skip a registry by loading images directly:

```bash
# kind
kind load docker-image ghcr.io/your-org/taskapp-api:1.0.0 --name k8s-course
kind load docker-image ghcr.io/your-org/taskapp-frontend:1.0.0 --name k8s-course

# minikube — build straight into the cluster's docker
eval $(minikube docker-env)
docker build -t ghcr.io/your-org/taskapp-api:1.0.0 app/api
docker build -t ghcr.io/your-org/taskapp-frontend:1.0.0 app/frontend
```

Then edit the two `image:` lines in [`03-api.yaml`](../../manifests/fullstack/03-api.yaml) and [`04-frontend.yaml`](../../manifests/fullstack/04-frontend.yaml) to match your tags (or use `kubectl set image` later).

---

## 3. 🧪 Lab: Deploy the whole stack

Install an ingress controller if you don't have one:

```bash
# minikube
minikube addons enable ingress

# kind
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
```

Deploy everything with Kustomize:

```bash
kubectl apply -k manifests/fullstack/
```

Watch it come up (order matters — the API's init container waits for Postgres):

```bash
kubectl -n taskapp get pods -w
```

You should end with something like:

```
NAME                        READY   STATUS    RESTARTS   AGE
api-6b...-abcde             1/1     Running   0          40s
api-6b...-fghij             1/1     Running   0          40s
frontend-77...-klmno        1/1     Running   0          40s
frontend-77...-pqrst        1/1     Running   0          40s
postgres-0                  1/1     Running   0          60s
redis-5c...-uvwxy           1/1     Running   0          60s
```

---

## 4. 🧪 Lab: Reach the app

Point `taskapp.local` at your cluster and open it.

```bash
# Find the ingress address
kubectl -n taskapp get ingress

# minikube: get the IP
minikube ip     # e.g. 192.168.49.2

# Add a hosts entry (use the ingress IP; 127.0.0.1 for kind)
echo "127.0.0.1 taskapp.local" | sudo tee -a /etc/hosts
```

Open `http://taskapp.local` in a browser. Add a task, refresh — the `served from:` line flips between `db` and `cache` as the Redis cache warms and expires.

No ingress? Port-forward instead:

```bash
kubectl -n taskapp port-forward svc/frontend 8080:80
# http://localhost:8080
```

---

## 5. 🧪 Lab: Zero-downtime rolling update

Ship a "v2" of the API without dropping a request.

```bash
# In one terminal, hammer the API to watch for downtime
kubectl -n taskapp run curl --rm -it --image=curlimages/curl --restart=Never -- \
  sh -c 'while true; do curl -s -o /dev/null -w "%{http_code}\n" http://api:8080/healthz/live; sleep 0.5; done'

# In another terminal, roll out a new image
kubectl -n taskapp set image deployment/api api=ghcr.io/your-org/taskapp-api:1.1.0
kubectl -n taskapp rollout status deployment/api
```

Because the Deployment uses `maxUnavailable: 0` + `maxSurge: 1` and a readiness probe, old pods keep serving until new ones are ready. You should see an unbroken stream of `200`s.

Roll back if needed:

```bash
kubectl -n taskapp rollout undo deployment/api
kubectl -n taskapp rollout history deployment/api
```

---

## 6. 🧪 Lab: Autoscaling under load

The API has an HPA (target 70% CPU, 2→10 replicas). Generate load and watch it scale.

```bash
# Requires metrics-server (minikube addons enable metrics-server)
kubectl -n taskapp get hpa api -w   # watch in one terminal

# Generate load in another
kubectl -n taskapp run load --rm -it --image=busybox --restart=Never -- \
  sh -c 'while true; do wget -q -O- http://api:8080/api/tasks; done'
```

Watch `REPLICAS` climb, then fall a few minutes after you stop the load.

---

## 7. 🧪 Lab: Data survives pod loss

Prove Postgres is truly stateful.

```bash
# Add a task via the UI or curl, then delete the DB pod
kubectl -n taskapp delete pod postgres-0

# The StatefulSet recreates it, re-attaching the same PVC
kubectl -n taskapp get pods -w

# Reload the app — your tasks are still there.
```

📌 The PVC (via `volumeClaimTemplates`) is what makes the data durable. Delete the PVC and the data is gone — that's intentional and separate from the pod lifecycle.

---

## 8. Harden it (optional, needs a policy-capable CNI)

```bash
kubectl apply -f manifests/fullstack/07-networkpolicy.yaml
```

Now the API is reachable only from the frontend, and the databases only from the API. Try to `curl` postgres from a random pod — it'll hang/fail.

For TLS, install cert-manager, issue a certificate into a Secret named `taskapp-tls`, and uncomment the `tls:` block in [`05-ingress.yaml`](../../manifests/fullstack/05-ingress.yaml).

---

## 9. Production checklist for this app

- [x] Liveness + readiness probes on every workload
- [x] Resource requests/limits everywhere
- [x] Secrets not baked into images
- [x] Rolling updates with `maxUnavailable: 0`
- [x] HPA for the stateless tiers
- [x] PodDisruptionBudgets so drains don't take the app down
- [x] StatefulSet + PVC for the database
- [x] Non-root, capability-dropped containers
- [ ] TLS via cert-manager (do it!)
- [ ] NetworkPolicies enforced (needs Calico/Cilium)
- [ ] Real DB migrations (replace the bootstrap SQL)
- [ ] Backups (Velero / managed DB snapshots)
- [ ] CI/CD + GitOps (see module 09)

---

## 10. Clean up

```bash
kubectl delete -k manifests/fullstack/
# or: kubectl delete namespace taskapp
```

---

## 🎓 You made it

You've deployed a real, multi-tier, stateful+stateless application to Kubernetes with autoscaling, health checks, secrets, zero-downtime deploys, and network isolation. That's genuinely production-shaped.

**Where to go next:**
- Wire up the **CI/CD + GitOps** from [module 09](../09-production/README.md) so `git push` deploys this app.
- Sit the **CKAD** (app-focused) or **CKA** (cluster-focused) exam.
- Rebuild the API in Go, or swap the SPA for a real React/Vite build — the manifests don't change.

## Self-check

1. Why is PostgreSQL a StatefulSet while the API is a Deployment?
2. What makes the rolling update zero-downtime here?
3. Why does the API have an init container, and what would happen without it?
4. Where do the DB credentials come from, and why aren't they in the image?

⬅️ Back to the [course index](../README.md)
