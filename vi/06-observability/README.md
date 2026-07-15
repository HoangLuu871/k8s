# Module 06 — Giám sát

## Mục tiêu

Sau module này bạn sẽ:

- Cấu hình **health probe** (`liveness`, `readiness`, `startup`) và biết chính xác điều gì xảy ra khi mỗi loại thất bại.
- Xem và stream **log** bằng `kubectl logs`, hiểu kiến trúc logging ở cấp cluster.
- Lấy **metrics** bằng **metrics-server** và `kubectl top`.
- Hiểu stack **Prometheus + Grafana** và cài `kube-prometheus-stack` qua Helm.
- **Debug** Pod hỏng và chẩn đoán các trạng thái lỗi thường gặp (`CrashLoopBackOff`, `ImagePullBackOff`, `Pending`, `OOMKilled`).

---

## 1. Health probe

Kubernetes không thể biết tiến trình của bạn có khỏe hay không chỉ vì nó đang chạy — một JVM có thể còn sống nhưng deadlock, hoặc một server đã lên nhưng chưa sẵn sàng. **Probe** cho phép kubelet hỏi container ba câu hỏi khác nhau.

| Probe | Câu hỏi trả lời | Khi thất bại |
|-------|-----------------|--------------|
| **startupProbe** | "App đã khởi động xong chưa?" | Kill container sau `failureThreshold` (giống liveness), nhưng vô hiệu hóa hai probe kia cho tới khi nó thành công lần đầu. |
| **readinessProbe** | "Container có phục vụ traffic được ngay bây giờ không?" | Pod bị gỡ khỏi **Endpoints** của Service — không nhận traffic. **Không** bị restart. |
| **livenessProbe** | "Container còn khỏe không?" | kubelet **kill và restart** container. |

📌 **Khác biệt cốt lõi:** readiness kiểm soát *traffic*; liveness kích hoạt *restart*; startup bảo vệ app khởi động chậm khỏi bị kill quá sớm.

### Các loại probe

Mỗi probe dùng một trong bốn handler:

- **`httpGet`** — gửi HTTP GET tới một path/port. Mã `2xx`/`3xx` = thành công. Phổ biến nhất cho web app.
- **`tcpSocket`** — thành công nếu port TCP chấp nhận kết nối. Hợp với database/message broker.
- **`exec`** — chạy một lệnh trong container; exit code `0` = thành công.
- **`grpc`** — dùng giao thức gRPC health-checking chuẩn (stable từ v1.27).

```yaml
readinessProbe:
  httpGet:            # hoặc tcpSocket / exec / grpc
    path: /healthz
    port: 8080
# ví dụ tcpSocket:  tcpSocket: { port: 5432 }
# ví dụ exec:       exec: { command: ["cat", "/tmp/ready"] }
# ví dụ grpc:       grpc: { port: 9090 }
```

### Các trường thời gian

- **`initialDelaySeconds`** — chờ bao lâu sau khi container start rồi mới kiểm tra lần đầu (mặc định `0`).
- **`periodSeconds`** — kiểm tra bao lâu một lần (mặc định `10`).
- **`timeoutSeconds`** — chờ phản hồi tối đa bao lâu (mặc định `1`).
- **`failureThreshold`** — số lần thất bại liên tiếp trước khi coi là probe fail (mặc định `3`).
- **`successThreshold`** — số lần thành công liên tiếp để coi là khỏe lại (mặc định `1`; bắt buộc `1` với liveness/startup).

⚠️ Nên dùng **startupProbe** thay vì đặt `initialDelaySeconds` lớn. Một startup probe với `failureThreshold: 30, periodSeconds: 5` cho tối đa 150s để khởi động, rồi bàn giao cho liveness check nhanh — một delay cố định không làm được cả hai việc.

### Ví dụ đầy đủ — Deployment với cả ba probe

Lưu tại [`manifests/labs/06-probes.yaml`](../../manifests/labs/06-probes.yaml):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: probes-demo
  labels: { app: probes-demo }
spec:
  replicas: 2
  selector:
    matchLabels: { app: probes-demo }
  template:
    metadata:
      labels: { app: probes-demo }
    spec:
      containers:
        - name: web
          image: nginx:1.27
          ports:
            - containerPort: 80
          startupProbe:            # tối đa 30*5s = 150s để boot
            httpGet: { path: /, port: 80 }
            periodSeconds: 5
            failureThreshold: 30
          readinessProbe:          # kiểm soát traffic
            httpGet: { path: /, port: 80 }
            periodSeconds: 10
            failureThreshold: 3
          livenessProbe:           # restart nếu không khỏe
            httpGet: { path: /, port: 80 }
            periodSeconds: 10
            failureThreshold: 3
          resources:
            requests: { cpu: "50m", memory: "64Mi" }
            limits:   { cpu: "200m", memory: "128Mi" }
```

---

## 2. 🧪 Lab: probe trong thực tế

```bash
# Triển khai và expose
kubectl apply -f manifests/labs/06-probes.yaml
kubectl expose deployment probes-demo --port=80

# Xem pod chuyển sang Ready (cột READY hiển thị 1/1)
kubectl get pods -w -l app=probes-demo
```

**Quan sát readiness kiểm soát traffic.** Làm hỏng endpoint readiness bên trong một container:

```bash
POD=$(kubectl get pod -l app=probes-demo -o jsonpath='{.items[0].metadata.name}')

# Di chuyển index của nginx đi để GET / trả 404 (probe fail)
kubectl exec $POD -- sh -c 'mv /usr/share/nginx/html/index.html /tmp/i'

# Trong ~30s pod chuyển READY 0/1 nhưng vẫn Running (KHÔNG restart)
kubectl get pod $POD -w
# Object Endpoints loại pod này ra → Service ngừng route tới nó:
kubectl get endpoints probes-demo
```

**Quan sát liveness restart container.** Làm probe liveness thất bại:

```bash
# Khiến GET / cũng fail với liveness, rồi chờ 3 * 10s
# Bạn sẽ thấy RESTARTS tăng và pod tự phục hồi:
kubectl get pod $POD -w
kubectl describe pod $POD | grep -A3 "Liveness\|Restart"
# Events hiển thị: "Liveness probe failed ... Container web failed liveness probe, will be restarted"
```

📌 Readiness fail → **0/1 Ready, không restart, không traffic**. Liveness fail → **số RESTARTS tăng lên**.

---

## 3. Logging

### `kubectl logs`

```bash
kubectl logs <pod>                    # stdout/stderr của container (duy nhất)
kubectl logs <pod> -c <container>     # chọn container trong pod nhiều container
kubectl logs <pod> -f                 # follow (stream) như tail -f
kubectl logs <pod> --previous         # log của container ĐÃ CRASH trước đó
kubectl logs <pod> --since=1h         # chỉ 1 giờ gần nhất
kubectl logs <pod> --tail=100         # 100 dòng cuối
kubectl logs -l app=web --all-containers  # theo label, mọi container
```

⚠️ **`--previous` là chìa khóa cho CrashLoopBackOff** — container hiện tại có thể vừa mới start; lý do crash nằm trong log của lần chạy *trước đó*.

### Log là tạm thời (ephemeral)

kubelet lưu log container thành file trên node. Khi Pod bị **xóa, bị evict, hoặc bị lập lịch lại**, các file đó biến mất. Restart chỉ giữ lại instance hiện tại + một instance trước đó. **Đừng coi log pod là nơi lưu trữ bền vững.**

### Vì sao dùng stdout/stderr

📌 Trong Kubernetes bạn ghi log ra **stdout/stderr**, không ghi vào file trong container. Container runtime bắt các stream này; kubelet expose chúng qua `kubectl logs`; và một node agent có thể chuyển chúng tới nơi lưu trữ tập trung. Ghi log vào file trong container sẽ giấu nó khỏi tất cả cơ chế đó.

### Kiến trúc logging cấp cluster

```
  app → stdout/stderr → container runtime → /var/log trên node
                                                 │
                    node agent (DaemonSet: Fluent Bit / Promtail / Vector)
                                                 │
                     aggregator (Loki / Elasticsearch)  →  UI (Grafana / Kibana)
```

Một **DaemonSet** chạy một Pod thu thập log trên mỗi node. Nó tail log của mọi container, thêm metadata (pod, namespace, label), và chuyển tới một **aggregator** — thường là **Loki** (stack Grafana) hoặc **Elasticsearch** (stack ELK/EFK) — nơi bạn truy vấn trên dashboard. Cách này sống sót qua việc xóa pod vì log đã rời node trước khi Pod chết.

---

## 4. Metrics & `kubectl top`

### metrics-server

`kubectl top` cần **metrics-server** — một add-on của cluster thu thập CPU/memory từ mỗi kubelet và expose **Resource Metrics API** (`metrics.k8s.io`). Nó **không được cài mặc định** trên hầu hết cluster.

```bash
# Cài chung
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# Cách nhanh cho minikube
minikube addons enable metrics-server
```

⚠️ Trên cluster kind/dev, cert của kubelet có thể tự ký; thêm `--kubelet-insecure-tls` vào args của metrics-server nếu không nó báo `unable to fully scrape metrics`.

```bash
kubectl top nodes            # CPU/mem theo node
kubectl top pods             # theo pod trong namespace hiện tại
kubectl top pods -A          # mọi namespace
kubectl top pod <pod> --containers
```

### Resource Metrics vs Custom Metrics

- **Resource Metrics** (`metrics.k8s.io`) — chỉ CPU & memory, do metrics-server phục vụ. Cung cấp cho `kubectl top` và HPA cơ bản.
- **Custom Metrics** (`custom.metrics.k8s.io` / `external.metrics.k8s.io`) — bất kỳ metric ứng dụng nào (requests/giây, độ sâu hàng đợi). Do một adapter phục vụ (ví dụ **prometheus-adapter**) để HPA scale theo tín hiệu nghiệp vụ, không chỉ CPU.

📌 metrics-server dùng cho *ảnh chụp tức thời và autoscaling*, không lưu lịch sử. Để có dashboard và alert theo thời gian, dùng **Prometheus**.

---

## 5. Prometheus & Grafana

**Prometheus** là một cơ sở dữ liệu time-series **kéo (pull/scrape)** metrics qua HTTP từ các endpoint `/metrics`. **Grafana** là lớp dashboard/trực quan hóa truy vấn Prometheus (bằng PromQL).

```
   Pod /metrics ─┐
   Pod /metrics ─┤ scrape (HTTP pull, mỗi 15-30s)  ← Prometheus → alert (Alertmanager)
   Pod /metrics ─┘                                          │
                                                          Grafana (dashboard, PromQL)
```

### Scraping hoạt động thế nào

Prometheus định kỳ gửi GET tới endpoint `/metrics` của target (định dạng exposition dạng text) và lưu mỗi sample cùng label của nó. Trong Kubernetes, **Prometheus Operator** biến cấu hình scrape thành CRD để bạn không phải sửa tay `prometheus.yml`:

- **`ServiceMonitor`** — chọn các Service (theo label) và cho Prometheus biết scrape port/path nào.
- **`PodMonitor`** — tương tự nhưng chọn trực tiếp các Pod.

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: my-app
  labels: { release: kps }   # phải khớp serviceMonitorSelector của Prometheus
spec:
  selector:
    matchLabels: { app: my-app }
  endpoints:
    - port: web            # TÊN port của Service
      path: /metrics
      interval: 30s
```

### Cài kube-prometheus-stack qua Helm (mức tổng quan)

`kube-prometheus-stack` đóng gói sẵn Prometheus Operator, Prometheus, Alertmanager, Grafana, node-exporter và kube-state-metrics cùng các dashboard hợp lý.

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

kubectl create namespace monitoring
helm install kps prometheus-community/kube-prometheus-stack -n monitoring

# Theo dõi nó khởi động
kubectl get pods -n monitoring -w
```

Truy cập Grafana:

```bash
kubectl port-forward -n monitoring svc/kps-grafana 3000:80
# Mở http://localhost:3000  (user: admin)
# Mật khẩu:
kubectl get secret -n monitoring kps-grafana \
  -o jsonpath='{.data.admin-password}' | base64 -d ; echo
```

Grafana đi kèm các **dashboard dựng sẵn** (cluster, node, namespace, pod) đã kết nối với Prometheus. Thêm app của bạn bằng cách triển khai một `ServiceMonitor` có label `release: kps` khớp với selector của stack.

---

## 6. 🧪 Lab: metrics-server (+ tùy chọn Prometheus)

```bash
# 1. Bật metrics
minikube addons enable metrics-server
#   hoặc: kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# 2. Chờ ~30-60s để nó thu thập dữ liệu, rồi:
kubectl top nodes
kubectl top pods -A

# 3. Tạo tải lên app probes-demo và xem CPU thay đổi
kubectl run load --image=busybox --restart=Never -- \
  sh -c 'while true; do wget -q -O- http://probes-demo; done'
kubectl top pods -l app=probes-demo --containers

# Tùy chọn — stack đầy đủ:
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install kps prometheus-community/kube-prometheus-stack -n monitoring --create-namespace
kubectl port-forward -n monitoring svc/kps-grafana 3000:80   # khám phá dashboard

# Dọn dẹp
kubectl delete pod load
```

---

## 7. Debug Pod

### Ba lệnh đầu tiên

```bash
kubectl get pod <pod> -o wide          # status, node, restarts, IP
kubectl describe pod <pod>             # spec + EVENTS gần đây (cuộn xuống cuối)
kubectl get events --sort-by=.lastTimestamp   # dòng thời gian toàn cluster
```

📌 Phần **Events** của `kubectl describe` là nơi 90% lỗi tự giải thích — luôn đọc chúng đầu tiên.

### Ephemeral container — `kubectl debug`

Image distroless không có shell. Gắn một container debug chia sẻ process namespace với container mục tiêu:

```bash
kubectl debug -it <pod> --image=busybox --target=<container> -- sh
# Debug một node:
kubectl debug node/<node> -it --image=busybox
# Tạo bản sao của pod đang crash kèm shell để mổ xẻ:
kubectl debug <pod> -it --copy-to=debug-pod --container=web --image=busybox -- sh
```

### Các trạng thái lỗi thường gặp

| Trạng thái | Ý nghĩa | Cách chẩn đoán |
|------------|---------|----------------|
| **Pending** | Chưa được lập lịch lên node nào. | `kubectl describe pod` → Events: *insufficient cpu/memory*, taint không lập lịch được, hoặc PVC chưa bind. |
| **ImagePullBackOff** / `ErrImagePull` | Không kéo được image. | Events báo *not found*, *unauthorized*, hoặc *no such host*. Kiểm tra tên/tag image và `imagePullSecrets`. |
| **CrashLoopBackOff** | Container start, thoát, restart lặp đi lặp lại (kubelet backoff theo cấp số nhân). | `kubectl logs <pod> --previous` để tìm lý do crash; kiểm tra command/entrypoint và config/env. |
| **OOMKilled** | Container vượt **limit** memory; kernel kill nó. | `kubectl describe pod` → *Last State: Terminated, Reason: OOMKilled, Exit Code 137*. Tăng `limits.memory` hoặc sửa rò rỉ. |
| **CreateContainerConfigError** | Thiếu ConfigMap/Secret được tham chiếu. | Events nêu tên object bị thiếu. |

```bash
# Quy trình triage nhanh
kubectl get pods                                  # tìm trạng thái xấu
kubectl describe pod <pod>                         # đọc Events + Last State
kubectl logs <pod> --previous                      # vì sao crash
```

⚠️ **Exit code 137** = bị SIGKILL, gần như luôn là **OOMKilled** (hoặc restart do liveness probe fail). **Exit code 1** = chính app báo lỗi — đọc log của nó.

---

## Tóm tắt

- **startup** bảo vệ khởi động chậm; **readiness** kiểm soát traffic (không restart); **liveness** restart container không khỏe.
- Handler của probe: `httpGet`, `tcpSocket`, `exec`, `grpc`; tinh chỉnh bằng `periodSeconds` / `failureThreshold` / `initialDelaySeconds`.
- Log pod là **ephemeral** — ghi ra **stdout/stderr** và chuyển chúng ra khỏi node bằng một DaemonSet agent tới Loki/ELK.
- **metrics-server** cung cấp cho `kubectl top`; **Prometheus + Grafana** cho lịch sử, PromQL và dashboard qua `ServiceMonitor`.
- Debug bằng `describe` (Events!), `logs --previous`, và `kubectl debug`; nhận diện `Pending`, `ImagePullBackOff`, `CrashLoopBackOff`, `OOMKilled`.

## Tự kiểm tra

1. Một Pod hiển thị `READY 0/1` nhưng `RESTARTS 0`. Probe nào đang fail, và nó có nhận traffic không?
2. Vì sao nên dùng `kubectl logs --previous` cho một pod `CrashLoopBackOff`?
3. Exit code 137 thường cho biết điều gì?
4. Phải cài gì trước khi `kubectl top` hoạt động?
5. Object Kubernetes nào cho Prometheus (qua Operator) biết cần scrape cái gì?

➡️ Tiếp theo: [07 — Bảo mật](../07-security/README.md)
