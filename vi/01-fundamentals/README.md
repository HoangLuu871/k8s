# Module 01 — Nền tảng

Module này xây dựng tư duy nền tảng về Kubernetes từ con số không. Sau khi hoàn thành,
bạn sẽ đọc và viết được manifest Kubernetes, hiểu Pod thực sự là gì, và điều khiển cluster
một cách tự tin bằng `kubectl`.

## Mục tiêu

- Giải thích mô hình đối tượng của Kubernetes: `apiVersion`, `kind`, `metadata`, `spec`, `status`.
- Hiểu rằng **mọi thứ trong Kubernetes đều là một API object** được lưu trong etcd và được các controller đối soát (reconcile).
- Mô tả Pod một cách sâu sắc: Pod một container và nhiều container, vòng đời và các phase của Pod.
- Thành thạo các lệnh `kubectl` cốt lõi cùng các cờ (flag) để xem và kiểm tra tài nguyên.
- Tự tay viết manifest YAML và hiểu sự khác biệt giữa cách làm khai báo (declarative) và mệnh lệnh (imperative).
- Sử dụng label, selector và annotation đúng cách.
- Hiểu namespace và cách nó giới hạn phạm vi (scope) của tài nguyên.

---

## 1. Mô hình đối tượng của Kubernetes

Về bản chất, Kubernetes là một **API server khai báo, dựa trên một cơ sở dữ liệu (etcd)**.
Bạn mô tả *trạng thái mong muốn* của hệ thống dưới dạng các object, và một tập hợp các
**controller** liên tục làm việc để đưa *trạng thái thực tế* khớp với nó. Vòng lặp này gọi
là **đối soát (reconciliation)**.

📌 **Điểm mấu chốt:** Bạn gần như không bao giờ ra lệnh cho Kubernetes *làm* từng bước một.
Bạn khai báo *cái bạn muốn tồn tại*, và control plane tự tìm ra *cách thực hiện*.

### Mọi object đều có chung bốn trường cấp cao nhất

Bất kể bạn đang mô tả loại tài nguyên nào — Pod, Deployment, Service hay ConfigMap —
manifest luôn có cùng một bộ khung:

```yaml
apiVersion: v1          # API group + version định nghĩa object này
kind: Pod               # loại object
metadata:               # định danh: name, namespace, labels, annotations
  name: my-pod
spec:                   # trạng thái mong muốn — cái BẠN muốn
  containers: [...]
status:                 # trạng thái thực tế — cái Kubernetes BÁO CÁO (chỉ đọc)
  phase: Running
```

- **`apiVersion`** — Object nằm trong các *API group*. Group lõi (core) không có tên và
  dùng version trần như `v1` (Pod, Service, ConfigMap, Namespace). Các group khác có tên,
  ví dụ `apps/v1` (Deployment, StatefulSet), `batch/v1` (Job),
  `networking.k8s.io/v1` (Ingress). Version (`v1`, `v1beta1`, `v1alpha1`) thể hiện mức độ
  ổn định.
- **`kind`** — Loại object. `apiVersion` + `kind` kết hợp lại cho API server biết chính xác
  cần kiểm tra (validate) theo schema nào.
- **`metadata`** — Định danh và tổ chức: `name` (duy nhất trong một namespace),
  `namespace`, `labels`, `annotations`, cùng các trường do hệ thống quản lý như `uid`,
  `creationTimestamp` và `resourceVersion`.
- **`spec`** — *Trạng thái mong muốn* do **bạn** viết. Đây là phần cốt lõi của manifest.
- **`status`** — *Trạng thái quan sát được* do **Kubernetes** ghi. Bạn không bao giờ tự đặt
  nó; các controller cập nhật khi hệ thống thay đổi.

⚠️ **Lưu ý:** Lỗi rất phổ biến của người mới là đưa `status` vào manifest khi apply, hoặc
sửa tay nó. Đừng làm vậy — nó thuộc quyền quản lý của control plane và giá trị của bạn sẽ
bị ghi đè (hoặc bị từ chối).

📌 **Điểm mấu chốt:** `spec` = cái tôi muốn. `status` = cái đang là. Khoảng cách giữa hai
cái đó chính là thứ mà controller liên tục lấp đầy.

---

## 2. Pod chuyên sâu

**Pod** là đơn vị triển khai nhỏ nhất trong Kubernetes. Nó **không phải** là một container
— nó là *lớp bọc quanh một hoặc nhiều container* cùng chia sẻ:

- một **network namespace** (một địa chỉ IP, một `localhost`, chung không gian cổng),
- các **volume lưu trữ**,
- và một vòng đời (chúng được lập lịch cùng nhau lên một node, sống chết cùng nhau).

### Pod một container

Trường hợp phổ biến nhất. Pod về cơ bản là một lớp quản lý mỏng bao quanh một container.
Kubernetes quản lý Pod, chứ không quản lý trực tiếp container.

### Pod nhiều container

Đôi khi vài container gắn bó chặt chẽ đến mức phải chạy trên cùng node, chia sẻ cùng
network và thường cùng volume. Đây là mẫu **sidecar**. Ví dụ:

- Một agent thu thập/đẩy log đọc từ volume dùng chung mà app ghi vào.
- Một proxy (ví dụ sidecar của service mesh) chặn lưu lượng của app qua `localhost`.
- Một init container chạy đến khi hoàn tất *trước khi* các container app khởi động (khai báo
  trong `spec.initContainers`).

Vì cùng chia sẻ `localhost`, các container trong cùng một Pod trao đổi với nhau qua
`127.0.0.1:<port>` — không cần Service.

⚠️ **Lưu ý:** Đừng nhồi các service không liên quan vào chung một Pod chỉ để "cho gần nhau".
Nếu chúng có thể scale hoặc fail độc lập, chúng thuộc về những Pod **riêng biệt**. Pod
nhiều container là dành cho các trợ thủ (helper) vô nghĩa nếu thiếu container chính.

### Vòng đời và các phase của Pod

Mỗi Pod báo cáo một `status.phase` ở mức tổng quát:

| Phase        | Ý nghĩa |
|--------------|---------|
| `Pending`    | Đã được cluster chấp nhận, nhưng chưa phải tất cả container đều chạy — ví dụ đang được lập lịch hoặc đang kéo (pull) image. |
| `Running`    | Đã gắn vào một node; mọi container đã được tạo; ít nhất một container đang chạy hoặc đang khởi động/khởi động lại. |
| `Succeeded`  | Tất cả container kết thúc thành công và sẽ không khởi động lại. |
| `Failed`     | Tất cả container đã kết thúc, và ít nhất một cái thất bại (exit khác 0) hoặc bị kill. |
| `Unknown`    | Không lấy được trạng thái của Pod (thường do sự cố liên lạc với node). |

Ngoài phase, mỗi container còn có **state** riêng (`Waiting`, `Running`, `Terminated`) và
Pod có các **condition** (`PodScheduled`, `Initialized`, `ContainersReady`, `Ready`). Lệnh
`kubectl describe pod` hiển thị tất cả những thông tin này.

### Vì sao bạn hiếm khi tạo Pod trần

Một Pod trần **không tự phục hồi**. Nếu node đang chạy nó chết, Pod cũng biến mất — không có
gì tạo lại. Pod trần cũng không thể roll out, roll back hay scale.

Trong thực tế, bạn tạo Pod **gián tiếp** thông qua các controller:

- **Deployment** → quản lý một **ReplicaSet** → quản lý Pod (app phi trạng thái, mặc định).
- **StatefulSet** → Pod có định danh và lưu trữ ổn định.
- **DaemonSet** → một Pod trên mỗi node.
- **Job / CronJob** → Pod chạy-đến-hoàn-tất / theo lịch.

📌 **Điểm mấu chốt:** Pod trần rất tốt để **học và gỡ lỗi**. Với workload thật, hãy để một
controller sở hữu Pod để chúng tự phục hồi.

---

## 3. Thành thạo kubectl

`kubectl` là CLI chính để giao tiếp với API server. Hãy nắm chắc những lệnh sau.

### Kiểm tra tài nguyên

```bash
kubectl get pods                     # liệt kê Pod trong namespace hiện tại
kubectl get pods -o wide             # thêm cột node, IP và nhiều cột khác
kubectl get pod my-pod -o yaml       # manifest đầy đủ kèm status
kubectl get pods -o json             # xuất JSON (rất hợp với jq)
kubectl get all                      # các tài nguyên phổ biến trong một cái nhìn

kubectl describe pod my-pod          # chi tiết dễ đọc + các event
kubectl logs my-pod                  # stdout/stderr của container
kubectl logs my-pod -c sidecar       # một container cụ thể trong Pod nhiều container
kubectl logs my-pod --previous       # log của container trước đó (đã crash)
kubectl logs -f my-pod               # theo dõi (stream) log
```

### Tương tác với container đang chạy

```bash
kubectl exec my-pod -- ls /usr/share/nginx/html   # chạy một lệnh
kubectl exec -it my-pod -- /bin/sh                # shell tương tác
kubectl port-forward pod/my-pod 8080:80           # tạo tunnel local:8080 -> Pod:80
```

### Tạo, thay đổi và xóa

```bash
kubectl apply -f pod.yaml            # khai báo: tạo hoặc cập nhật cho khớp với file
kubectl delete -f pod.yaml           # xóa các object mà file mô tả
kubectl delete pod my-pod            # xóa theo tên
kubectl edit pod my-pod              # mở object đang chạy trong $EDITOR và áp dụng thay đổi
```

### Cờ khám phá và kiểm tra

```bash
kubectl explain pod                  # Pod có những trường nào
kubectl explain pod.spec.containers  # đào sâu vào trường lồng nhau
kubectl explain pod --recursive      # toàn bộ cây trường

# Sinh manifest mà không đụng vào cluster:
kubectl run web --image=nginx:1.27 --dry-run=client -o yaml
kubectl apply -f pod.yaml --dry-run=server   # kiểm tra với API server
```

📌 **Điểm mấu chốt:** `--dry-run=client -o yaml` là cách nhanh nhất để **dựng khung
manifest**: để một lệnh imperative sinh ra YAML, rồi lưu lại và tinh chỉnh.

### Context và namespace

`kubectl` đọc thông tin kết nối từ file **kubeconfig** (mặc định `~/.kube/config`). Một
**context** gói lại một *cluster*, một *user* và một *namespace mặc định*.

```bash
kubectl config get-contexts          # liệt kê context (* đánh dấu cái hiện tại)
kubectl config current-context       # hiển thị context đang dùng
kubectl config use-context prod      # chuyển context

kubectl get pods -n kube-system      # nhắm vào một namespace cho một lệnh
kubectl config set-context --current --namespace=dev   # đổi namespace mặc định
```

⚠️ **Lưu ý:** Quên mất mình đang ở context/namespace nào là nguyên nhân kinh điển của tình
huống "chạy được trên máy tôi nhưng không chạy trên cluster" — hoặc tệ hơn, vô tình chạy
lệnh lên **production**. Luôn xác nhận bằng `kubectl config current-context` trước các lệnh
có tính phá hủy.

---

## 4. Viết manifest YAML: khai báo và mệnh lệnh

Có hai cách điều khiển Kubernetes.

**Imperative (mệnh lệnh)** — bạn ra lệnh để *làm* việc gì đó:

```bash
kubectl run web --image=nginx:1.27
kubectl delete pod web
```

Nhanh khi thử nghiệm, nhưng không lưu lại được ý định — trạng thái chỉ tồn tại trong
cluster.

**Declarative (khai báo)** — bạn giữ manifest trong file và apply chúng:

```bash
kubectl apply -f pod.yaml
```

`apply` tính toán khác biệt giữa file của bạn và object đang chạy rồi thực hiện thay đổi tối
thiểu. Chạy lại nhiều lần vẫn an toàn (**idempotent**). Đây là lựa chọn mặc định chuyên
nghiệp: manifest nằm trong Git, được review, và là nguồn chân lý duy nhất.

📌 **Điểm mấu chốt:** Dùng lệnh imperative để *khám phá* và *dựng khung*; dùng `apply -f`
khai báo cho *bất cứ thứ gì bạn muốn giữ lại*.

### Label và selector

**Label** là các cặp key/value trong `metadata.labels` dùng để *tổ chức và chọn lọc*
object. Chúng là chất keo kết nối các tài nguyên Kubernetes — một Service tìm Pod của nó
bằng cách khớp label, một Deployment sở hữu các Pod có label khớp selector của nó.

```yaml
metadata:
  labels:
    app: nginx
    tier: web
    env: lab
```

Dùng chúng để chọn lọc trên dòng lệnh:

```bash
kubectl get pods -l app=nginx                 # theo đẳng thức
kubectl get pods -l 'env in (lab,dev)'        # theo tập hợp (set-based)
kubectl get pods -l tier=web,env=lab          # AND của nhiều điều kiện
kubectl get pods --show-labels                # hiển thị label của từng Pod
kubectl label pod nginx-lab release=canary    # thêm/sửa label trực tiếp
```

### Annotation

**Annotation** (`metadata.annotations`) cũng là key/value, nhưng dành cho *metadata không
dùng để định danh*: thông tin build, gợi ý cho công cụ, lý do thay đổi, email liên hệ, cấu
hình cho controller/ingress. Khác với label, bạn **không thể chọn lọc theo annotation**, và
annotation có thể chứa giá trị lớn hoặc có cấu trúc.

📌 **Điểm mấu chốt:** Label dùng để *chọn lọc* (nhỏ gọn, truy vấn được). Annotation dùng để
*ghi thông tin* (tùy ý, không truy vấn được).

---

## 5. Namespace

**Namespace** là một cluster ảo bên trong cluster vật lý của bạn. Nó tạo ra một phạm vi cho
tên (tên Pod phải duy nhất *trong* một namespace, chứ không phải trên toàn cluster) và một
ranh giới để áp dụng quota, RBAC và network policy.

Kubernetes có sẵn các namespace sau:

- **`default`** — nơi object của bạn rơi vào nếu không chỉ định namespace.
- **`kube-system`** — các thành phần control plane và hệ thống (CoreDNS, kube-proxy, v.v.).
- **`kube-public`** — ai cũng đọc được, hiếm khi dùng trực tiếp.
- **`kube-node-lease`** — các object heartbeat/lease của node.

```bash
kubectl get namespaces                        # liệt kê
kubectl create namespace dev                  # tạo một namespace
kubectl get pods -n dev                        # giới hạn phạm vi một lệnh
kubectl get pods -A                            # trên TẤT CẢ namespace
kubectl delete namespace dev                   # xóa MỌI THỨ bên trong nó
```

⚠️ **Lưu ý:** Không phải tài nguyên nào cũng thuộc namespace. **Có namespace**: Pod,
Service, Deployment, ConfigMap… **Phạm vi cluster**: Node, Namespace, PersistentVolume,
ClusterRole. Kiểm tra bằng `kubectl api-resources --namespaced=false`.

⚠️ **Lưu ý:** `kubectl delete namespace dev` xóa *mọi object bên trong nó*. Hãy cẩn thận.

---

## Ví dụ đầy đủ: một manifest Pod

Đây là manifest lab tái sử dụng, được lưu tại
[`manifests/labs/01-pod.yaml`](../../manifests/labs/01-pod.yaml):

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: nginx-lab
  namespace: default
  labels:
    app: nginx
    tier: web
    env: lab
  annotations:
    course.k8s.io/module: "01-fundamentals"
    course.k8s.io/description: "Simple nginx pod for the fundamentals labs"
spec:
  containers:
    - name: nginx
      image: nginx:1.27
      ports:
        - containerPort: 80
          name: http
      resources:
        requests:
          cpu: "50m"
          memory: "64Mi"
        limits:
          cpu: "250m"
          memory: "128Mi"
```

---

## 🧪 Lab 1 — Viết và apply một manifest Pod

**Mục tiêu:** tự tay viết một Pod, apply, và kiểm tra nó từ đầu đến cuối.

1. Apply manifest đã cho:

   ```bash
   kubectl apply -f manifests/labs/01-pod.yaml
   ```

2. Quan sát Pod khởi động và để ý các chuyển đổi phase (`Pending` → `Running`):

   ```bash
   kubectl get pod nginx-lab -w
   ```

3. Kiểm tra theo nhiều cách:

   ```bash
   kubectl get pod nginx-lab -o wide          # node nào? IP gì?
   kubectl describe pod nginx-lab             # event, state của container, condition
   kubectl get pod nginx-lab -o yaml | less   # để ý khối status Kubernetes đã thêm vào
   ```

4. Đi vào trong container và xem log của nó:

   ```bash
   kubectl logs nginx-lab
   kubectl exec -it nginx-lab -- /bin/sh
   # bên trong: curl -s localhost:80 | head; exit
   ```

5. Chứng minh `apply` là khai báo và idempotent — sửa manifest (ví dụ thêm label
   `release: v1`), rồi apply lại và quan sát chỉ trường đó thay đổi:

   ```bash
   kubectl apply -f manifests/labs/01-pod.yaml
   kubectl get pod nginx-lab --show-labels
   ```

6. Dọn dẹp:

   ```bash
   kubectl delete -f manifests/labs/01-pod.yaml
   ```

✅ **Tiêu chí thành công:** Pod đạt `Running`, bạn thấy khối `status`, bạn vào được shell và
xem được log, và apply lại là một thao tác không đổi gì ngoài label bạn vừa thêm.

---

## 🧪 Lab 2 — Label, selector và namespace

**Mục tiêu:** dùng label để truy vấn, và dùng namespace để giới hạn phạm vi.

1. Tạo một namespace và sinh Pod thứ hai vào đó theo cách *imperative*, dùng `--dry-run` để
   dựng khung YAML:

   ```bash
   kubectl create namespace dev
   kubectl run web2 --image=nginx:1.27 -n dev \
     --labels="app=nginx,tier=web,env=dev" \
     --dry-run=client -o yaml > /tmp/web2.yaml
   kubectl apply -f /tmp/web2.yaml
   ```

2. Apply Pod lab (từ Lab 1) để có một Pod trong `default` và một trong `dev`, rồi liệt kê
   trên nhiều namespace:

   ```bash
   kubectl apply -f manifests/labs/01-pod.yaml
   kubectl get pods -A -l app=nginx           # cả hai, ở mọi nơi
   ```

3. Luyện tập selector:

   ```bash
   kubectl get pods -A -l env=lab             # chỉ Pod trong namespace default
   kubectl get pods -A -l 'env in (dev,lab)'  # cả hai
   kubectl get pods -n dev --show-labels
   ```

4. Thêm label vào một object đang chạy rồi chọn lọc lại:

   ```bash
   kubectl label pod nginx-lab release=canary
   kubectl get pods -l release=canary
   ```

5. Chứng minh tên chỉ cần duy nhất *trong* một namespace — cùng một tên có thể tồn tại ở hai
   namespace:

   ```bash
   kubectl run nginx-lab --image=nginx:1.27 -n dev
   kubectl get pods -A | grep nginx-lab       # hai Pod, cùng tên, khác namespace
   ```

6. Dọn dẹp cả namespace chỉ bằng một lệnh:

   ```bash
   kubectl delete namespace dev               # xóa mọi thứ bên trong dev
   kubectl delete -f manifests/labs/01-pod.yaml
   ```

✅ **Tiêu chí thành công:** bạn chọn được Pod theo label trên nhiều namespace, thêm label
trực tiếp, và thấy hai Pod dùng chung một tên ở hai namespace.

---

## Tóm tắt

- 📌 Mọi thứ trong Kubernetes đều là một **API object** với cùng bộ khung:
  `apiVersion`, `kind`, `metadata`, `spec` (cái bạn muốn), `status` (cái đang là).
- 📌 Một **Pod** bọc một hoặc nhiều container được lập lịch cùng nhau, chia sẻ network và
  lưu trữ. Pod nhiều container dành cho các trợ thủ gắn bó chặt (sidecar/init container).
- 📌 Pod báo cáo một **phase** (`Pending`/`Running`/`Succeeded`/`Failed`/`Unknown`); Pod
  trần không tự phục hồi, nên workload thật chạy dưới các controller (Deployment, v.v.).
- 📌 Các lệnh `kubectl` — `get`, `describe`, `logs`, `exec`, `apply`, `delete`, `edit` —
  cùng `-o yaml/wide/json`, `explain` và `--dry-run=client` là bộ công cụ hằng ngày.
- 📌 Ưu tiên `apply -f` **khai báo** cho bất cứ thứ gì bạn giữ lại; dùng lệnh imperative để
  khám phá và dựng khung.
- 📌 **Label** để chọn lọc; **annotation** để ghi thông tin.
- 📌 **Namespace** giới hạn phạm vi tên và là đơn vị cho quota/RBAC; một số tài nguyên thuộc
  phạm vi cluster.

## Tự kiểm tra

1. Sự khác biệt giữa `spec` và `status` là gì, và ai ghi từng cái?
2. Nêu hai lý do bạn đặt hai container vào cùng một Pod — và một lý do bạn *không* nên làm vậy.
3. Một Pod kẹt ở `Pending`. Bạn sẽ chạy hai lệnh nào đầu tiên để tìm nguyên nhân?
4. `kubectl apply -f` làm được điều gì mà `kubectl create -f` không làm được?
5. Khi nào dùng label, khi nào dùng annotation?
6. `kubectl get pods` không trả về gì nhưng bạn biết có Pod đang tồn tại. Nêu hai lý do khả dĩ.
7. Điều gì xảy ra với các Pod trong một namespace khi bạn chạy `kubectl delete namespace`?

➡️ Tiếp theo: [02 — Đối tượng cốt lõi](../02-core-objects/README.md)
