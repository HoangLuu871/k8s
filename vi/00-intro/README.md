# Module 00 — Giới thiệu & Cài đặt

## Mục tiêu

Sau module này bạn sẽ:

- Hiểu **Kubernetes giải quyết vấn đề gì** và khi nào nên dùng.
- Nắm được **kiến trúc cluster** (control plane và worker node).
- Có một **cluster cục bộ hoạt động** và cài đặt `kubectl`.
- Chạy Pod đầu tiên.

---

## 1. Vì sao cần Kubernetes?

Bạn đã biết Docker: đóng gói ứng dụng thành **image** và chạy nó như một **container**. Điều đó tốt cho một container trên một máy. Nhưng hệ thống thực tế cần nhiều hơn:

- **Nhiều container** trên **nhiều máy**.
- **Tự phục hồi** — khởi động lại container khi nó crash.
- **Mở rộng (scale)** — chạy 3 bản sao ban đêm, 30 bản lúc cao điểm.
- **Deploy không downtime** — cập nhật lên v2 mà không mất traffic.
- **Service discovery & cân bằng tải** — làm sao frontend tìm được API?
- **Secret & config** — tiêm mật khẩu DB mà không nhét cứng vào image.

Kubernetes (K8s) là một **bộ điều phối container (orchestrator)**: bạn khai báo *trạng thái mong muốn* ("Tôi muốn 3 bản sao của app này, truy cập được ở địa chỉ này"), và Kubernetes liên tục điều chỉnh để thực tế khớp với mong muốn. Đây là ý tưởng cốt lõi — **vòng lặp điều hòa (reconciliation loop)**.

📌 **Ý chính:** Bạn mô tả *cái gì* bạn muốn (YAML khai báo). Kubernetes tự tìm cách *làm sao* đạt được và duy trì nó.

### Khi nào KHÔNG nên dùng

Kubernetes có chi phí vận hành thật sự. Với một app nhỏ, dùng PaaS (Render, Fly.io, Cloud Run) hoặc VM đơn giản có thể tốt hơn. Hãy chọn K8s khi bạn có **nhiều service, cần scale/độ tin cậy, hoặc một team cần chuẩn hóa việc triển khai**.

---

## 2. Kiến trúc

Một **cluster** Kubernetes là tập hợp các máy (node) chia thành hai vai trò:

```
                    ┌──────────────────────── CONTROL PLANE ────────────────────────┐
                    │  kube-apiserver   ← cửa chính (mọi request đi qua đây)          │
                    │  etcd             ← kho key-value: "bộ nhớ" của cluster          │
                    │  kube-scheduler   ← quyết định Pod mới chạy trên node nào         │
                    │  controller-mgr   ← chạy các vòng điều hòa (giữ mong muốn=thực tế)│
                    └────────────────────────────────────────────────────────────────┘
                                              │  (node đăng ký & báo cáo)
        ┌─────────────────────────────┬───────┴───────────────────────────┐
   ┌────┴──── WORKER NODE 1 ────┐  ┌───┴──── WORKER NODE 2 ────┐   ...
   │  kubelet   (agent của node) │  │  kubelet                   │
   │  kube-proxy (mạng)          │  │  kube-proxy                │
   │  container runtime (containerd) │  container runtime        │
   │  ┌─Pod─┐ ┌─Pod─┐            │  │  ┌─Pod─┐                   │
   └─────────────────────────────┘  └────────────────────────────┘
```

**Control plane** — bộ não:
- **kube-apiserver** — thành phần duy nhất bạn giao tiếp (qua `kubectl`). Kiểm tra và lưu mọi thứ.
- **etcd** — cơ sở dữ liệu key-value nhất quán; nguồn sự thật duy nhất về trạng thái cluster.
- **kube-scheduler** — chọn node tốt nhất cho mỗi Pod mới (dựa trên tài nguyên, affinity...).
- **kube-controller-manager** — chạy các controller, mỗi cái là một vòng lặp điều hòa mong muốn với thực tế.

**Worker node** — nơi container của bạn thực sự chạy:
- **kubelet** — agent trên mỗi node; khởi động/dừng container và báo cáo tình trạng.
- **kube-proxy** — thiết lập luật mạng để Service định tuyến traffic tới Pod.
- **Container runtime** — ví dụ `containerd`; thứ thực sự chạy container.

📌 Bạn chỉ tương tác với **API server**. Mọi thứ khác là bộ máy nội bộ.

---

## 3. Cài đặt cluster cục bộ

Chọn **một** phương án. Chúng tôi khuyên dùng **kind** hoặc **minikube** để học.

### Phương án A — kind (Kubernetes IN Docker) — nhẹ, nhanh

Cần Docker.

```bash
# macOS
brew install kind kubectl

# Linux
curl -Lo ./kind https://kind.sigs.k8s.io/dl/latest/kind-linux-amd64
chmod +x ./kind && sudo mv ./kind /usr/local/bin/kind

# Tạo cluster
kind create cluster --name k8s-course
```

### Phương án B — minikube — nhiều tính năng, VM một node

```bash
# macOS
brew install minikube kubectl
minikube start --cpus=4 --memory=6g

# Linux
curl -LO https://storage.googleapis.com/minikube/releases/latest/minikube-linux-amd64
sudo install minikube-linux-amd64 /usr/local/bin/minikube
minikube start
```

### Phương án C — Docker Desktop

Bật Kubernetes trong **Docker Desktop → Settings → Kubernetes → Enable**.

### Kiểm tra

```bash
kubectl version --client
kubectl cluster-info
kubectl get nodes
```

Bạn sẽ thấy ít nhất một node ở trạng thái `Ready`:

```
NAME                       STATUS   ROLES           AGE   VERSION
k8s-course-control-plane   Ready    control-plane   1m    v1.31.x
```

⚠️ Nếu `kubectl get nodes` bị treo hoặc lỗi, cluster của bạn chưa chạy hoặc **context kubeconfig** sai. Kiểm tra `kubectl config current-context`.

---

## 4. 🧪 Lab: Pod đầu tiên của bạn

Chạy một web server nginx dưới dạng Pod, rồi truy cập nó.

```bash
# 1. Chạy một pod (imperative — nhanh, để học)
kubectl run hello --image=nginx --port=80

# 2. Theo dõi nó khởi động
kubectl get pods -w
#   Nhấn Ctrl+C khi thấy "Running"

# 3. Xem chi tiết
kubectl describe pod hello

# 4. Chuyển tiếp cổng cục bộ tới pod và mở nó
kubectl port-forward pod/hello 8080:80
#   Vào trình duyệt http://localhost:8080  → bạn sẽ thấy trang chào mừng nginx

# 5. Dọn dẹp
kubectl delete pod hello
```

**Vừa xảy ra chuyện gì?** `kubectl run` báo cho API server rằng bạn muốn một Pod. Scheduler đặt nó lên một node, kubelet kéo image nginx và khởi động container, còn `port-forward` tạo đường hầm từ cổng 8080 của laptop vào cổng 80 của Pod.

---

## Tóm tắt

- Kubernetes giữ **trạng thái mong muốn** của bạn luôn đúng qua các vòng điều hòa.
- Một cluster = **control plane** (bộ não) + **worker node** (chạy container).
- Bạn chỉ giao tiếp với **API server**, thường qua `kubectl`.
- Bạn đã có cluster cục bộ và chạy Pod đầu tiên.

## Tự kiểm tra

1. Thành phần nào là nguồn sự thật duy nhất về trạng thái cluster?
2. Thành phần nào trên node thực sự khởi động container?
3. "Khai báo (declarative)" nghĩa là gì trong Kubernetes?

➡️ Tiếp theo: [01 — Nền tảng](../01-fundamentals/README.md)
