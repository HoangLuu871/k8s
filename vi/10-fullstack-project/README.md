# Module 10 — Dự án Fullstack

Đây là nơi mọi thứ hội tụ. Bạn sẽ triển khai một **ứng dụng fullstack hoàn chỉnh** lên Kubernetes, dùng mọi khái niệm từ module 00–09.

## Bạn sẽ xây dựng gì

Một **ứng dụng Task**: React SPA gọi REST API, dùng PostgreSQL làm database, Redis làm cache, và expose qua Ingress.

```
                      ┌─────────────────────────────────────────────┐
   Browser ──HTTP──▶  │  Ingress (taskapp.local)                    │
                      │    /      → frontend Service → frontend pods │  (React SPA trên nginx)
                      │    /api   → api Service      → api pods      │  (Node.js + Express)
                      └──────────────────────────────┬──────────────┘
                                                     │
                          ┌──────────────────────────┼───────────────┐
                          ▼                                            ▼
                 postgres Service (headless)                  redis Service
                 → postgres StatefulSet + PVC                 → redis Deployment
```

Mỗi tầng ánh xạ tới các khái niệm bạn đã học:

| Tầng | Đối tượng Kubernetes | Module |
|------|----------------------|--------|
| Frontend | Deployment + Service + probe | 02, 06 |
| API | Deployment + ConfigMap + Secret + init container + probe | 02, 03, 05, 06 |
| PostgreSQL | StatefulSet + headless Service + PVC + Secret | 03 |
| Redis | Deployment + Service | 02 |
| Cổng vào | Ingress (+ TLS) | 04 |
| Scale/độ bền | HPA + PodDisruptionBudget | 08, 09 |
| Bảo mật | securityContext + NetworkPolicy + PSA | 07 |

📌 Toàn bộ manifest nằm trong [`../../manifests/fullstack/`](../../manifests/fullstack/). Mã nguồn app tham khảo nằm trong [`../../app/`](../../app/).

---

## Mục tiêu

Sau module này bạn sẽ:

- Build và đóng gói (container hóa) frontend và backend.
- Triển khai app nhiều tầng gồm cả thành phần **stateful** và **stateless**.
- Kết nối các service với nhau qua **cluster DNS**.
- Expose app qua **Ingress**.
- Thêm **autoscaling, health check, secret, và cô lập mạng**.
- Thực hiện **rolling update không downtime** và **rollback**.

---

## 1. Hiểu ứng dụng

- **Frontend** ([`app/frontend/`](../../app/frontend/)) — SPA `index.html` tĩnh, phục vụ bởi nginx unprivileged. nginx proxy `/api` tới API Service theo tên DNS `api.taskapp.svc.cluster.local`.
- **API** ([`app/api/`](../../app/api/)) — server Express expose `GET/POST /api/tasks` và các endpoint health `/healthz/live`, `/healthz/ready`. Đọc config DB/Redis từ env (được tiêm bởi ConfigMap + Secret). Cache danh sách task trong Redis 10 giây.
- **PostgreSQL** — kho lưu trữ bền. Chạy dưới dạng StatefulSet để dữ liệu tồn tại qua các lần pod restart nhờ PVC.
- **Redis** — cache tạm thời (không lưu trữ bền).

⚠️ Readiness probe của API kiểm tra kết nối DB — nên pod API sẽ không nhận traffic cho tới khi Postgres thực sự sẵn sàng. Đây là cách tránh trả lỗi trong lúc khởi động.

---

## 2. Build & push image

Manifest tham chiếu `ghcr.io/your-org/taskapp-api:1.0.0` và `...frontend:1.0.0`. Hãy build image của riêng bạn và push lên registry mà cluster có thể kéo được.

```bash
cd app/api
docker build -t ghcr.io/your-org/taskapp-api:1.0.0 .
docker push ghcr.io/your-org/taskapp-api:1.0.0

cd ../frontend
docker build -t ghcr.io/your-org/taskapp-frontend:1.0.0 .
docker push ghcr.io/your-org/taskapp-frontend:1.0.0
```

**Trên cluster cục bộ (kind/minikube)** bạn có thể bỏ qua registry bằng cách nạp image trực tiếp:

```bash
# kind
kind load docker-image ghcr.io/your-org/taskapp-api:1.0.0 --name k8s-course
kind load docker-image ghcr.io/your-org/taskapp-frontend:1.0.0 --name k8s-course

# minikube — build thẳng vào docker của cluster
eval $(minikube docker-env)
docker build -t ghcr.io/your-org/taskapp-api:1.0.0 app/api
docker build -t ghcr.io/your-org/taskapp-frontend:1.0.0 app/frontend
```

Sau đó sửa hai dòng `image:` trong [`03-api.yaml`](../../manifests/fullstack/03-api.yaml) và [`04-frontend.yaml`](../../manifests/fullstack/04-frontend.yaml) cho khớp tag của bạn (hoặc dùng `kubectl set image` sau).

---

## 3. 🧪 Lab: Triển khai toàn bộ stack

Cài ingress controller nếu chưa có:

```bash
# minikube
minikube addons enable ingress

# kind
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
```

Triển khai mọi thứ bằng Kustomize:

```bash
kubectl apply -k manifests/fullstack/
```

Theo dõi quá trình khởi động (thứ tự quan trọng — init container của API chờ Postgres):

```bash
kubectl -n taskapp get pods -w
```

Kết quả cuối cùng nên giống thế này:

```
NAME                        READY   STATUS    RESTARTS   AGE
api-6b...-abcde             1/1     Running   0          40s
api-6b...-fghij             1/1     Running   0          40s
frontend-77...-klmno        1/1     Running   0          40s
frontend-77...-pqrst        1/1     Running   0          40s
postgres-0                  1/1     Running   0          60s
redis-5c...-uvwxy           1/1     Running   0          60s
```

---

## 4. 🧪 Lab: Truy cập ứng dụng

Trỏ `taskapp.local` về cluster và mở nó.

```bash
# Tìm địa chỉ ingress
kubectl -n taskapp get ingress

# minikube: lấy IP
minikube ip     # ví dụ 192.168.49.2

# Thêm dòng vào hosts (dùng IP ingress; dùng 127.0.0.1 cho kind)
echo "127.0.0.1 taskapp.local" | sudo tee -a /etc/hosts
```

Mở `http://taskapp.local` trong trình duyệt. Thêm một task, refresh — dòng `served from:` sẽ chuyển đổi giữa `db` và `cache` khi cache Redis được nạp rồi hết hạn.

Không có ingress? Dùng port-forward:

```bash
kubectl -n taskapp port-forward svc/frontend 8080:80
# http://localhost:8080
```

---

## 5. 🧪 Lab: Rolling update không downtime

Phát hành "v2" của API mà không rớt request nào.

```bash
# Ở một terminal, gọi API liên tục để theo dõi downtime
kubectl -n taskapp run curl --rm -it --image=curlimages/curl --restart=Never -- \
  sh -c 'while true; do curl -s -o /dev/null -w "%{http_code}\n" http://api:8080/healthz/live; sleep 0.5; done'

# Ở terminal khác, rollout image mới
kubectl -n taskapp set image deployment/api api=ghcr.io/your-org/taskapp-api:1.1.0
kubectl -n taskapp rollout status deployment/api
```

Vì Deployment dùng `maxUnavailable: 0` + `maxSurge: 1` cùng readiness probe, các pod cũ vẫn phục vụ cho tới khi pod mới sẵn sàng. Bạn sẽ thấy luồng `200` liên tục không đứt.

Rollback nếu cần:

```bash
kubectl -n taskapp rollout undo deployment/api
kubectl -n taskapp rollout history deployment/api
```

---

## 6. 🧪 Lab: Autoscaling khi tải cao

API có một HPA (mục tiêu 70% CPU, 2→10 replica). Tạo tải và xem nó scale.

```bash
# Cần metrics-server (minikube addons enable metrics-server)
kubectl -n taskapp get hpa api -w   # theo dõi ở một terminal

# Tạo tải ở terminal khác
kubectl -n taskapp run load --rm -it --image=busybox --restart=Never -- \
  sh -c 'while true; do wget -q -O- http://api:8080/api/tasks; done'
```

Xem `REPLICAS` tăng lên, rồi giảm xuống vài phút sau khi bạn dừng tải.

---

## 7. 🧪 Lab: Dữ liệu sống sót khi mất pod

Chứng minh Postgres thực sự stateful.

```bash
# Thêm một task qua UI hoặc curl, rồi xóa pod DB
kubectl -n taskapp delete pod postgres-0

# StatefulSet tạo lại nó, gắn lại đúng PVC cũ
kubectl -n taskapp get pods -w

# Tải lại app — các task của bạn vẫn còn đó.
```

📌 Chính PVC (qua `volumeClaimTemplates`) làm dữ liệu bền. Xóa PVC thì dữ liệu mất — đó là chủ đích và tách biệt khỏi vòng đời của pod.

---

## 8. Tăng cường bảo mật (tùy chọn, cần CNI hỗ trợ policy)

```bash
kubectl apply -f manifests/fullstack/07-networkpolicy.yaml
```

Giờ API chỉ truy cập được từ frontend, và database chỉ từ API. Thử `curl` postgres từ một pod bất kỳ — nó sẽ treo/thất bại.

Với TLS, cài cert-manager, phát hành certificate vào một Secret tên `taskapp-tls`, rồi bỏ comment khối `tls:` trong [`05-ingress.yaml`](../../manifests/fullstack/05-ingress.yaml).

---

## 9. Checklist production cho app này

- [x] Liveness + readiness probe trên mọi workload
- [x] Resource requests/limits khắp nơi
- [x] Secret không nhét cứng vào image
- [x] Rolling update với `maxUnavailable: 0`
- [x] HPA cho các tầng stateless
- [x] PodDisruptionBudget để drain không làm sập app
- [x] StatefulSet + PVC cho database
- [x] Container chạy non-root, drop capability
- [ ] TLS qua cert-manager (hãy làm!)
- [ ] NetworkPolicy được enforce (cần Calico/Cilium)
- [ ] DB migration thật (thay cho SQL bootstrap)
- [ ] Backup (Velero / snapshot DB managed)
- [ ] CI/CD + GitOps (xem module 09)

---

## 10. Dọn dẹp

```bash
kubectl delete -k manifests/fullstack/
# hoặc: kubectl delete namespace taskapp
```

---

## 🎓 Bạn đã hoàn thành

Bạn đã triển khai một ứng dụng thật, nhiều tầng, có cả stateful lẫn stateless lên Kubernetes với autoscaling, health check, secret, deploy không downtime và cô lập mạng. Đó thực sự là hình hài của production.

**Đi tiếp đâu:**
- Kết nối **CI/CD + GitOps** từ [module 09](../09-production/README.md) để `git push` là tự deploy app này.
- Thi **CKAD** (thiên về app) hoặc **CKA** (thiên về cluster).
- Viết lại API bằng Go, hoặc thay SPA bằng bản build React/Vite thật — manifest không đổi.

## Tự kiểm tra

1. Vì sao PostgreSQL là StatefulSet còn API là Deployment?
2. Điều gì khiến rolling update ở đây không downtime?
3. Vì sao API có init container, và không có nó thì chuyện gì xảy ra?
4. Thông tin đăng nhập DB đến từ đâu, và vì sao không nằm trong image?

⬅️ Quay lại [trang chính khóa học](../README.md)
