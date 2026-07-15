# Module 07 — Bảo mật

## Mục tiêu

Sau module này bạn sẽ:

- Hiểu **luồng xử lý request của API**: Authentication → Authorization → Admission.
- Cấp quyền tối thiểu (least-privilege) bằng **RBAC** (Role, ClusterRole, binding).
- Gán danh tính cho workload bằng **ServiceAccount** và kiểm soát việc mount token.
- Tăng cường bảo mật Pod bằng **securityContext** và ép **Pod Security Standards** qua **Pod Security Admission**.
- Nắm các best practice về **Secret** và kiến thức cơ bản về **bảo mật image**.

---

## 1. Cách API server quyết định: AuthN → AuthZ → Admission

Mọi request tới cluster (từ `kubectl`, một controller, hay một Pod) đều đến **kube-apiserver** và đi qua ba cổng theo thứ tự:

```
  request ──▶ [ Authentication ] ──▶ [ Authorization ] ──▶ [ Admission ] ──▶ etcd
                 bạn là ai?              được phép không?     biến đổi / kiểm tra
```

- **Authentication (AuthN) — *bạn là ai?*** API server xác minh danh tính qua client cert, bearer token, OIDC token, v.v. Kết quả là một **username** và một tập **group**. Kubernetes **không có đối tượng `User`** — user là bên ngoài; chỉ ServiceAccount là danh tính bên trong cluster.
- **Authorization (AuthZ) — *có được phép không?*** Với danh tính đó, hành động này (verb + resource) có được phép không? Bộ authorizer mặc định là **RBAC**.
- **Admission — *đối tượng có hợp lệ không?*** Sau khi được phép, các admission controller có thể **biến đổi (mutate)** đối tượng (ví dụ chèn giá trị mặc định) hoặc **kiểm tra/từ chối (validate)** nó (ví dụ Pod Security Admission chặn một Pod privileged).

📌 Một request chỉ tới được `etcd` nếu vượt qua **cả ba** cổng. Bị chặn ở bất kỳ bước nào = bị từ chối.

⚠️ Trượt authentication trả về `401 Unauthorized`; trượt authorization trả về `403 Forbidden`. Thông báo khác nhau — hãy đọc kỹ.

---

## 2. RBAC: Kiểm soát truy cập theo vai trò

RBAC liên kết **subject** (ai) với **permission** (làm gì) thông qua **role** và **binding**.

### Role và ClusterRole

| Đối tượng | Phạm vi | Cấp quyền cho |
|-----------|---------|----------------|
| **Role** | một namespace | resource có namespace trong *namespace đó* |
| **ClusterRole** | toàn cluster | resource cấp cluster (node, PV), HOẶC resource có namespace trên *mọi* namespace, HOẶC non-resource URL (`/healthz`) |

### RoleBinding và ClusterRoleBinding

- **RoleBinding** — cấp một Role (hoặc một ClusterRole) **trong phạm vi một namespace**.
- **ClusterRoleBinding** — cấp một ClusterRole **trên toàn cluster**.

💡 Mẫu phổ biến: định nghĩa quyền tái sử dụng một lần bằng **ClusterRole**, rồi cấp theo từng namespace bằng **RoleBinding**. Một RoleBinding tham chiếu tới ClusterRole thì các rule đó chỉ áp dụng **trong namespace của chính nó**.

### Verb & resource

Một **rule** = `apiGroups` + `resources` + `verbs`.

- Các **verb** thường gặp: `get`, `list`, `watch`, `create`, `update`, `patch`, `delete`, `deletecollection`.
- **resources**: `pods`, `deployments`, `services`, `secrets`, subresource như `pods/log`, `pods/exec`.
- **apiGroups**: `""` (core: pods, services, configmaps, secrets), `apps` (deployments), `batch` (jobs), `rbac.authorization.k8s.io`, v.v.

### Subject

Ba loại: **User** (bên ngoài), **Group** (bên ngoài), và **ServiceAccount** (trong cluster). Username của một ServiceAccount là `system:serviceaccount:<namespace>:<name>`.

### Ví dụ đầy đủ — một Role + RoleBinding (chỉ đọc pod)

Xem [`manifests/labs/07-rbac.yaml`](../../manifests/labs/07-rbac.yaml):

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

📌 RBAC **chỉ cộng thêm (additive)** — không có rule từ chối. Mặc định là từ chối; một binding chỉ *cấp thêm* quyền.

⚠️ Đừng bao giờ bind user vào ClusterRole `cluster-admin` có sẵn trừ khi họ thực sự cần toàn quyền. Đó là chế độ toàn năng.

---

## 3. ServiceAccount

Một **ServiceAccount (SA)** là danh tính mà Pod dùng để giao tiếp với API server.

- Mỗi namespace có một **ServiceAccount `default`**. Pod không chỉ định SA sẽ dùng nó.
- Token của SA được project vào Pod tại `/var/run/secrets/kubernetes.io/serviceaccount/token`. Từ v1.24 đây là token **ngắn hạn, tự xoay vòng** (không còn là Secret dài hạn).
- Hãy cho mỗi workload một **SA riêng** chỉ với quyền cần thiết — đừng dựa vào `default`.

### Một workload dùng ServiceAccount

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
      serviceAccountName: pod-reader     # <-- dùng SA của ta (từ 07-rbac.yaml)
      containers:
        - name: app
          image: bitnami/kubectl:latest
          command: ["sleep", "infinity"]
```

### Tắt việc mount token

Nếu một workload không bao giờ gọi API server, đừng mount token — điều này giảm thiệt hại nếu Pod bị chiếm quyền.

```yaml
spec:
  automountServiceAccountToken: false   # đặt trên Pod spec (hoặc trên đối tượng SA)
```

📌 Đặt `automountServiceAccountToken: false` làm mặc định và chỉ mount token ở nơi workload thực sự cần truy cập API.

---

## 4. Bảo mật Pod: securityContext

**`securityContext`** tăng cường bảo mật container/Pod ở mức hệ điều hành. Đặt nó ở mức **pod** (áp dụng cho mọi container) và/hoặc mức **container** (ghi đè).

| Trường | Tác dụng |
|--------|----------|
| `runAsNonRoot: true` | kubelet từ chối khởi động nếu container chạy dưới UID 0 |
| `runAsUser` / `runAsGroup` | ép một UID/GID non-root cụ thể |
| `readOnlyRootFilesystem: true` | `/` của container ở chế độ chỉ đọc (mount emptyDir cho đường dẫn cần ghi) |
| `allowPrivilegeEscalation: false` | chặn setuid/leo quyền cao hơn tiến trình cha |
| `capabilities: { drop: ["ALL"] }` | drop mọi Linux capability, chỉ add lại thứ cần |
| `seccompProfile: { type: RuntimeDefault }` | áp bộ lọc syscall mặc định của runtime |

### Ví dụ Pod đã hardening

Manifest đầy đủ: [`manifests/labs/07-securitycontext.yaml`](../../manifests/labs/07-securitycontext.yaml).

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

⚠️ `runAsNonRoot: true` sẽ lỗi nếu **image** mặc định chạy bằng root. Hãy dùng image non-root (ví dụ `nginx-unprivileged`) hoặc đặt `runAsUser` là một UID non-root hợp lệ mà image hỗ trợ.

### Pod Security Standards & Pod Security Admission

Kubernetes định nghĩa ba **Pod Security Standards** — các profile chính sách tích lũy:

- **Privileged** — không giới hạn (cho workload hạ tầng đáng tin cậy).
- **Baseline** — chặn các cách leo quyền đã biết (không `hostNetwork`, không container privileged) nhưng dễ áp dụng.
- **Restricted** — hardening mạnh: ép `runAsNonRoot`, `drop: ALL` capability, `seccompProfile`, `allowPrivilegeEscalation: false`, v.v. Theo best practice hardening pod hiện tại.

**Pod Security Admission (PSA)** là admission controller có sẵn (stable từ v1.25) ép các standard này **theo từng namespace, qua label**:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: secure-ns
  labels:
    # mode: enforce (từ chối), audit (ghi log), warn (cảnh báo kubectl)
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/enforce-version: latest
    pod-security.kubernetes.io/warn: restricted
    pod-security.kubernetes.io/audit: restricted
```

Bất kỳ Pod nào vi phạm profile `restricted` trong `secure-ns` sẽ **bị từ chối ngay tại bước admission**.

📌 **PodSecurityPolicy (PSP) đã bị xóa trong Kubernetes v1.25.** Nó không còn — đừng dùng. **Pod Security Admission** là bản thay thế có sẵn (dùng OPA/Gatekeeper hoặc Kyverno cho policy phức tạp hơn).

---

## 5. 🧪 Lab 1 — Một ServiceAccount chỉ đọc được Pod

Tạo SA + Role + RoleBinding, rồi kiểm tra quyền bằng `kubectl auth can-i` và giả danh (`--as`).

```bash
# 1. Áp dụng SA + Role + RoleBinding
kubectl apply -f manifests/labs/07-rbac.yaml

# 2. Giả danh ServiceAccount và kiểm tra nó ĐƯỢC làm gì
kubectl auth can-i list pods \
  --as=system:serviceaccount:default:pod-reader
#   -> yes

kubectl auth can-i get pods/log \
  --as=system:serviceaccount:default:pod-reader
#   -> yes

# 3. Kiểm tra nó KHÔNG làm được gì (chỉ đọc, không ghi, không đọc secret)
kubectl auth can-i delete pods \
  --as=system:serviceaccount:default:pod-reader
#   -> no

kubectl auth can-i get secrets \
  --as=system:serviceaccount:default:pod-reader
#   -> no

# 4. Chứng minh từ đầu đến cuối bên trong một Pod dùng SA đó
kubectl run reader --rm -it --restart=Never \
  --image=bitnami/kubectl:latest \
  --overrides='{"spec":{"serviceAccountName":"pod-reader"}}' \
  -- get pods
#   -> liệt kê pod (được phép)

kubectl run reader2 --rm -it --restart=Never \
  --image=bitnami/kubectl:latest \
  --overrides='{"spec":{"serviceAccountName":"pod-reader"}}' \
  -- get secrets
#   -> Error from server (Forbidden): secrets is forbidden

# Dọn dẹp
kubectl delete -f manifests/labs/07-rbac.yaml
```

**Vì sao hoạt động:** `--as` giả danh một subject (cần quyền impersonation, mà cluster-admin có), nên bạn kiểm tra RBAC được mà không cần đổi kubeconfig. Hai lệnh cuối chạy *dưới danh nghĩa* SA thật sự.

---

## 6. 🧪 Lab 2 — Pod hardening + namespace Restricted từ chối Pod privileged

```bash
# 1. Tạo namespace ép standard 'restricted'
kubectl create namespace secure-ns
kubectl label namespace secure-ns \
  pod-security.kubernetes.io/enforce=restricted \
  pod-security.kubernetes.io/warn=restricted

# 2. Một pod tuân thủ, đã hardening được CHẤP NHẬN
kubectl apply -n secure-ns -f manifests/labs/07-securitycontext.yaml
kubectl get pod hardened -n secure-ns        # -> Running

# 3. Một pod privileged bị TỪ CHỐI tại admission
kubectl run bad --image=nginx -n secure-ns \
  --overrides='{"spec":{"containers":[{"name":"bad","image":"nginx","securityContext":{"privileged":true}}]}}'
#   -> Error from server (Forbidden): pods "bad" is forbidden:
#      violates PodSecurity "restricted:latest": privileged (...), ...

# 4. Ngay cả nginx thường cũng bị từ chối — nó chạy bằng root và thiếu các trường bắt buộc
kubectl run plain --image=nginx -n secure-ns
#   -> Forbidden: allowPrivilegeEscalation != false, unrestricted capabilities,
#      runAsNonRoot != true, seccompProfile ...

# Dọn dẹp
kubectl delete namespace secure-ns
```

📌 Label của namespace chính là công tắc ép chính sách. Không mutating webhook, không PSP — chỉ label và controller PSA có sẵn.

---

## 7. Best practice quản lý Secret

Secret của Kubernetes mặc định chỉ được **mã hóa base64**, không phải mã hóa thật. Hãy coi chúng là dữ liệu nhạy cảm:

- **RBAC trên secret** — giới hạn `get`/`list` trên `secrets` cho ít subject nhất. Ai đọc được Secret là đọc được plaintext.
- **Mã hóa khi lưu (encryption at rest)** — bật `EncryptionConfiguration` trên API server để Secret được mã hóa trong `etcd` (lý tưởng là dùng KMS provider, không phải key tĩnh cục bộ).
- **Kho secret bên ngoài** — lưu secret trong **HashiCorp Vault** hoặc kho của cloud (**AWS Secrets Manager**, **GCP Secret Manager**, **Azure Key Vault**) và đồng bộ vào bằng **External Secrets Operator** hoặc CSI driver.
- **Sealed Secrets** (Bitnami) — mã hóa một Secret thành CRD `SealedSecret` **an toàn để commit vào Git**; chỉ controller trong cluster mới giải mã được. Rất hợp GitOps.
- Đừng nhét secret vào image hay commit Secret YAML dạng plaintext vào source control.

⚠️ `kubectl get secret x -o jsonpath='{.data.password}' | base64 -d` lộ plaintext ngay lập tức. Base64 **không** phải bảo mật — RBAC + encryption at rest mới là.

---

## 8. Bảo mật image (ngắn gọn)

- **Quét image** tìm CVE đã biết trong CI (Trivy, Grype, Clair) và chặn build nếu có lỗ hổng nghiêm trọng.
- **Dùng base image tối giản, non-root** (distroless, `-slim`, Alpine, `nginx-unprivileged`) — bề mặt tấn công nhỏ hơn, không có root.
- **Pull từ registry riêng** bằng `imagePullSecrets`:

```yaml
spec:
  imagePullSecrets:
    - name: my-registry-cred    # Secret loại kubernetes.io/dockerconfigjson
  containers:
    - name: app
      image: registry.example.com/team/app:1.2.3   # ghim tag/digest, tránh :latest
```

- **Ghim theo digest** (`image: app@sha256:...`) để bất biến, và giới hạn ai được deploy từ registry nào.

---

## Tóm tắt

- Request đi qua **Authentication → Authorization → Admission**; cả ba đều phải vượt qua.
- **RBAC** là additive: Role/ClusterRole định nghĩa quyền, RoleBinding/ClusterRoleBinding cấp cho subject.
- Cho mỗi workload một **ServiceAccount** riêng; tắt mount token khi không dùng.
- Hardening Pod bằng **securityContext** và ép **Pod Security Standards** theo namespace bằng **Pod Security Admission** (PSP đã bị xóa).
- Bảo vệ **Secret** bằng RBAC + encryption at rest + kho bên ngoài; giữ image được quét và non-root.

## Tự kiểm tra

1. API server chạy AuthN, AuthZ, và Admission theo thứ tự nào?
2. Khác biệt giữa một `RoleBinding` tham chiếu tới `Role` và tới `ClusterRole` là gì?
3. Standard `restricted` yêu cầu những trường `securityContext` nào?
4. Làm sao ép một Pod Security Standard lên một namespace?
5. Vì sao mã hóa base64 không phải là biện pháp bảo mật cho Secret?

➡️ Tiếp theo: [08 — Nâng cao](../08-advanced/README.md)
