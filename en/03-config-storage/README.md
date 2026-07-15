# Module 03 — Config & Storage

## Learning objectives

By the end of this module you will:

- Separate **configuration** from your image using **ConfigMaps**.
- Handle sensitive data with **Secrets** — and understand why base64 is **not** security.
- Inject configuration as **environment variables** and as **mounted files**.
- Understand Kubernetes **Volumes**: `emptyDir`, `hostPath`, and the volume/volumeMount pattern.
- Provision durable storage with **PersistentVolume**, **PersistentVolumeClaim**, and **StorageClass**.
- Run a stateful app (a database) with a **StatefulSet** and `volumeClaimTemplates`.

Reusable manifests for this module live in
[`manifests/labs/03-configmap.yaml`](../../manifests/labs/03-configmap.yaml),
[`manifests/labs/03-secret.yaml`](../../manifests/labs/03-secret.yaml), and
[`manifests/labs/03-pvc.yaml`](../../manifests/labs/03-pvc.yaml).

---

## 1. Why separate config from code?

A container image should be **immutable and environment-agnostic** — the same image runs in dev, staging, and prod. What changes between environments is **configuration**: log levels, feature flags, database hostnames, credentials.

Baking config into the image forces a rebuild for every change and leaks secrets into image layers. Kubernetes gives you two objects to inject config at runtime:

- **ConfigMap** — non-sensitive key/value data and config files.
- **Secret** — sensitive data (passwords, tokens, TLS keys), handled slightly more carefully.

📌 **Key idea:** Build the image once. Inject everything environment-specific at deploy time.

---

## 2. ConfigMaps

A **ConfigMap** stores non-confidential data as key/value pairs. Values can be short strings (env vars) or whole files.

### Creating a ConfigMap

From literals and files imperatively:

```bash
# From key=value literals
kubectl create configmap app-config \
  --from-literal=APP_ENV=production \
  --from-literal=LOG_LEVEL=info

# From a file (key = filename, value = file contents)
kubectl create configmap app-files --from-file=app.properties

# From every file in a directory
kubectl create configmap app-files --from-file=./config/
```

Or declaratively (preferred — it lives in git):

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config
data:
  APP_ENV: "production"
  LOG_LEVEL: "info"
  app.properties: |
    ui.theme=dark
    ui.locale=en-US
    feature.beta=true
```

### Consuming a ConfigMap as environment variables

```yaml
    env:
      - name: LOG_LEVEL
        valueFrom:
          configMapKeyRef:
            name: app-config
            key: LOG_LEVEL
```

Or pull **every** key at once with `envFrom` (each key becomes an env var):

```yaml
    envFrom:
      - configMapRef:
          name: app-config
```

### Consuming a ConfigMap as mounted files

Each key becomes a file in the mount directory; the value is the file content:

```yaml
    volumeMounts:
      - name: config-vol
        mountPath: /etc/app
        readOnly: true
  volumes:
    - name: config-vol
      configMap:
        name: app-config
```

This creates `/etc/app/APP_ENV`, `/etc/app/LOG_LEVEL`, `/etc/app/app.properties`.

⚠️ **Env vars are read once at container start.** Mounted ConfigMap files are updated in place (with a short delay) when the ConfigMap changes — but your app must re-read the file to notice. Env-var consumers require a Pod restart to pick up changes.

### Immutability

Setting `immutable: true` prevents accidental edits and lets the kubelet stop watching the object, reducing API-server load in large clusters. To change an immutable ConfigMap you must delete and recreate it.

```yaml
immutable: true
```

---

## 3. Secrets

A **Secret** is like a ConfigMap but intended for sensitive data. Kubernetes stores Secret values **base64-encoded**.

⚠️ **base64 is encoding, NOT encryption.** Anyone who can `kubectl get secret -o yaml` can decode the value with `base64 -d`. A Secret's real protection comes from **RBAC** (who may read it) and **encryption at rest** for etcd (which you must enable — it's off by default in many setups). Treat Secret manifests as sensitive as the passwords inside them.

### Secret types

| Type | Purpose |
|------|---------|
| `Opaque` | Arbitrary user-defined key/value data (the default). |
| `kubernetes.io/dockerconfigjson` | Registry credentials for pulling private images (`imagePullSecrets`). |
| `kubernetes.io/tls` | A TLS certificate + private key (`tls.crt`, `tls.key`), used by Ingress. |
| `kubernetes.io/service-account-token` | Auto-managed token for a ServiceAccount. |

### Creating Secrets

```bash
# Opaque, from literals
kubectl create secret generic app-secret \
  --from-literal=DB_USER=appuser \
  --from-literal=DB_PASSWORD='s3cr3t-p@ssw0rd'

# docker-registry — for pulling private images
kubectl create secret docker-registry regcred \
  --docker-server=registry.example.com \
  --docker-username=me --docker-password=$TOKEN

# tls — from a cert and key on disk
kubectl create secret tls web-tls --cert=tls.crt --key=tls.key
```

Declaratively, prefer `stringData` (plain text that Kubernetes encodes for you):

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: app-secret
type: Opaque
stringData:
  DB_USER: "appuser"
  DB_PASSWORD: "s3cr3t-p@ssw0rd"
```

### Consuming Secrets

As env vars (individually or with `envFrom` + `secretRef`):

```yaml
    env:
      - name: DB_PASSWORD
        valueFrom:
          secretKeyRef:
            name: app-secret
            key: DB_PASSWORD
```

As mounted files (each key is a file; permissions default to `0644`, tunable via `defaultMode`):

```yaml
    volumeMounts:
      - name: secret-vol
        mountPath: /etc/secrets
        readOnly: true
  volumes:
    - name: secret-vol
      secret:
        secretName: app-secret
```

📌 Mounting Secrets as files is generally safer than env vars: env vars can leak via `kubectl describe`, crash dumps, or child-process inheritance.

### Keeping Secrets out of git

Never commit raw Secret YAML. Options:

- **Sealed Secrets** (Bitnami) — encrypt a Secret into a `SealedSecret` that is safe to commit; a controller in-cluster decrypts it. Public-key encrypt, in-cluster decrypt.
- **External Secrets Operator** — sync Secrets from a manager (AWS Secrets Manager, HashiCorp Vault, GCP Secret Manager) into native Secrets at runtime.
- **SOPS + age/KMS** — encrypt values in the file; decrypt during CI/CD.

---

## 4. Environment variables and `envFrom`

You can set env vars inline, from a ConfigMap/Secret key, or import an entire object:

```yaml
    env:
      - name: GREETING              # literal value
        value: "hello"
      - name: LOG_LEVEL             # from a ConfigMap key
        valueFrom:
          configMapKeyRef: { name: app-config, key: LOG_LEVEL }
      - name: POD_IP                # from Pod metadata (downward API)
        valueFrom:
          fieldRef: { fieldPath: status.podIP }
    envFrom:                         # import ALL keys from these objects
      - configMapRef: { name: app-config }
      - secretRef: { name: app-secret }
```

📌 An explicit `env` entry always wins over the same key coming from `envFrom`.

---

## 5. Volumes

A container's filesystem is **ephemeral** — it's wiped when the container restarts. A **Volume** is storage attached to a Pod that outlives individual container restarts. You declare a volume under `spec.volumes` and mount it into a container with `volumeMounts`.

### emptyDir

An empty directory created when the Pod starts, deleted when the Pod is removed. Great for scratch space or sharing files **between containers in the same Pod**.

```yaml
  volumes:
    - name: cache
      emptyDir: {}
```

### hostPath

Mounts a file or directory from the **node's** filesystem into the Pod.

```yaml
  volumes:
    - name: node-logs
      hostPath:
        path: /var/log
        type: Directory
```

⚠️ **`hostPath` is dangerous.** It ties the Pod to a specific node, breaks if the Pod is rescheduled elsewhere, and — because it can mount any host path (including `/`, the container runtime socket, or SSH keys) — is a major **security risk** and a common privilege-escalation vector. Avoid it except for node-level system agents (log/metrics collectors). For real persistence, use PersistentVolumes.

### The volume / volumeMount pattern

Two fields, always paired: `volumes` (defined once at Pod level) and `volumeMounts` (per container, referencing a volume by name and giving it a `mountPath`). Multiple containers can mount the same volume to share data.

---

## 6. Persistent storage: PV, PVC, StorageClass

For storage that survives Pod deletion, Kubernetes splits the concern in two:

- **PersistentVolume (PV)** — a piece of real storage in the cluster (an EBS volume, an NFS export, a local disk). Cluster-scoped, provisioned by an admin or dynamically.
- **PersistentVolumeClaim (PVC)** — a *request* for storage by a user ("I need 5Gi, ReadWriteOnce"). Namespaced. Kubernetes **binds** a PVC to a matching PV.

This decouples the app (which just asks for a claim) from the infrastructure (which provides volumes).

### StorageClass & dynamic provisioning

A **StorageClass** defines a "kind" of storage and a **provisioner**. When a PVC references a StorageClass (or the cluster default), Kubernetes **dynamically creates a PV** on demand — no admin pre-provisioning needed. This is the normal path on every cloud.

```bash
kubectl get storageclass          # the (default) class is marked
```

### PVC example

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data-pvc
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
  # storageClassName: standard   # omit to use the default class
```

### Access modes

- **ReadWriteOnce (RWO)** — mounted read-write by a **single node** (most block storage). Multiple Pods can share it only if on the same node.
- **ReadOnlyMany (ROX)** — read-only by many nodes.
- **ReadWriteMany (RWX)** — read-write by many nodes (needs a shared filesystem like NFS/CephFS).
- **ReadWriteOncePod (RWOP)** — read-write by exactly one **Pod** (v1.29+ stable).

### Reclaim policies

What happens to the PV when its PVC is deleted (`persistentVolumeReclaimPolicy`):

- **Delete** — the underlying storage is deleted too. The default for most dynamic StorageClasses. ⚠️ Delete the PVC and your data is gone.
- **Retain** — the PV is kept (data preserved) but must be manually reclaimed. Safer for important data.
- **Recycle** — deprecated; do not use.

---

## 7. StatefulSets

Deployments are for **stateless** apps: Pods are interchangeable, get random names, and have no stable identity or storage. That breaks for databases, message queues, and clustered systems where each replica has its **own identity and its own data**.

A **StatefulSet** provides:

- **Stable network identity** — Pods are named `<name>-0`, `<name>-1`, … (ordinal, not random) and get a stable DNS name via a **headless Service** (`db-0.db.default.svc.cluster.local`).
- **Ordered, graceful deployment & scaling** — Pods are created/updated `0, 1, 2 …` and terminated in reverse. `db-1` won't start until `db-0` is Ready.
- **Stable per-Pod storage** — via `volumeClaimTemplates`, each Pod gets its **own** PVC (`data-db-0`, `data-db-1`) that is **reattached** to the same ordinal on reschedule. Deleting the StatefulSet does **not** delete these PVCs.

### StatefulSet snippet (a database)

```yaml
apiVersion: v1
kind: Service                      # headless Service = stable DNS per Pod
metadata:
  name: db
spec:
  clusterIP: None                  # <-- headless
  selector: { app: db }
  ports:
    - port: 5432
      name: postgres
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db                  # must match the headless Service
  replicas: 3
  selector:
    matchLabels: { app: db }
  template:
    metadata:
      labels: { app: db }
    spec:
      containers:
        - name: postgres
          image: postgres:16
          ports:
            - containerPort: 5432
          env:
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef: { name: app-secret, key: DB_PASSWORD }
          volumeMounts:
            - name: data
              mountPath: /var/lib/postgresql/data
  volumeClaimTemplates:            # one PVC per Pod, auto-created
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 5Gi
```

📌 A production database also needs replication/backups configured **inside** the app — a StatefulSet gives stable identity and storage, not automatic HA.

---

## 8. 🧪 Lab 1 — ConfigMap + Secret as env vars and files

Create both objects, then a Pod that consumes them both ways.

```bash
# 1. Create the ConfigMap and Secret from the saved manifests
kubectl apply -f manifests/labs/03-configmap.yaml
kubectl apply -f manifests/labs/03-secret.yaml

# 2. Inspect them
kubectl get configmap app-config -o yaml
kubectl get secret app-secret -o jsonpath='{.data.DB_PASSWORD}' | base64 -d ; echo
#   ^ note: you just decoded a "Secret" with one command — base64 is not security!
```

Now a Pod consuming both:

```yaml
# demo-pod.yaml
apiVersion: v1
kind: Pod
metadata:
  name: demo
spec:
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh", "-c", "sleep 3600"]
      envFrom:
        - configMapRef: { name: app-config }   # all ConfigMap keys as env
      env:
        - name: DB_PASSWORD                     # one Secret key as env
          valueFrom:
            secretKeyRef: { name: app-secret, key: DB_PASSWORD }
      volumeMounts:
        - name: config-vol
          mountPath: /etc/app
          readOnly: true
        - name: secret-vol
          mountPath: /etc/secret
          readOnly: true
  volumes:
    - name: config-vol
      configMap: { name: app-config }
    - name: secret-vol
      secret: { secretName: app-secret }
```

```bash
kubectl apply -f demo-pod.yaml
kubectl wait --for=condition=Ready pod/demo --timeout=60s

# Env vars from ConfigMap + Secret
kubectl exec demo -- sh -c 'echo "APP_ENV=$APP_ENV  LOG_LEVEL=$LOG_LEVEL  DB_PASSWORD=$DB_PASSWORD"'

# Mounted files
kubectl exec demo -- ls /etc/app /etc/secret
kubectl exec demo -- cat /etc/app/app.properties
kubectl exec demo -- cat /etc/secret/DB_USER ; echo

# Clean up
kubectl delete pod demo
```

**What you saw:** the same ConfigMap and Secret surfaced both as environment variables and as files on disk — the two ways apps consume config.

---

## 9. 🧪 Lab 2 — PVC persistence across Pod deletion

Prove that data on a PVC survives a Pod being deleted and recreated.

```bash
# 1. Create the PVC
kubectl apply -f manifests/labs/03-pvc.yaml
kubectl get pvc data-pvc
#   STATUS may be Pending until a Pod mounts it (WaitForFirstConsumer binding).
```

```yaml
# writer-pod.yaml
apiVersion: v1
kind: Pod
metadata:
  name: writer
spec:
  containers:
    - name: app
      image: busybox:1.36
      command: ["sh", "-c", "sleep 3600"]
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: data-pvc
```

```bash
# 2. Mount it and write a file
kubectl apply -f writer-pod.yaml
kubectl wait --for=condition=Ready pod/writer --timeout=60s
kubectl exec writer -- sh -c 'echo "persisted at $(date)" > /data/hello.txt'
kubectl exec writer -- cat /data/hello.txt

# 3. Delete the Pod (the PVC/PV stay!)
kubectl delete pod writer

# 4. Recreate the SAME Pod (re-mounts the same PVC)
kubectl apply -f writer-pod.yaml
kubectl wait --for=condition=Ready pod/writer --timeout=60s

# 5. The data is still there
kubectl exec writer -- cat /data/hello.txt      # <-- your original message survives

# Clean up (keep or delete the PVC — deleting it may delete the data via reclaim policy)
kubectl delete pod writer
kubectl delete pvc data-pvc
```

**What you saw:** the container filesystem is ephemeral, but the PVC-backed `/data` survived Pod deletion. The Volume's lifecycle is independent of the Pod's.

---

## Recap

- **ConfigMaps** hold non-secret config; **Secrets** hold sensitive data — both consumable as **env vars** (`env`/`envFrom`) or **mounted files**.
- **base64 is encoding, not encryption** — protect Secrets with RBAC, etcd encryption-at-rest, and keep them out of git (Sealed Secrets / External Secrets).
- **Volumes** attach storage to Pods: `emptyDir` (scratch), `hostPath` (dangerous, node-local), via the `volumes` + `volumeMounts` pattern.
- **PVC** requests storage, **PV** provides it, **StorageClass** provisions PVs **dynamically**. Mind **access modes** and **reclaim policies** (Delete vs Retain).
- **StatefulSets** give stateful apps stable identities, ordered rollout, and per-Pod PVCs via `volumeClaimTemplates`.

## Self-check

1. Why is `base64` on a Secret not a security measure, and what actually protects Secrets?
2. What's the difference between consuming a ConfigMap via `envFrom` versus mounting it as a volume — and which picks up live updates?
3. What does a PVC bind to, and who creates that object under dynamic provisioning?
4. If a StorageClass uses reclaim policy `Delete`, what happens to your data when you delete the PVC?
5. Name two things a StatefulSet gives a database that a Deployment does not.

➡️ Next: [04 — Networking](../04-networking/README.md)
