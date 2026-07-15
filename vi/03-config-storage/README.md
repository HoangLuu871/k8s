# Module 03 — Cấu hình & Lưu trữ

## Mục tiêu

Sau module này bạn sẽ:

- Tách **cấu hình** khỏi image bằng **ConfigMap**.
- Xử lý dữ liệu nhạy cảm bằng **Secret** — và hiểu vì sao base64 **không phải** là bảo mật.
- Tiêm cấu hình dưới dạng **biến môi trường** và dưới dạng **file được mount**.
- Hiểu **Volume** trong Kubernetes: `emptyDir`, `hostPath`, và mẫu volume/volumeMount.
- Cấp phát lưu trữ bền vững với **PersistentVolume**, **PersistentVolumeClaim**, và **StorageClass**.
- Chạy một app có trạng thái (một database) bằng **StatefulSet** và `volumeClaimTemplates`.

Các manifest tái sử dụng cho module này nằm ở
[`manifests/labs/03-configmap.yaml`](../../manifests/labs/03-configmap.yaml),
[`manifests/labs/03-secret.yaml`](../../manifests/labs/03-secret.yaml), và
[`manifests/labs/03-pvc.yaml`](../../manifests/labs/03-pvc.yaml).

---

## 1. Vì sao tách cấu hình khỏi code?

Một container image nên **bất biến và không phụ thuộc môi trường** — cùng một image chạy được ở dev, staging và prod. Thứ thay đổi giữa các môi trường là **cấu hình**: mức log, feature flag, hostname database, thông tin đăng nhập.

Nhét cấu hình vào image buộc bạn phải build lại mỗi khi thay đổi và làm rò rỉ secret vào các lớp image. Kubernetes cung cấp hai object để tiêm cấu hình lúc runtime:

- **ConfigMap** — dữ liệu key/value không nhạy cảm và các file cấu hình.
- **Secret** — dữ liệu nhạy cảm (mật khẩu, token, khóa TLS), được xử lý cẩn thận hơn một chút.

📌 **Ý chính:** Build image một lần. Tiêm mọi thứ đặc thù theo môi trường lúc deploy.

---

## 2. ConfigMap

Một **ConfigMap** lưu dữ liệu không bí mật dưới dạng cặp key/value. Giá trị có thể là chuỗi ngắn (biến môi trường) hoặc cả một file.

### Tạo ConfigMap

Từ literal và file theo cách imperative:

```bash
# Từ literal key=value
kubectl create configmap app-config \
  --from-literal=APP_ENV=production \
  --from-literal=LOG_LEVEL=info

# Từ một file (key = tên file, value = nội dung file)
kubectl create configmap app-files --from-file=app.properties

# Từ mọi file trong một thư mục
kubectl create configmap app-files --from-file=./config/
```

Hoặc theo cách khai báo (nên dùng — nó nằm trong git):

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

### Dùng ConfigMap như biến môi trường

```yaml
    env:
      - name: LOG_LEVEL
        valueFrom:
          configMapKeyRef:
            name: app-config
            key: LOG_LEVEL
```

Hoặc lấy **toàn bộ** key một lần bằng `envFrom` (mỗi key thành một biến môi trường):

```yaml
    envFrom:
      - configMapRef:
          name: app-config
```

### Dùng ConfigMap như file được mount

Mỗi key thành một file trong thư mục mount; value là nội dung file:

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

Cách này tạo ra `/etc/app/APP_ENV`, `/etc/app/LOG_LEVEL`, `/etc/app/app.properties`.

⚠️ **Biến môi trường chỉ được đọc một lần lúc container khởi động.** File ConfigMap được mount sẽ tự cập nhật (sau một độ trễ nhỏ) khi ConfigMap thay đổi — nhưng app của bạn phải đọc lại file mới nhận ra. Còn biến môi trường thì phải restart Pod mới nhận thay đổi.

### Tính bất biến (immutability)

Đặt `immutable: true` ngăn chỉnh sửa nhầm và cho phép kubelet ngừng theo dõi object, giảm tải cho API server trong cluster lớn. Muốn đổi một ConfigMap bất biến, bạn phải xóa và tạo lại.

```yaml
immutable: true
```

---

## 3. Secret

Một **Secret** giống ConfigMap nhưng dành cho dữ liệu nhạy cảm. Kubernetes lưu giá trị Secret dưới dạng **mã hóa base64**.

⚠️ **base64 là mã hóa dạng encoding, KHÔNG phải encryption (mã hóa bảo mật).** Bất kỳ ai chạy được `kubectl get secret -o yaml` đều giải mã được giá trị bằng `base64 -d`. Sự bảo vệ thật sự của Secret đến từ **RBAC** (ai được phép đọc) và **mã hóa khi lưu trữ (encryption at rest)** cho etcd (bạn phải tự bật — nhiều cấu hình mặc định tắt). Hãy coi manifest Secret nhạy cảm ngang với mật khẩu bên trong nó.

### Các loại Secret

| Loại | Mục đích |
|------|----------|
| `Opaque` | Dữ liệu key/value tùy ý do người dùng định nghĩa (mặc định). |
| `kubernetes.io/dockerconfigjson` | Thông tin đăng nhập registry để kéo image private (`imagePullSecrets`). |
| `kubernetes.io/tls` | Chứng chỉ TLS + khóa riêng (`tls.crt`, `tls.key`), dùng bởi Ingress. |
| `kubernetes.io/service-account-token` | Token tự quản lý cho một ServiceAccount. |

### Tạo Secret

```bash
# Opaque, từ literal
kubectl create secret generic app-secret \
  --from-literal=DB_USER=appuser \
  --from-literal=DB_PASSWORD='s3cr3t-p@ssw0rd'

# docker-registry — để kéo image private
kubectl create secret docker-registry regcred \
  --docker-server=registry.example.com \
  --docker-username=me --docker-password=$TOKEN

# tls — từ cert và key trên đĩa
kubectl create secret tls web-tls --cert=tls.crt --key=tls.key
```

Theo cách khai báo, nên dùng `stringData` (văn bản thường mà Kubernetes tự mã hóa cho bạn):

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

### Dùng Secret

Dưới dạng biến môi trường (từng key hoặc `envFrom` + `secretRef`):

```yaml
    env:
      - name: DB_PASSWORD
        valueFrom:
          secretKeyRef:
            name: app-secret
            key: DB_PASSWORD
```

Dưới dạng file được mount (mỗi key là một file; quyền mặc định `0644`, chỉnh qua `defaultMode`):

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

📌 Mount Secret dưới dạng file thường an toàn hơn biến môi trường: biến môi trường có thể rò rỉ qua `kubectl describe`, crash dump, hoặc bị tiến trình con kế thừa.

### Giữ Secret ngoài git

Đừng bao giờ commit YAML Secret thô. Các lựa chọn:

- **Sealed Secrets** (Bitnami) — mã hóa một Secret thành `SealedSecret` an toàn để commit; một controller trong cluster giải mã nó. Mã hóa bằng khóa công khai, giải mã trong cluster.
- **External Secrets Operator** — đồng bộ Secret từ một trình quản lý (AWS Secrets Manager, HashiCorp Vault, GCP Secret Manager) thành Secret gốc lúc runtime.
- **SOPS + age/KMS** — mã hóa giá trị ngay trong file; giải mã trong CI/CD.

---

## 4. Biến môi trường và `envFrom`

Bạn có thể đặt biến môi trường trực tiếp, từ một key ConfigMap/Secret, hoặc import cả object:

```yaml
    env:
      - name: GREETING              # giá trị literal
        value: "hello"
      - name: LOG_LEVEL             # từ một key ConfigMap
        valueFrom:
          configMapKeyRef: { name: app-config, key: LOG_LEVEL }
      - name: POD_IP                # từ metadata của Pod (downward API)
        valueFrom:
          fieldRef: { fieldPath: status.podIP }
    envFrom:                         # import TẤT CẢ key từ các object này
      - configMapRef: { name: app-config }
      - secretRef: { name: app-secret }
```

📌 Một mục `env` khai báo tường minh luôn thắng cùng key đến từ `envFrom`.

---

## 5. Volume

Filesystem của container là **tạm thời (ephemeral)** — bị xóa sạch khi container restart. Một **Volume** là vùng lưu trữ gắn vào Pod, tồn tại lâu hơn từng lần restart container. Bạn khai báo volume trong `spec.volumes` và mount nó vào container bằng `volumeMounts`.

### emptyDir

Một thư mục rỗng được tạo khi Pod khởi động, bị xóa khi Pod bị gỡ. Rất tốt cho không gian tạm hoặc chia sẻ file **giữa các container trong cùng một Pod**.

```yaml
  volumes:
    - name: cache
      emptyDir: {}
```

### hostPath

Mount một file hoặc thư mục từ filesystem của **node** vào Pod.

```yaml
  volumes:
    - name: node-logs
      hostPath:
        path: /var/log
        type: Directory
```

⚠️ **`hostPath` nguy hiểm.** Nó ràng buộc Pod vào một node cụ thể, hỏng khi Pod bị lên lịch lại sang node khác, và — vì có thể mount bất kỳ đường dẫn host nào (kể cả `/`, socket của container runtime, hay khóa SSH) — là một **rủi ro bảo mật** lớn và là con đường leo thang đặc quyền phổ biến. Tránh dùng, trừ các agent hệ thống cấp node (thu thập log/metric). Để lưu trữ bền vững thật sự, hãy dùng PersistentVolume.

### Mẫu volume / volumeMount

Hai trường, luôn đi cùng nhau: `volumes` (định nghĩa một lần ở cấp Pod) và `volumeMounts` (mỗi container, tham chiếu volume theo tên và cho nó một `mountPath`). Nhiều container có thể mount cùng một volume để chia sẻ dữ liệu.

---

## 6. Lưu trữ bền vững: PV, PVC, StorageClass

Với lưu trữ tồn tại qua việc xóa Pod, Kubernetes tách mối quan tâm làm hai:

- **PersistentVolume (PV)** — một phần lưu trữ thật trong cluster (một EBS volume, một NFS export, một đĩa local). Phạm vi cluster, được cấp phát bởi admin hoặc động (dynamic).
- **PersistentVolumeClaim (PVC)** — một *yêu cầu* lưu trữ từ người dùng ("Tôi cần 5Gi, ReadWriteOnce"). Phạm vi namespace. Kubernetes **bind** PVC với một PV phù hợp.

Điều này tách app (chỉ yêu cầu một claim) khỏi hạ tầng (cung cấp volume).

### StorageClass & dynamic provisioning

Một **StorageClass** định nghĩa một "kiểu" lưu trữ và một **provisioner**. Khi một PVC tham chiếu StorageClass (hoặc class mặc định của cluster), Kubernetes **tự động tạo một PV** theo yêu cầu — admin không cần cấp phát trước. Đây là con đường thông thường trên mọi cloud.

```bash
kubectl get storageclass          # class (default) được đánh dấu
```

### Ví dụ PVC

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
  # storageClassName: standard   # bỏ trống để dùng class mặc định
```

### Access mode

- **ReadWriteOnce (RWO)** — mount đọc-ghi bởi một **node duy nhất** (đa số block storage). Nhiều Pod chỉ chia sẻ được nếu ở cùng node.
- **ReadOnlyMany (ROX)** — chỉ đọc bởi nhiều node.
- **ReadWriteMany (RWX)** — đọc-ghi bởi nhiều node (cần filesystem chia sẻ như NFS/CephFS).
- **ReadWriteOncePod (RWOP)** — đọc-ghi bởi đúng một **Pod** (ổn định từ v1.29+).

### Chính sách thu hồi (reclaim policy)

Điều gì xảy ra với PV khi PVC của nó bị xóa (`persistentVolumeReclaimPolicy`):

- **Delete** — vùng lưu trữ bên dưới cũng bị xóa. Mặc định của hầu hết StorageClass động. ⚠️ Xóa PVC là mất dữ liệu.
- **Retain** — PV được giữ lại (dữ liệu còn) nhưng phải thu hồi thủ công. An toàn hơn cho dữ liệu quan trọng.
- **Recycle** — đã lỗi thời (deprecated); không dùng.

---

## 7. StatefulSet

Deployment dành cho app **không trạng thái (stateless)**: các Pod thay thế được cho nhau, tên ngẫu nhiên, không có định danh hay lưu trữ ổn định. Điều đó không hợp với database, message queue, và các hệ thống phân cụm nơi mỗi bản sao có **định danh riêng và dữ liệu riêng**.

Một **StatefulSet** cung cấp:

- **Định danh mạng ổn định** — Pod được đặt tên `<name>-0`, `<name>-1`, … (theo thứ tự, không ngẫu nhiên) và có tên DNS ổn định qua một **headless Service** (`db-0.db.default.svc.cluster.local`).
- **Deploy & scale có thứ tự, nhẹ nhàng** — Pod được tạo/cập nhật theo `0, 1, 2 …` và tắt theo thứ tự ngược. `db-1` không khởi động cho tới khi `db-0` Ready.
- **Lưu trữ riêng ổn định cho từng Pod** — qua `volumeClaimTemplates`, mỗi Pod có PVC **riêng** (`data-db-0`, `data-db-1`) được **gắn lại** đúng ordinal khi lên lịch lại. Xóa StatefulSet **không** xóa các PVC này.

### Đoạn StatefulSet (một database)

```yaml
apiVersion: v1
kind: Service                      # headless Service = DNS ổn định cho từng Pod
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
  serviceName: db                  # phải khớp headless Service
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
  volumeClaimTemplates:            # một PVC cho mỗi Pod, tự tạo
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 5Gi
```

📌 Một database production còn cần cấu hình replication/backup **bên trong** chính app — StatefulSet cho định danh và lưu trữ ổn định, chứ không tự động HA.

---

## 8. 🧪 Lab 1 — ConfigMap + Secret dưới dạng biến môi trường và file

Tạo cả hai object, rồi một Pod dùng chúng theo cả hai cách.

```bash
# 1. Tạo ConfigMap và Secret từ manifest đã lưu
kubectl apply -f manifests/labs/03-configmap.yaml
kubectl apply -f manifests/labs/03-secret.yaml

# 2. Xem chúng
kubectl get configmap app-config -o yaml
kubectl get secret app-secret -o jsonpath='{.data.DB_PASSWORD}' | base64 -d ; echo
#   ^ lưu ý: bạn vừa giải mã một "Secret" bằng một lệnh — base64 không phải bảo mật!
```

Giờ một Pod dùng cả hai:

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
        - configMapRef: { name: app-config }   # tất cả key ConfigMap thành env
      env:
        - name: DB_PASSWORD                     # một key Secret thành env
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

# Biến môi trường từ ConfigMap + Secret
kubectl exec demo -- sh -c 'echo "APP_ENV=$APP_ENV  LOG_LEVEL=$LOG_LEVEL  DB_PASSWORD=$DB_PASSWORD"'

# File được mount
kubectl exec demo -- ls /etc/app /etc/secret
kubectl exec demo -- cat /etc/app/app.properties
kubectl exec demo -- cat /etc/secret/DB_USER ; echo

# Dọn dẹp
kubectl delete pod demo
```

**Bạn vừa thấy gì:** cùng một ConfigMap và Secret hiện ra vừa dưới dạng biến môi trường vừa dưới dạng file trên đĩa — hai cách app tiêu thụ cấu hình.

---

## 9. 🧪 Lab 2 — PVC giữ dữ liệu qua việc xóa Pod

Chứng minh dữ liệu trên PVC tồn tại qua việc Pod bị xóa rồi tạo lại.

```bash
# 1. Tạo PVC
kubectl apply -f manifests/labs/03-pvc.yaml
kubectl get pvc data-pvc
#   STATUS có thể là Pending cho tới khi một Pod mount nó (binding WaitForFirstConsumer).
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
# 2. Mount nó và ghi một file
kubectl apply -f writer-pod.yaml
kubectl wait --for=condition=Ready pod/writer --timeout=60s
kubectl exec writer -- sh -c 'echo "persisted at $(date)" > /data/hello.txt'
kubectl exec writer -- cat /data/hello.txt

# 3. Xóa Pod (PVC/PV vẫn còn!)
kubectl delete pod writer

# 4. Tạo lại CHÍNH Pod đó (mount lại cùng PVC)
kubectl apply -f writer-pod.yaml
kubectl wait --for=condition=Ready pod/writer --timeout=60s

# 5. Dữ liệu vẫn còn đó
kubectl exec writer -- cat /data/hello.txt      # <-- thông điệp ban đầu vẫn còn

# Dọn dẹp (giữ hoặc xóa PVC — xóa PVC có thể xóa dữ liệu tùy reclaim policy)
kubectl delete pod writer
kubectl delete pvc data-pvc
```

**Bạn vừa thấy gì:** filesystem của container là tạm thời, nhưng `/data` được PVC hậu thuẫn vẫn tồn tại qua việc xóa Pod. Vòng đời của Volume độc lập với Pod.

---

## Tóm tắt

- **ConfigMap** chứa cấu hình không bí mật; **Secret** chứa dữ liệu nhạy cảm — cả hai đều dùng được dưới dạng **biến môi trường** (`env`/`envFrom`) hoặc **file được mount**.
- **base64 là encoding, không phải encryption** — bảo vệ Secret bằng RBAC, mã hóa etcd khi lưu trữ, và giữ chúng ngoài git (Sealed Secrets / External Secrets).
- **Volume** gắn lưu trữ vào Pod: `emptyDir` (tạm), `hostPath` (nguy hiểm, local theo node), qua mẫu `volumes` + `volumeMounts`.
- **PVC** yêu cầu lưu trữ, **PV** cung cấp, **StorageClass** cấp phát PV **động**. Chú ý **access mode** và **reclaim policy** (Delete vs Retain).
- **StatefulSet** cho app có trạng thái định danh ổn định, rollout có thứ tự, và PVC riêng cho từng Pod qua `volumeClaimTemplates`.

## Tự kiểm tra

1. Vì sao `base64` trên một Secret không phải biện pháp bảo mật, và điều gì thực sự bảo vệ Secret?
2. Khác nhau giữa dùng ConfigMap qua `envFrom` so với mount nó như một volume — và cách nào nhận cập nhật trực tiếp (live)?
3. Một PVC bind vào cái gì, và ai tạo ra object đó khi dùng dynamic provisioning?
4. Nếu một StorageClass dùng reclaim policy `Delete`, dữ liệu của bạn ra sao khi bạn xóa PVC?
5. Nêu hai thứ StatefulSet cho một database mà Deployment không cho.

➡️ Tiếp theo: [04 — Mạng](../04-networking/README.md)
