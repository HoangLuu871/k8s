# Module 02 — Đối tượng cốt lõi

Ở Module 01 bạn đã biết **Pod** là đơn vị triển khai nhỏ nhất trong Kubernetes — nhưng một Pod đơn lẻ rất mong manh. Nếu node đang chạy nó bị hỏng, hoặc bạn xóa nó, thì nó biến mất vĩnh viễn. Không có gì tạo lại nó, không có gì scale nó, và không có gì cấp cho nó một địa chỉ mạng ổn định.

Module này giới thiệu ba đối tượng biến những Pod mong manh thành một ứng dụng bền vững, co giãn được và có thể truy cập được: **ReplicaSet**, **Deployment** và **Service**.

## Mục tiêu

Sau module này, bạn sẽ có thể:

- Giải thích ReplicaSet làm gì và tại sao bạn hiếm khi tạo nó trực tiếp.
- Tạo, scale, cập nhật và rollback một Deployment.
- Hiểu cơ chế rolling update (`maxSurge` / `maxUnavailable`) và chọn strategy phù hợp.
- Giải thích vấn đề mà Service giải quyết và cách selector gắn Service với các Pod.
- Expose một Deployment qua Service ClusterIP và phân giải nó bằng DNS từ một Pod khác.

---

## 1. ReplicaSet

Một **ReplicaSet** có đúng một nhiệm vụ: luôn duy trì đúng một số lượng Pod giống hệt nhau đang chạy. Nó liên tục theo dõi cluster và điều chỉnh (reconcile) trạng thái thực tế cho khớp với trạng thái mong muốn của bạn.

Nếu bạn yêu cầu 3 replica và một Pod bị crash, ReplicaSet nhận ra số lượng giảm xuống 2 và tạo một Pod thay thế. Nếu bằng cách nào đó bạn có 4 Pod, nó xóa bớt một. Vòng lặp liên tục này là trái tim của Kubernetes: **khai báo trạng thái mong muốn, và một controller sẽ biến nó thành hiện thực.**

Một ReplicaSet nhận diện các Pod "của nó" thông qua **label selector**:

```yaml
apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: web-rs
spec:
  replicas: 3
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web        # phải khớp với selector ở trên
    spec:
      containers:
        - name: nginx
          image: nginx:1.27
```

Bất kỳ Pod nào mang label `app=web` đều được tính là thuộc về ReplicaSet này — kể cả một Pod bạn tự tạo bằng tay.

📌 **Điểm mấu chốt:** ReplicaSet chỉ đảm bảo *"tồn tại N bản sao của Pod này"* — không hơn. Nó không biết cách thực hiện nâng cấp phiên bản.

### Tại sao bạn không quản lý ReplicaSet trực tiếp

ReplicaSet không có khái niệm *thay đổi theo thời gian*. Nếu bạn sửa image của một ReplicaSet, các Pod đang tồn tại **không** bị thay thế — image mới chỉ áp dụng cho các Pod được tạo sau đó. Không có rolling update, không có lịch sử, không có rollback.

Chính khả năng còn thiếu đó là thứ mà **Deployment** cung cấp. Deployment quản lý các ReplicaSet *thay cho* bạn. Trong thực tế bạn gần như không bao giờ viết ReplicaSet bằng tay — bạn viết một Deployment, và nó tự tạo và quản lý các ReplicaSet ở phía sau.

⚠️ **Lưu ý:** Một khi selector đã được đặt trên ReplicaSet (hoặc Deployment), nó là **immutable** (bất biến). Bạn không thể đổi `spec.selector` trên một đối tượng đã tồn tại — phải xóa đi và tạo lại.

---

## 2. Deployment chi tiết

**Deployment** là đối tượng bạn sẽ dùng cho hầu hết mọi workload stateless. Nó nằm trên ReplicaSet và bổ sung cập nhật khai báo (declarative), điều khiển rollout, lịch sử có phiên bản, và rollback.

Đây là manifest đầy đủ ta dùng xuyên suốt module này (cũng được lưu tại [`manifests/labs/02-deployment.yaml`](../../manifests/labs/02-deployment.yaml)):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app: web
spec:
  replicas: 3
  revisionHistoryLimit: 5
  selector:
    matchLabels:
      app: web
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: nginx
          image: nginx:1.27
          ports:
            - containerPort: 80
          resources:
            requests:
              cpu: "50m"
              memory: "64Mi"
            limits:
              cpu: "200m"
              memory: "128Mi"
```

### Tạo và kiểm tra

```bash
kubectl apply -f manifests/labs/02-deployment.yaml

kubectl get deployments          # READY 3/3 khi ổn định
kubectl get replicasets          # Deployment đã tạo một RS
kubectl get pods -l app=web      # ba Pod, tên dạng web-<rs-hash>-<id>
```

Chú ý chuỗi sở hữu: **Deployment → ReplicaSet → Pod**. Deployment tạo ReplicaSet; ReplicaSet tạo các Pod.

### Scale

Bạn có thể scale theo kiểu mệnh lệnh (imperative) hoặc khai báo (declarative):

```bash
kubectl scale deployment web --replicas=5      # imperative
# hoặc sửa replicas: 5 trong YAML rồi apply lại
```

ReplicaSet lập tức điều chỉnh về số lượng mới. Scale **không** tạo revision mới — nó không phải rollout, chỉ là thay đổi số lượng Pod.

### Quá trình rollout

Khi bạn thay đổi Pod template (ví dụ đổi image), Deployment thực hiện một **rollout**:

1. Nó tạo một ReplicaSet **mới** với template đã cập nhật.
2. Nó dần dần scale ReplicaSet mới **lên** và ReplicaSet cũ **xuống**.
3. Trong suốt quá trình, nó tôn trọng `maxSurge` và `maxUnavailable` để ứng dụng luôn sẵn sàng.
4. Khi ReplicaSet mới đạt đủ số lượng mong muốn và ReplicaSet cũ về 0, rollout hoàn tất.

ReplicaSet cũ được giữ lại (scale về 0) để bạn có thể rollback về nó.

### Rolling update: `maxSurge` và `maxUnavailable`

Hai trường này (nằm dưới `strategy.rollingUpdate`) điều khiển tốc độ và độ an toàn của một rolling update. Cả hai đều nhận một số tuyệt đối hoặc một phần trăm.

- **`maxSurge`** — có bao nhiêu Pod được phép tồn tại *vượt trên* số lượng mong muốn trong lúc cập nhật. Cao hơn = rollout nhanh hơn, dùng nhiều tài nguyên tạm thời hơn.
- **`maxUnavailable`** — có bao nhiêu Pod được phép *thiếu hụt* (không sẵn sàng) so với số lượng mong muốn trong lúc cập nhật. `0` nghĩa là không bao giờ giảm năng lực phục vụ.

Trong manifest của ta, `maxSurge: 1` và `maxUnavailable: 0` nghĩa là: tạo thêm một Pod mới, chờ nó Ready, rồi mới gỡ một Pod cũ — năng lực không bao giờ xuống dưới 3. Đây là cấu hình an toàn phổ biến nhất.

📌 **Điểm mấu chốt:** `maxUnavailable: 0` giữ nguyên năng lực trong lúc cập nhật nhưng cần chỗ cho ít nhất một Pod surge. Nếu cả hai đều là `0`, rollout sẽ không bao giờ tiến triển được.

### Deployment strategy: `RollingUpdate` và `Recreate`

`spec.strategy.type` có hai lựa chọn:

| Strategy | Hành vi | Dùng khi |
| --- | --- | --- |
| `RollingUpdate` (mặc định) | Thay thế dần Pod cũ bằng Pod mới; cả hai phiên bản chạy song song trong chốc lát. | Ứng dụng stateless chịu được hai phiên bản chạy cùng lúc. Không downtime. |
| `Recreate` | Xóa **toàn bộ** Pod cũ trước, rồi mới tạo Pod mới. | Ứng dụng không thể chạy hai phiên bản đồng thời (ví dụ migration DB độc quyền, khóa single-writer). Gây downtime. |

### Rollback: `history`, `undo`, `status`

Deployment lưu lại lịch sử revision, giúp việc khôi phục sau một bản phát hành lỗi trở nên dễ dàng:

```bash
kubectl rollout status deployment/web        # theo dõi rollout tới khi xong
kubectl rollout history deployment/web       # liệt kê các revision
kubectl rollout history deployment/web --revision=2   # chi tiết một revision

kubectl rollout undo deployment/web          # rollback về revision trước đó
kubectl rollout undo deployment/web --to-revision=2   # rollback về một revision cụ thể
```

`kubectl rollout undo` đơn giản là scale ReplicaSet trước đó lên lại và scale ReplicaSet hiện tại xuống — cùng cơ chế với rollout tiến, nhưng theo chiều ngược lại.

⚠️ **Lưu ý:** Mặc định lý do thay đổi (change-cause) không được ghi lại. Cách `kubectl apply -f file --record` đã bị deprecated; thay vào đó hãy annotate có ý nghĩa, ví dụ `kubectl annotate deployment/web kubernetes.io/change-cause="image v1.28"` để `rollout history` hiển thị ngữ cảnh hữu ích.

### `revisionHistoryLimit`

Mỗi lần rollout để lại một ReplicaSet cũ (đã scale về 0). `revisionHistoryLimit` (mặc định **10**) giới hạn số ReplicaSet cũ được giữ lại để rollback. Những cái cũ hơn sẽ bị garbage-collect. Đặt là `5` (như ta làm) giữ một cửa sổ rollback hợp lý mà không làm rối cluster. Đặt là `0` sẽ tắt hoàn toàn khả năng rollback.

---

## 3. Service

### Vấn đề mà Service giải quyết

Pod là **ephemeral** (phù du). Mỗi lần Pod bị lên lịch lại, cập nhật, hoặc scale, nó nhận một **địa chỉ IP mới**. Trong lúc rolling update ở trên, cả ba IP của Pod đều đổi. Vậy làm sao một thành phần khác có thể truy cập "ứng dụng web" một cách đáng tin cậy khi tập hợp Pod — và IP của chúng — liên tục thay đổi?

Một **Service** giải quyết điều này bằng cách cung cấp một **IP ảo ổn định** và một **tên DNS ổn định** không đổi bất kể các Pod phía sau đến và đi thế nào. Client giao tiếp với Service; Service phân tải qua bất kỳ Pod khỏe mạnh nào hiện đang khớp với selector của nó.

### Cách selector gắn Service với Pod

Service chọn Pod theo cùng cách với ReplicaSet — bằng label selector:

```yaml
spec:
  selector:
    app: web
```

Kubernetes liên tục theo dõi các Pod khớp `app=web` và đang ở trạng thái **Ready**, rồi đăng ký IP:port của chúng làm backend của Service. Thêm một Pod mang label đó thì nó tự động vào pool; gỡ một Pod thì nó rời khỏi pool. Không cần đấu nối thủ công.

### ClusterIP chi tiết

`ClusterIP` là loại Service mặc định. Nó cấp một IP ảo ổn định từ dải service CIDR của cluster, chỉ truy cập được **từ bên trong cluster**. IP đó không thuộc về bất kỳ Pod hay node nào — nó là một địa chỉ ảo mà kube-proxy (hoặc phần triển khai service của CNI) lập trình vào mọi node để lưu lượng đến nó được phân tải trong suốt tới một Pod backend.

Song song với IP, Kubernetes tạo một **bản ghi DNS**. Với một Service tên `web` trong namespace `default`, tên đầy đủ (FQDN) là:

```
web.default.svc.cluster.local
```

Từ một Pod trong *cùng* namespace, tên ngắn `web` cũng phân giải được. Tên DNS này là điểm truy cập ổn định mà ứng dụng của bạn nên dùng — đừng bao giờ dùng IP của Pod.

Đây là Service ClusterIP đầy đủ (lưu tại [`manifests/labs/02-service.yaml`](../../manifests/labs/02-service.yaml)):

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web
  labels:
    app: web
spec:
  type: ClusterIP
  selector:
    app: web
  ports:
    - name: http
      protocol: TCP
      port: 80          # cổng Service lắng nghe
      targetPort: 80    # cổng trên Pod để chuyển tiếp tới
```

`port` là cổng client kết nối tới trên Service; `targetPort` là cổng container mà lưu lượng được chuyển tiếp đến. Chúng thường giống nhau nhưng không bắt buộc.

### Endpoints

Làm sao Service biết định tuyến tới những IP Pod nào? Kubernetes duy trì một đối tượng đồng hành — một **EndpointSlice** (bản thay thế hiện đại cho đối tượng `Endpoints` cũ) — liệt kê IP:port của mọi Pod Ready khớp với selector.

```bash
kubectl get endpointslices -l kubernetes.io/service-name=web
kubectl get endpoints web       # cách xem cũ, vẫn hoạt động
```

📌 **Điểm mấu chốt:** Service chỉ là một cửa trước ổn định. Chuỗi **selector → EndpointSlice → IP Pod** mới là thứ giúp nó trỏ tới đúng các Pod đang khỏe mạnh. Nếu selector không khớp Pod Ready nào, danh sách endpoint rỗng và kết nối sẽ thất bại.

⚠️ **Lưu ý:** Một lỗi phổ biến là `selector` của Service không khớp với label của Pod. Nếu chúng không khớp chính xác, Service có 0 endpoint và âm thầm drop lưu lượng — mà bản thân đối tượng Service không báo lỗi gì. Luôn kiểm tra `kubectl get endpoints <svc>`.

> Các loại Service khác — **NodePort**, **LoadBalancer** — và đối tượng **Ingress** cho phép expose ứng dụng ra *ngoài* cluster. Những cái đó được trình bày ở **Module 04**. Với giao tiếp trong cluster, ClusterIP là đủ.

---

## 4. Deployment + Service phối hợp

Hai đối tượng có nhiệm vụ bổ trợ nhau và được thiết kế để hoạt động như một cặp:

- **Deployment** giữ N Pod khỏe mạnh chạy và xử lý việc thay đổi phiên bản.
- **Service** cấp cho các Pod đó một IP và tên DNS ổn định, phân tải qua chúng.

Chất keo giữa chúng là **label chung** `app: web`:

```
Deployment (label trong template app=web)
      │ tạo
      ▼
   Pod (gắn label app=web)  ◄────── được chọn bởi ──────  Service (selector app=web)
```

Vì cả hai cùng tham chiếu một label, bạn có thể độc lập scale Deployment, rollout tiến, hay rollback — và Service tự động bám theo tập Pod Ready hiện tại. Client vẫn gọi `web.default.svc.cluster.local` và không hề nhận ra sự xáo trộn bên dưới.

---

## 🧪 Lab 1 — Deploy, scale, rolling update, rollback

**Mục tiêu:** deploy một ứng dụng, scale nó, cập nhật image bằng rolling update, rồi rollback.

```bash
# 1. Deploy
kubectl apply -f manifests/labs/02-deployment.yaml
kubectl rollout status deployment/web
kubectl get pods -l app=web

# 2. Scale lên 5 rồi về 3
kubectl scale deployment web --replicas=5
kubectl get pods -l app=web -w        # xem hai Pod mới xuất hiện, rồi Ctrl+C
kubectl scale deployment web --replicas=3

# 3. Rolling update sang image mới
kubectl set image deployment/web nginx=nginx:1.28
kubectl annotate deployment/web kubernetes.io/change-cause="nang cap len nginx 1.28"
kubectl rollout status deployment/web       # xem rollout hoàn tất
kubectl get replicasets                     # RS cũ về 0, RS mới ở 3

# 4. Xem lịch sử
kubectl rollout history deployment/web

# 5. Rollback về revision trước
kubectl rollout undo deployment/web
kubectl rollout status deployment/web
kubectl describe deployment web | grep -i image    # xác nhận lại nginx:1.27
```

**Cần quan sát:** trong bước 3, chạy `kubectl get pods -l app=web` ở một terminal khác. Với `maxSurge: 1` / `maxUnavailable: 0`, bạn luôn thấy ít nhất 3 Pod Ready — một Pod thừa được tạo trước khi một Pod cũ bị gỡ.

---

## 🧪 Lab 2 — Tạo Service và kiểm tra phân giải DNS

**Mục tiêu:** expose Deployment bằng Service ClusterIP và phân giải nó bằng DNS từ một Pod riêng.

```bash
# 1. Tạo Service (Deployment ở Lab 1 vẫn phải đang chạy)
kubectl apply -f manifests/labs/02-service.yaml
kubectl get service web
kubectl get endpoints web        # phải liệt kê ba IP Pod trên :80

# 2. Khởi chạy một Pod client dùng-một-lần trong cùng namespace
kubectl run client --image=busybox:1.36 --restart=Never -it --rm -- sh

# --- bên trong shell của Pod client ---
nslookup web                                   # phân giải tên ngắn
nslookup web.default.svc.cluster.local         # tên đầy đủ (FQDN)
wget -qO- http://web                           # gọi vào Service, được phân tải tới một Pod
wget -qO- http://web.default.svc.cluster.local # tương tự qua FQDN
exit
```

**Cần quan sát:** `nslookup` trả về ClusterIP ổn định của Service — không phải IP của Pod. Các lần gọi `wget` liên tiếp được phân tải qua các Pod phía sau. Giờ xóa một Pod (`kubectl delete pod <ten>`); Deployment tạo lại nó, EndpointSlice cập nhật, và Service vẫn phục vụ mà bạn không phải động vào gì.

⚠️ **Lưu ý:** Nếu `wget` bị treo hoặc `endpoints` rỗng, thì selector của Service không khớp label của Pod, hoặc các Pod chưa Ready. Kiểm tra `kubectl get endpoints web` và so sánh `selector` của Service với label của Pod (`kubectl get pods --show-labels`).

---

## Tóm tắt

- **ReplicaSet** giữ N Pod giống hệt nhau sống nhờ label selector, nhưng không có khái niệm cập nhật — nên bạn hiếm khi tạo nó trực tiếp.
- **Deployment** quản lý các ReplicaSet để cho bạn cập nhật khai báo, scale, lịch sử có phiên bản, và rollback.
- **Rolling update** thay Pod dần dần; `maxSurge` / `maxUnavailable` điều chỉnh tốc độ so với độ sẵn sàng. `Recreate` đánh đổi downtime để không bao giờ chạy hai phiên bản cùng lúc.
- `kubectl rollout status | history | undo` điều khiển và đảo ngược rollout; `revisionHistoryLimit` giới hạn số ReplicaSet cũ giữ lại để rollback.
- **Service** cấp cho các Pod ephemeral một IP ảo và tên DNS ổn định; **selector** gắn nó với Pod, và **EndpointSlice** theo dõi các backend Ready hiện tại.
- **ClusterIP** expose ứng dụng bên trong cluster; Deployment + Service phối hợp qua một label chung.

## Tự kiểm tra

1. Tại sao bạn không thể thực hiện rolling update bằng cách sửa trực tiếp một ReplicaSet?
2. Với `replicas: 3`, `maxSurge: 1`, `maxUnavailable: 0`, tối đa có bao nhiêu Pod tồn tại ở đỉnh của một rolling update, và tối thiểu bao nhiêu Pod chắc chắn Ready?
3. Khi nào bạn chọn strategy `Recreate` thay vì `RollingUpdate`?
4. Lệnh nào rollback một Deployment về revision 2, và nó làm gì với các ReplicaSet ở bên dưới?
5. Một Service không có endpoint nào dù các Pod đang chạy. Hai nguyên nhân khả dĩ nhất là gì?
6. FQDN của một Service tên `api` trong namespace `payments` là gì, và tại sao ứng dụng nên dùng nó thay vì IP của Pod?

---

➡️ Tiếp theo: [03 — Cấu hình & Lưu trữ](../03-config-storage/README.md)
