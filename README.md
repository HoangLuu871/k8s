# Kubernetes: From Beginning to Master (with Fullstack)

A complete, hands-on Kubernetes course that takes you from zero to deploying and operating a production-grade fullstack application (React + Node/Go API + PostgreSQL + Redis) on Kubernetes.

Available in **English** (`en/`) and **Vietnamese / Tiếng Việt** (`vi/`).

> 🇬🇧 English course → [`en/README.md`](en/README.md)
> 🇻🇳 Khóa học Tiếng Việt → [`vi/README.md`](vi/README.md)

---

## Who this is for

- Developers who know Docker basics and want to run apps on Kubernetes
- Backend/frontend engineers moving into DevOps / platform work
- Anyone preparing for **CKA / CKAD** certification

## What you'll build

Across the course you incrementally build a real fullstack app and run it on Kubernetes:

```
[ Browser ] → [ Ingress ] → [ React frontend ]
                          → [ API (Node.js or Go) ] → [ PostgreSQL ]
                                                     → [ Redis cache ]
```

By the end you'll deploy it with rolling updates, autoscaling, TLS, secrets, monitoring, and a CI/CD pipeline.

---

## Curriculum

| # | Module | You'll learn |
|---|--------|--------------|
| 00 | [Introduction & Setup](en/00-intro/) | Why K8s, architecture, local cluster setup |
| 01 | [Fundamentals](en/01-fundamentals/) | Pods, kubectl, YAML, namespaces |
| 02 | [Core Objects](en/02-core-objects/) | ReplicaSets, Deployments, Services |
| 03 | [Config & Storage](en/03-config-storage/) | ConfigMaps, Secrets, Volumes, PV/PVC, StatefulSets |
| 04 | [Networking](en/04-networking/) | Service types, DNS, Ingress, NetworkPolicies |
| 05 | [Workloads](en/05-workloads/) | Jobs, CronJobs, DaemonSets, init/sidecar containers |
| 06 | [Observability](en/06-observability/) | Probes, logs, metrics, Prometheus/Grafana |
| 07 | [Security](en/07-security/) | RBAC, ServiceAccounts, Pod Security, secrets mgmt |
| 08 | [Advanced](en/08-advanced/) | HPA/VPA, affinity, taints, Helm, operators, CRDs |
| 09 | [Production](en/09-production/) | GitOps, CI/CD, resource mgmt, DR, cost |
| 10 | [Fullstack Capstone](en/10-fullstack-project/) | Deploy the full app end-to-end |

## How to use this course

1. Pick your language folder (`en` or `vi`).
2. Work through modules **in order** — each builds on the last.
3. Every module has a `README.md` (theory) and hands-on labs. Do the labs.
4. Manifests live in [`manifests/`](manifests/) — reusable across both languages.

## Prerequisites

- Comfortable with the command line
- Basic Docker knowledge (images, containers, `docker build`)
- A laptop with 8GB+ RAM (16GB recommended)

See [00-intro/setup](en/00-intro/) to install your local cluster.

## License

Free to use for learning. Attribution appreciated.
