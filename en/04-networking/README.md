# Module 04 — Networking

## Learning objectives

By the end of this module you will:

- Understand the **Kubernetes networking model** — every Pod gets its own IP on a flat network, no NAT between Pods.
- Know each **Service type** — ClusterIP, NodePort, LoadBalancer, ExternalName, and headless — and when to use each.
- Understand **cluster DNS** (CoreDNS) and how service discovery works.
- Expose HTTP apps with an **Ingress** (host/path routing + TLS termination) and know the Ingress vs. Ingress Controller distinction.
- Restrict Pod-to-Pod traffic with **NetworkPolicies**.

---

## 1. The Kubernetes networking model

Kubernetes has a small set of hard rules every network implementation must satisfy:

- **Every Pod gets its own unique IP address** (cluster-wide, not per-node).
- **Pods can talk to any other Pod** on any node **without NAT** — the IP a Pod sees as its own is the same IP other Pods use to reach it.
- Agents on a node (like the kubelet) can reach all Pods on that node.

The result is a single **flat network**: from a Pod's point of view, the whole cluster looks like one big LAN. There is no port mapping and no address translation between Pods. Containers **inside the same Pod** share one network namespace — they reach each other over `localhost`.

📌 **Key idea:** Pod IPs are flat and routable inside the cluster, but they are **ephemeral** — a Pod that restarts gets a new IP. That's exactly why we need **Services** (a stable address) and **DNS** (a stable name).

### CNI plugins

Kubernetes itself does **not** implement Pod networking. It delegates to a **CNI** (Container Network Interface) plugin that assigns IPs and wires up routes:

- **Flannel** — simplest; a plain overlay network. Does **not** enforce NetworkPolicy on its own.
- **Calico** — popular; supports NetworkPolicy and can run without an overlay (BGP routing).
- **Cilium** — eBPF-based; high performance, rich NetworkPolicy, observability.

⚠️ Your choice of CNI matters later: **NetworkPolicy is only enforced if your CNI supports it** (Calico, Cilium — not Flannel alone).

---

## 2. Services in depth

A **Service** is a stable virtual endpoint in front of a set of Pods selected by labels. Pods come and go; the Service IP and name stay constant. `kube-proxy` programs the rules that load-balance traffic across the matching Pods (the Service's **Endpoints**).

### ClusterIP (recap)

The default type. Gives a **cluster-internal** virtual IP, reachable only from inside the cluster. Use it for service-to-service traffic (frontend → API → database).

```yaml
apiVersion: v1
kind: Service
metadata:
  name: api-svc
spec:
  type: ClusterIP      # default; can be omitted
  selector:
    app: api
  ports:
    - port: 80         # the Service port
      targetPort: 8080 # the container port
```

### NodePort

Opens a **static port on every node** (default range `30000–32767`). Traffic to `<AnyNodeIP>:<nodePort>` is forwarded to the Service, then to a Pod. A NodePort is *also* a ClusterIP underneath.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web-nodeport
spec:
  type: NodePort
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 80
      nodePort: 30080   # optional; auto-assigned if omitted
```

Use it for quick external access in dev/on-prem, or as the target of an external load balancer. Not ideal for production internet traffic (odd ports, no TLS, exposes every node).

### LoadBalancer

Provisions an **external load balancer** (on a cloud provider) with a real public IP that forwards to the Service. It builds on NodePort + ClusterIP. This is the standard way to expose a single service to the internet on a managed cluster.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web-lb
spec:
  type: LoadBalancer
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 80
```

⚠️ On a bare local cluster (kind/minikube) there's no cloud LB, so `EXTERNAL-IP` stays `<pending>`. Use `minikube tunnel`, or install **MetalLB**, to get an address.

### ExternalName

No selector, no proxying. It just returns a **CNAME** to an external DNS name — a way to alias an outside service under a cluster-internal name.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  type: ExternalName
  externalName: mydb.prod.example.com
```

Now Pods can connect to `db` (or `db.default.svc.cluster.local`) and DNS resolves it to the external host.

### Headless Service (`clusterIP: None`)

A Service with `clusterIP: None` gets **no virtual IP**. Instead, DNS returns the **individual Pod IPs** directly. Use it when the client needs to address specific Pods (StatefulSets, databases, peer discovery) rather than a single load-balanced VIP.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: db-headless
spec:
  clusterIP: None
  selector:
    app: db
  ports:
    - port: 5432
```

📌 **When to use which:** ClusterIP for internal traffic · NodePort for simple external/dev access · LoadBalancer for internet on a cloud · ExternalName to alias an outside host · headless for direct per-Pod addressing.

---

## 3. Cluster DNS (CoreDNS)

Every cluster runs **CoreDNS** as an internal DNS server. When a Service is created it automatically gets a DNS name, so code can use names instead of ephemeral IPs.

**Service DNS name format:**

```
<service>.<namespace>.svc.cluster.local
```

Resolution rules from inside a Pod:

- Same namespace → just `api-svc`.
- Other namespace → `api-svc.payments`.
- Fully qualified → `api-svc.payments.svc.cluster.local`.

A Pod's `/etc/resolv.conf` includes `search` domains, so short names get expanded automatically.

- A **ClusterIP** Service name resolves to the single virtual IP.
- A **headless** Service name resolves to the **set of Pod IPs**.
- **Pods** also get DNS records under `pod.cluster.local` (dashed-IP form, e.g. `10-1-2-3.default.pod.cluster.local`), but you rarely use these directly.

🧪 **Quick check inside the cluster:**

```bash
kubectl run dns-test --image=busybox:1.36 --restart=Never -it --rm -- \
  sh -c 'nslookup kubernetes.default; nslookup api-svc'
```

**Service discovery** = "look up the Service name in DNS, get a stable address, kube-proxy load-balances to a healthy Pod." Your app never hardcodes Pod IPs.

---

## 4. Ingress

### The problem

`LoadBalancer` gives one external IP **per Service**. With ten services that's ten load balancers and ten IPs — expensive and unmanageable. You usually want **one entry point** that routes by **hostname and URL path**, and terminates **TLS** in one place.

### Two pieces: resource vs. controller

- **Ingress resource** — a YAML object describing the routing rules (host `shop.example.com`, path `/api` → this Service, etc.). It is just *configuration*; on its own it does nothing.
- **Ingress Controller** — the actual reverse proxy (e.g. **ingress-nginx**, Traefik, HAProxy) running as Pods. It watches Ingress resources and reconfigures itself to match. **You must install one** — a stock cluster has no controller.

📌 The Ingress resource is the *spec*; the Ingress Controller is the *engine* that carries it out.

### Full Ingress with host, path rules, and TLS

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: shop-ingress
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - shop.example.com
      secretName: shop-tls        # a kubernetes.io/tls Secret (cert + key)
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web-svc
                port:
                  number: 80
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: api-svc
                port:
                  number: 80
```

Create the TLS Secret it references:

```bash
kubectl create secret tls shop-tls --cert=tls.crt --key=tls.key
```

**TLS termination** means the controller decrypts HTTPS at the edge and talks plain HTTP to your backends inside the cluster — your app doesn't manage certificates.

---

## 5. NetworkPolicies

### Default-allow behavior

By default, **all Pods can talk to all other Pods** — the network is wide open. The moment you apply a NetworkPolicy that **selects** a Pod, that Pod switches to **default-deny** for the direction(s) named in `policyTypes`, and only the traffic you explicitly allow gets through.

⚠️ NetworkPolicies are enforced by the **CNI**. Flannel alone ignores them; you need Calico, Cilium, or another policy-capable CNI.

### Anatomy of a policy

- `podSelector` — which Pods this policy applies to (empty `{}` = all Pods in the namespace).
- `policyTypes` — `Ingress`, `Egress`, or both.
- `ingress` / `egress` — the allow-lists. Each rule combines `from`/`to` peers (`podSelector`, `namespaceSelector`, `ipBlock`) with `ports`.

### Default-deny + a targeted allow

```yaml
# Deny all ingress to every Pod in the namespace...
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
spec:
  podSelector: {}
  policyTypes: [Ingress]
---
# ...then allow only role=frontend to reach app=backend on TCP 5678.
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-frontend-to-backend
spec:
  podSelector:
    matchLabels:
      app: backend
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels:
              role: frontend
        - namespaceSelector:      # or: any Pod in a namespace labelled team=trusted
            matchLabels:
              team: trusted
      ports:
        - protocol: TCP
          port: 5678
```

📌 Policies are **additive** — if any policy allows a connection, it's permitted. There is no explicit "deny" rule; you deny by *not* allowing.

---

## 6. 🧪 Lab: Ingress routing two services by path

Reusable manifest: [`manifests/labs/04-ingress.yaml`](../../manifests/labs/04-ingress.yaml)

```bash
# 1. Install an ingress controller.
#    minikube:
minikube addons enable ingress
#    kind: apply the ingress-nginx manifest, then wait for it:
# kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
kubectl -n ingress-nginx wait --for=condition=Ready pod \
  -l app.kubernetes.io/component=controller --timeout=120s

# 2. Deploy two apps + the Ingress (routes /web and /api).
kubectl apply -f manifests/labs/04-ingress.yaml

# 3. Point demo.local at the cluster.
#    minikube:
echo "$(minikube ip) demo.local" | sudo tee -a /etc/hosts
#    kind (controller is reachable on localhost): 
# echo "127.0.0.1 demo.local" | sudo tee -a /etc/hosts

# 4. Test both paths — same host, different backends.
curl http://demo.local/web    # -> nginx welcome page
curl http://demo.local/api    # -> "hello from api"
```

**What happened?** One Ingress Controller, one hostname, two paths → two different Services. Add `tls:` + a `demo-tls` Secret (see the commented block in the manifest) to serve it over HTTPS.

```bash
# Clean up
kubectl delete -f manifests/labs/04-ingress.yaml
```

---

## 7. 🧪 Lab: NetworkPolicy that denies traffic

Reusable manifest: [`manifests/labs/04-networkpolicy.yaml`](../../manifests/labs/04-networkpolicy.yaml)

⚠️ Needs a policy-capable CNI. On kind: `kind create cluster --config` with Calico, or `minikube start --cni=calico`.

```bash
# 1. Deploy the backend + Service, and apply the policies.
kubectl apply -f manifests/labs/04-networkpolicy.yaml

# 2. A Pod WITHOUT role=frontend should be BLOCKED.
kubectl run tester --image=busybox:1.36 --restart=Never -it --rm -- \
  wget -qO- --timeout=3 http://backend:5678
#   -> times out / fails: blocked by default-deny + missing label

# 3. A Pod WITH role=frontend should SUCCEED.
kubectl run client --image=busybox:1.36 --labels="role=frontend" \
  --restart=Never -it --rm -- \
  wget -qO- --timeout=3 http://backend:5678
#   -> "hello from backend"
```

**What happened?** The `default-deny-ingress` policy closed the namespace; `allow-frontend-to-backend` reopened exactly one path (Pods labelled `role=frontend` → `app=backend:5678`). The unlabelled `tester` Pod is denied.

```bash
# Clean up
kubectl delete -f manifests/labs/04-networkpolicy.yaml
```

---

## Recap

- Every Pod has its own IP on a **flat, no-NAT network**; **CNI** plugins implement it.
- **Services** give a stable address in front of Pods: **ClusterIP** (internal), **NodePort** (node port), **LoadBalancer** (cloud external), **ExternalName** (alias), **headless** (per-Pod DNS).
- **CoreDNS** resolves `service.namespace.svc.cluster.local` — that's how service discovery works.
- **Ingress** = routing rules (resource) + a reverse proxy (**controller**) for host/path routing and TLS termination.
- **NetworkPolicies** turn a Pod from default-allow to default-deny and are enforced by the CNI.

## Self-check

1. Two Pods on different nodes — do they need NAT to reach each other?
2. Which Service type would you use to expose a website to the internet on a cloud cluster, and which for direct per-Pod DNS?
3. What DNS name resolves the Service `orders` in namespace `shop`?
4. What is the difference between an Ingress resource and an Ingress Controller?
5. You apply a NetworkPolicy selecting Pod X but list no `ingress` rules. What traffic can reach X?

➡️ Next: [05 — Workloads](../05-workloads/README.md)
