# Module 07 — Security

## Learning objectives

By the end of this module you will:

- Understand the **API request flow**: Authentication → Authorization → Admission.
- Grant least-privilege access with **RBAC** (Roles, ClusterRoles, bindings).
- Give workloads an identity with **ServiceAccounts** and control token mounting.
- Harden Pods with **securityContext** and enforce **Pod Security Standards** via **Pod Security Admission**.
- Know the **Secrets** best practices and **image security** basics.

---

## 1. How the API server decides: AuthN → AuthZ → Admission

Every request to the cluster (from `kubectl`, a controller, or a Pod) hits the **kube-apiserver** and passes through three gates in order:

```
  request ──▶ [ Authentication ] ──▶ [ Authorization ] ──▶ [ Admission ] ──▶ etcd
                 who are you?           are you allowed?      mutate / validate
```

- **Authentication (AuthN) — *who are you?*** The API server verifies your identity from a client cert, a bearer token, an OIDC token, etc. The result is a **username** and a set of **groups**. Kubernetes has **no `User` object** — users are external; only ServiceAccounts are in-cluster identities.
- **Authorization (AuthZ) — *are you allowed?*** Given your identity, is this action (verb + resource) permitted? The default authorizer is **RBAC**.
- **Admission — *is this object acceptable?*** After authorization, admission controllers can **mutate** the object (e.g. inject defaults) or **validate/reject** it (e.g. Pod Security Admission blocking a privileged Pod).

📌 A request only reaches `etcd` if it passes **all three** gates. Deny at any stage = rejected.

⚠️ Failing authentication returns `401 Unauthorized`; failing authorization returns `403 Forbidden`. The messages are different — read them.

---

## 2. RBAC: Role-Based Access Control

RBAC ties **subjects** (who) to **permissions** (what) through **roles** and **bindings**.

### Roles vs. ClusterRoles

| Object | Scope | Grants access to |
|--------|-------|------------------|
| **Role** | one namespace | namespaced resources in *that* namespace |
| **ClusterRole** | cluster-wide | cluster-scoped resources (nodes, PVs), OR namespaced resources across *all* namespaces, OR non-resource URLs (`/healthz`) |

### RoleBinding vs. ClusterRoleBinding

- **RoleBinding** — grants a Role (or a ClusterRole) **within a single namespace**.
- **ClusterRoleBinding** — grants a ClusterRole **across the whole cluster**.

💡 A common pattern: define reusable permissions once as a **ClusterRole**, then grant them per-namespace with a **RoleBinding**. A RoleBinding that references a ClusterRole applies those rules **only in its own namespace**.

### Verbs & resources

A **rule** = `apiGroups` + `resources` + `verbs`.

- Common **verbs**: `get`, `list`, `watch`, `create`, `update`, `patch`, `delete`, `deletecollection`.
- **resources**: `pods`, `deployments`, `services`, `secrets`, subresources like `pods/log`, `pods/exec`.
- **apiGroups**: `""` (core: pods, services, configmaps, secrets), `apps` (deployments), `batch` (jobs), `rbac.authorization.k8s.io`, etc.

### Subjects

Three kinds: **User** (external), **Group** (external), and **ServiceAccount** (in-cluster). A ServiceAccount's username is `system:serviceaccount:<namespace>:<name>`.

### Full example — a Role + RoleBinding (read-only pods)

See [`manifests/labs/07-rbac.yaml`](../../manifests/labs/07-rbac.yaml):

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-reader
  namespace: default
rules:
  - apiGroups: [""]           # core API group
    resources: ["pods"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: pod-reader-binding
  namespace: default
subjects:
  - kind: ServiceAccount
    name: pod-reader
    namespace: default
roleRef:
  kind: Role
  name: pod-reader
  apiGroup: rbac.authorization.k8s.io
```

📌 RBAC is **purely additive** — there are no deny rules. Access is denied by default; a binding only ever *grants*.

⚠️ Never bind users to the built-in `cluster-admin` ClusterRole unless they truly need full control. It is god-mode.

---

## 3. ServiceAccounts

A **ServiceAccount (SA)** is the identity a Pod uses to talk to the API server.

- Every namespace has a **`default` ServiceAccount**. Pods that don't name one get it.
- The SA's token is projected into the Pod at `/var/run/secrets/kubernetes.io/serviceaccount/token`. Since v1.24 these are **short-lived, auto-rotated** tokens (not long-lived Secrets).
- Give each workload its **own SA** with only the permissions it needs — don't rely on `default`.

### A workload using a ServiceAccount

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: reader-app
spec:
  replicas: 1
  selector: { matchLabels: { app: reader-app } }
  template:
    metadata: { labels: { app: reader-app } }
    spec:
      serviceAccountName: pod-reader     # <-- use our SA (from 07-rbac.yaml)
      containers:
        - name: app
          image: bitnami/kubectl:latest
          command: ["sleep", "infinity"]
```

### Disabling token mounting

If a workload never calls the API server, don't mount a token at all — it reduces blast radius if the Pod is compromised.

```yaml
spec:
  automountServiceAccountToken: false   # on the Pod spec (or on the SA object)
```

📌 Set `automountServiceAccountToken: false` by default and only mount tokens where a workload genuinely needs API access.

---

## 4. Pod security: securityContext

The **`securityContext`** hardens the container/Pod at the OS level. Set it at the **pod** level (applies to all containers) and/or the **container** level (overrides).

| Field | What it does |
|-------|--------------|
| `runAsNonRoot: true` | kubelet refuses to start the container if it would run as UID 0 |
| `runAsUser` / `runAsGroup` | force a specific non-root UID/GID |
| `readOnlyRootFilesystem: true` | container's `/` is read-only (mount emptyDir for writable paths) |
| `allowPrivilegeEscalation: false` | block setuid/gaining more privileges than the parent |
| `capabilities: { drop: ["ALL"] }` | drop all Linux capabilities, add back only what's needed |
| `seccompProfile: { type: RuntimeDefault }` | apply the runtime's default syscall filter |

### Hardened Pod example

Full manifest: [`manifests/labs/07-securitycontext.yaml`](../../manifests/labs/07-securitycontext.yaml).

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: hardened
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 101
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: web
      image: nginxinc/nginx-unprivileged:1.27
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: ["ALL"] }
```

⚠️ `runAsNonRoot: true` fails if the **image** defaults to root. Use a non-root image (e.g. `nginx-unprivileged`) or set `runAsUser` to a valid non-root UID that the image supports.

### Pod Security Standards & Pod Security Admission

Kubernetes defines three **Pod Security Standards** — cumulative policy profiles:

- **Privileged** — no restrictions (for trusted, infra workloads).
- **Baseline** — blocks known privilege escalations (no `hostNetwork`, no privileged containers) but is easy to adopt.
- **Restricted** — heavily hardened: enforces `runAsNonRoot`, `drop: ALL` capabilities, `seccompProfile`, `allowPrivilegeEscalation: false`, etc. Follows current pod-hardening best practices.

**Pod Security Admission (PSA)** is the built-in admission controller (stable since v1.25) that enforces these standards **per namespace, via labels**:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: secure-ns
  labels:
    # modes: enforce (reject), audit (log), warn (kubectl warning)
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/enforce-version: latest
    pod-security.kubernetes.io/warn: restricted
    pod-security.kubernetes.io/audit: restricted
```

Any Pod that violates the `restricted` profile in `secure-ns` is **rejected at admission time**.

📌 **PodSecurityPolicy (PSP) was removed in Kubernetes v1.25.** It is gone — do not use it. **Pod Security Admission** is its built-in replacement (use OPA/Gatekeeper or Kyverno for more complex policy).

---

## 5. 🧪 Lab 1 — A ServiceAccount that can only read Pods

Create the SA + Role + RoleBinding, then verify permissions with `kubectl auth can-i` and impersonation (`--as`).

```bash
# 1. Apply the SA + Role + RoleBinding
kubectl apply -f manifests/labs/07-rbac.yaml

# 2. Impersonate the ServiceAccount and check what it CAN do
kubectl auth can-i list pods \
  --as=system:serviceaccount:default:pod-reader
#   -> yes

kubectl auth can-i get pods/log \
  --as=system:serviceaccount:default:pod-reader
#   -> yes

# 3. Check what it CANNOT do (read-only, no writes, no secrets)
kubectl auth can-i delete pods \
  --as=system:serviceaccount:default:pod-reader
#   -> no

kubectl auth can-i get secrets \
  --as=system:serviceaccount:default:pod-reader
#   -> no

# 4. Prove it end-to-end from inside a Pod using that SA
kubectl run reader --rm -it --restart=Never \
  --image=bitnami/kubectl:latest \
  --overrides='{"spec":{"serviceAccountName":"pod-reader"}}' \
  -- get pods
#   -> lists pods (allowed)

kubectl run reader2 --rm -it --restart=Never \
  --image=bitnami/kubectl:latest \
  --overrides='{"spec":{"serviceAccountName":"pod-reader"}}' \
  -- get secrets
#   -> Error from server (Forbidden): secrets is forbidden

# Clean up
kubectl delete -f manifests/labs/07-rbac.yaml
```

**Why this works:** `--as` impersonates a subject (needs impersonation rights, which cluster-admin has), so you can test RBAC without switching kubeconfigs. The last two commands run *as* the SA for real.

---

## 6. 🧪 Lab 2 — Hardened pod + Restricted namespace rejects a privileged Pod

```bash
# 1. Create a namespace that enforces the 'restricted' standard
kubectl create namespace secure-ns
kubectl label namespace secure-ns \
  pod-security.kubernetes.io/enforce=restricted \
  pod-security.kubernetes.io/warn=restricted

# 2. A compliant, hardened pod is ACCEPTED
kubectl apply -n secure-ns -f manifests/labs/07-securitycontext.yaml
kubectl get pod hardened -n secure-ns        # -> Running

# 3. A privileged pod is REJECTED at admission
kubectl run bad --image=nginx -n secure-ns \
  --overrides='{"spec":{"containers":[{"name":"bad","image":"nginx","securityContext":{"privileged":true}}]}}'
#   -> Error from server (Forbidden): pods "bad" is forbidden:
#      violates PodSecurity "restricted:latest": privileged (...), ...

# 4. Even a plain nginx is rejected — it runs as root and lacks the required fields
kubectl run plain --image=nginx -n secure-ns
#   -> Forbidden: allowPrivilegeEscalation != false, unrestricted capabilities,
#      runAsNonRoot != true, seccompProfile ...

# Clean up
kubectl delete namespace secure-ns
```

📌 The namespace label is the enforcement switch. No mutating webhook, no PSP — just labels and the built-in PSA controller.

---

## 7. Secrets management best practices

Kubernetes Secrets are only **base64-encoded**, not encrypted, by default. Treat them as sensitive:

- **RBAC on secrets** — restrict `get`/`list` on `secrets` to the fewest subjects. Anyone who can read a Secret can read its plaintext.
- **Encryption at rest** — enable an `EncryptionConfiguration` on the API server so Secrets are encrypted in `etcd` (ideally with a KMS provider, not a static local key).
- **External secret stores** — keep secrets in **HashiCorp Vault** or a cloud manager (**AWS Secrets Manager**, **GCP Secret Manager**, **Azure Key Vault**) and sync them in with the **External Secrets Operator** or a CSI driver.
- **Sealed Secrets** (Bitnami) — encrypt a Secret into a `SealedSecret` CRD that is **safe to commit to Git**; only the in-cluster controller can decrypt it. Great for GitOps.
- Never bake secrets into images or commit plain Secret YAML to source control.

⚠️ `kubectl get secret x -o jsonpath='{.data.password}' | base64 -d` reveals the plaintext instantly. Base64 is **not** security — RBAC + encryption at rest are.

---

## 8. Image security (briefly)

- **Scan images** for known CVEs in CI (Trivy, Grype, Clair) and block builds on criticals.
- **Use minimal, non-root base images** (distroless, `-slim`, Alpine, `nginx-unprivileged`) — smaller attack surface, no root.
- **Pull from private registries** with `imagePullSecrets`:

```yaml
spec:
  imagePullSecrets:
    - name: my-registry-cred    # a Secret of type kubernetes.io/dockerconfigjson
  containers:
    - name: app
      image: registry.example.com/team/app:1.2.3   # pin a tag/digest, avoid :latest
```

- **Pin by digest** (`image: app@sha256:...`) for immutability, and restrict who can deploy which registries.

---

## Recap

- Requests pass **Authentication → Authorization → Admission**; all three must pass.
- **RBAC** is additive: Roles/ClusterRoles define permissions, RoleBindings/ClusterRoleBindings grant them to subjects.
- Give workloads a dedicated **ServiceAccount**; disable token mounting when unused.
- Harden Pods with **securityContext** and enforce **Pod Security Standards** per namespace with **Pod Security Admission** (PSP is removed).
- Protect **Secrets** with RBAC + encryption at rest + external stores; keep images scanned and non-root.

## Self-check

1. In what order does the API server run AuthN, AuthZ, and Admission?
2. What's the difference between a `RoleBinding` referencing a `Role` vs. a `ClusterRole`?
3. Which `securityContext` fields does the `restricted` Pod Security Standard require?
4. How do you enforce a Pod Security Standard on a namespace?
5. Why is base64 encoding not a security measure for Secrets?

➡️ Next: [08 — Advanced](../08-advanced/README.md)
