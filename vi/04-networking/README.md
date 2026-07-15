# Module 04 — Mạng

## Mục tiêu

Sau module này bạn sẽ:

- Hiểu **mô hình mạng của Kubernetes** — mỗi Pod có IP riêng trên một mạng phẳng, không NAT giữa các Pod.
- Nắm từng **loại Service** — ClusterIP, NodePort, LoadBalancer, ExternalName, và headless — cùng khi nào dùng cái nào.
- Hiểu **DNS trong cluster** (CoreDNS) và cách service discovery hoạt động.
- Expose ứng dụng HTTP bằng **Ingress** (định tuyến theo host/path + TLS termination) và phân biệt Ingress với Ingress Controller.
- Hạn chế traffic giữa các Pod bằng **NetworkPolicy**.

---

## 1. Mô hình mạng của Kubernetes

Kubernetes có một tập luật cứng mà mọi cách triển khai mạng phải tuân theo:

- **Mỗi Pod có một địa chỉ IP riêng, duy nhất** (trên toàn cluster, không phải theo từng node).
- **Pod có thể nói chuyện với bất kỳ Pod nào** trên bất kỳ node nào **mà không cần NAT** — IP mà một Pod thấy là của mình cũng chính là IP mà các Pod khác dùng để kết nối tới nó.
- Các agent trên node (như kubelet) truy cập được mọi Pod trên node đó.

Kết quả là một **mạng phẳng** duy nhất: từ góc nhìn của Pod, cả cluster trông như một mạng LAN lớn. Không có ánh xạ cổng, không có dịch địa chỉ giữa các Pod. Các container **trong cùng một Pod** dùng chung một network namespace — chúng gọi nhau qua `localhost`.

📌 **Ý chính:** IP của Pod phẳng và định tuyến được bên trong cluster, nhưng chúng **tạm thời** — Pod khởi động lại sẽ nhận IP mới. Chính vì vậy ta cần **Service** (địa chỉ ổn định) và **DNS** (tên ổn định).

### CNI plugin

Bản thân Kubernetes **không** tự triển khai mạng cho Pod. Nó ủy quyền cho một plugin **CNI** (Container Network Interface) lo việc cấp IP và thiết lập route:

- **Flannel** — đơn giản nhất; mạng overlay thuần túy. Tự nó **không** thực thi NetworkPolicy.
- **Calico** — phổ biến; hỗ trợ NetworkPolicy, có thể chạy không cần overlay (định tuyến BGP).
- **Cilium** — dựa trên eBPF; hiệu năng cao, NetworkPolicy phong phú, khả năng quan sát tốt.

⚠️ Lựa chọn CNI sẽ quan trọng về sau: **NetworkPolicy chỉ được thực thi nếu CNI của bạn hỗ trợ nó** (Calico, Cilium — không phải Flannel đơn thuần).

---

## 2. Service chi tiết

Một **Service** là điểm truy cập ảo, ổn định đứng trước một nhóm Pod được chọn theo label. Pod đến rồi đi; IP và tên của Service không đổi. `kube-proxy` thiết lập các luật để cân bằng tải traffic tới các Pod khớp (các **Endpoint** của Service).

### ClusterIP (nhắc lại)

Loại mặc định. Cấp một IP ảo **nội bộ cluster**, chỉ truy cập được từ bên trong cluster. Dùng cho traffic giữa các service (frontend → API → database).

```yaml
apiVersion: v1
kind: Service
metadata:
  name: api-svc
spec:
  type: ClusterIP      # mặc định; có thể bỏ qua
  selector:
    app: api
  ports:
    - port: 80         # cổng của Service
      targetPort: 8080 # cổng của container
```

### NodePort

Mở một **cổng tĩnh trên mọi node** (dải mặc định `30000–32767`). Traffic tới `<IP-node-bất-kỳ>:<nodePort>` được chuyển tới Service, rồi tới một Pod. NodePort *cũng* có một ClusterIP bên dưới.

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
      nodePort: 30080   # tùy chọn; tự cấp nếu bỏ qua
```

Dùng để truy cập bên ngoài nhanh trong dev/on-prem, hoặc làm đích cho một load balancer bên ngoài. Không lý tưởng cho traffic internet production (cổng lạ, không TLS, phơi bày mọi node).

### LoadBalancer

Cấp một **load balancer bên ngoài** (trên nhà cung cấp cloud) với IP công khai thật, chuyển tiếp tới Service. Nó xây trên NodePort + ClusterIP. Đây là cách chuẩn để expose một service ra internet trên cluster được quản lý.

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

⚠️ Trên cluster cục bộ trần (kind/minikube) không có cloud LB, nên `EXTERNAL-IP` sẽ mãi ở `<pending>`. Dùng `minikube tunnel`, hoặc cài **MetalLB**, để có địa chỉ.

### ExternalName

Không selector, không proxy. Nó chỉ trả về một **CNAME** trỏ tới một tên DNS bên ngoài — cách đặt bí danh cho một service bên ngoài dưới một tên nội bộ cluster.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  type: ExternalName
  externalName: mydb.prod.example.com
```

Giờ các Pod có thể kết nối tới `db` (hoặc `db.default.svc.cluster.local`) và DNS phân giải nó ra host bên ngoài.

### Headless Service (`clusterIP: None`)

Một Service với `clusterIP: None` **không có IP ảo**. Thay vào đó, DNS trả về trực tiếp **các IP Pod riêng lẻ**. Dùng khi client cần địa chỉ tới từng Pod cụ thể (StatefulSet, database, khám phá node ngang hàng) thay vì một VIP cân bằng tải duy nhất.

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

📌 **Khi nào dùng cái nào:** ClusterIP cho traffic nội bộ · NodePort để truy cập bên ngoài đơn giản/dev · LoadBalancer cho internet trên cloud · ExternalName để đặt bí danh một host bên ngoài · headless để định địa chỉ trực tiếp từng Pod.

---

## 3. DNS trong cluster (CoreDNS)

Mọi cluster chạy **CoreDNS** như một máy chủ DNS nội bộ. Khi tạo một Service, nó tự động được cấp một tên DNS, nên code dùng tên thay vì IP tạm thời.

**Định dạng tên DNS của Service:**

```
<service>.<namespace>.svc.cluster.local
```

Luật phân giải từ bên trong một Pod:

- Cùng namespace → chỉ cần `api-svc`.
- Khác namespace → `api-svc.payments`.
- Đầy đủ (FQDN) → `api-svc.payments.svc.cluster.local`.

File `/etc/resolv.conf` của Pod chứa các domain `search`, nên tên ngắn tự được mở rộng.

- Tên một Service **ClusterIP** phân giải ra IP ảo duy nhất.
- Tên một Service **headless** phân giải ra **tập các IP Pod**.
- **Pod** cũng có bản ghi DNS dưới `pod.cluster.local` (dạng IP-gạch-nối, ví dụ `10-1-2-3.default.pod.cluster.local`), nhưng hiếm khi bạn dùng trực tiếp.

🧪 **Kiểm tra nhanh bên trong cluster:**

```bash
kubectl run dns-test --image=busybox:1.36 --restart=Never -it --rm -- \
  sh -c 'nslookup kubernetes.default; nslookup api-svc'
```

**Service discovery** = "tra tên Service trong DNS, nhận một địa chỉ ổn định, kube-proxy cân bằng tải tới một Pod khỏe mạnh." Ứng dụng của bạn không bao giờ nhét cứng IP của Pod.

---

## 4. Ingress

### Vấn đề

`LoadBalancer` cấp một IP bên ngoài **cho mỗi Service**. Với mười service thì thành mười load balancer và mười IP — tốn kém và khó quản lý. Bạn thường muốn **một điểm vào duy nhất** định tuyến theo **hostname và đường dẫn URL**, và xử lý **TLS** ở một chỗ.

### Hai phần: resource và controller

- **Ingress resource** — một object YAML mô tả luật định tuyến (host `shop.example.com`, path `/api` → Service này, v.v.). Nó chỉ là *cấu hình*; tự thân không làm gì.
- **Ingress Controller** — reverse proxy thực sự (ví dụ **ingress-nginx**, Traefik, HAProxy) chạy dưới dạng Pod. Nó theo dõi các Ingress resource và tự cấu hình lại cho khớp. **Bạn phải cài một cái** — cluster mặc định không có controller.

📌 Ingress resource là *bản đặc tả*; Ingress Controller là *động cơ* thực thi nó.

### Ingress đầy đủ với host, luật path, và TLS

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
      secretName: shop-tls        # một Secret kubernetes.io/tls (cert + key)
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

Tạo Secret TLS mà nó tham chiếu:

```bash
kubectl create secret tls shop-tls --cert=tls.crt --key=tls.key
```

**TLS termination** nghĩa là controller giải mã HTTPS ở rìa và nói HTTP thường tới các backend bên trong cluster — ứng dụng của bạn không phải quản lý chứng chỉ.

---

## 5. NetworkPolicy

### Hành vi mặc định là cho phép (default-allow)

Theo mặc định, **mọi Pod có thể nói chuyện với mọi Pod khác** — mạng mở toang. Ngay khi bạn áp một NetworkPolicy **chọn** một Pod, Pod đó chuyển sang **default-deny** cho (các) chiều được liệt kê trong `policyTypes`, và chỉ traffic bạn cho phép rõ ràng mới đi qua.

⚠️ NetworkPolicy được thực thi bởi **CNI**. Flannel đơn thuần bỏ qua chúng; bạn cần Calico, Cilium, hoặc một CNI hỗ trợ policy khác.

### Cấu tạo của một policy

- `podSelector` — policy áp dụng cho Pod nào (rỗng `{}` = mọi Pod trong namespace).
- `policyTypes` — `Ingress`, `Egress`, hoặc cả hai.
- `ingress` / `egress` — danh sách cho phép. Mỗi luật kết hợp các peer `from`/`to` (`podSelector`, `namespaceSelector`, `ipBlock`) với `ports`.

### Default-deny + một allow có mục tiêu

```yaml
# Chặn mọi ingress tới mọi Pod trong namespace...
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
spec:
  podSelector: {}
  policyTypes: [Ingress]
---
# ...rồi chỉ cho phép role=frontend tới app=backend trên TCP 5678.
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
        - namespaceSelector:      # hoặc: mọi Pod trong namespace có label team=trusted
            matchLabels:
              team: trusted
      ports:
        - protocol: TCP
          port: 5678
```

📌 Policy có tính **cộng dồn** — nếu bất kỳ policy nào cho phép một kết nối, nó được thông. Không có luật "deny" tường minh; bạn từ chối bằng cách *không* cho phép.

---

## 6. 🧪 Lab: Ingress định tuyến hai service theo path

Manifest tái sử dụng: [`manifests/labs/04-ingress.yaml`](../../manifests/labs/04-ingress.yaml)

```bash
# 1. Cài một ingress controller.
#    minikube:
minikube addons enable ingress
#    kind: áp manifest ingress-nginx rồi chờ nó sẵn sàng:
# kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
kubectl -n ingress-nginx wait --for=condition=Ready pod \
  -l app.kubernetes.io/component=controller --timeout=120s

# 2. Triển khai hai app + Ingress (định tuyến /web và /api).
kubectl apply -f manifests/labs/04-ingress.yaml

# 3. Trỏ demo.local về cluster.
#    minikube:
echo "$(minikube ip) demo.local" | sudo tee -a /etc/hosts
#    kind (controller truy cập qua localhost):
# echo "127.0.0.1 demo.local" | sudo tee -a /etc/hosts

# 4. Kiểm tra cả hai path — cùng host, khác backend.
curl http://demo.local/web    # -> trang chào mừng nginx
curl http://demo.local/api    # -> "hello from api"
```

**Vừa xảy ra chuyện gì?** Một Ingress Controller, một hostname, hai path → hai Service khác nhau. Thêm `tls:` + một Secret `demo-tls` (xem khối chú thích trong manifest) để phục vụ qua HTTPS.

```bash
# Dọn dẹp
kubectl delete -f manifests/labs/04-ingress.yaml
```

---

## 7. 🧪 Lab: NetworkPolicy chặn traffic

Manifest tái sử dụng: [`manifests/labs/04-networkpolicy.yaml`](../../manifests/labs/04-networkpolicy.yaml)

⚠️ Cần một CNI hỗ trợ policy. Trên minikube: `minikube start --cni=calico`. Trên kind: tạo cluster với Calico.

```bash
# 1. Triển khai backend + Service, và áp các policy.
kubectl apply -f manifests/labs/04-networkpolicy.yaml

# 2. Một Pod KHÔNG có role=frontend sẽ bị CHẶN.
kubectl run tester --image=busybox:1.36 --restart=Never -it --rm -- \
  wget -qO- --timeout=3 http://backend:5678
#   -> timeout / thất bại: bị chặn bởi default-deny + thiếu label

# 3. Một Pod CÓ role=frontend sẽ THÀNH CÔNG.
kubectl run client --image=busybox:1.36 --labels="role=frontend" \
  --restart=Never -it --rm -- \
  wget -qO- --timeout=3 http://backend:5678
#   -> "hello from backend"
```

**Vừa xảy ra chuyện gì?** Policy `default-deny-ingress` đóng cả namespace; `allow-frontend-to-backend` mở lại đúng một đường (Pod có label `role=frontend` → `app=backend:5678`). Pod `tester` không có label bị từ chối.

```bash
# Dọn dẹp
kubectl delete -f manifests/labs/04-networkpolicy.yaml
```

---

## Tóm tắt

- Mỗi Pod có IP riêng trên một **mạng phẳng, không NAT**; các plugin **CNI** triển khai nó.
- **Service** cho một địa chỉ ổn định đứng trước các Pod: **ClusterIP** (nội bộ), **NodePort** (cổng node), **LoadBalancer** (cloud, bên ngoài), **ExternalName** (bí danh), **headless** (DNS từng Pod).
- **CoreDNS** phân giải `service.namespace.svc.cluster.local` — đó là cách service discovery hoạt động.
- **Ingress** = luật định tuyến (resource) + reverse proxy (**controller**) cho định tuyến host/path và TLS termination.
- **NetworkPolicy** chuyển một Pod từ default-allow sang default-deny và được thực thi bởi CNI.

## Tự kiểm tra

1. Hai Pod trên hai node khác nhau — chúng có cần NAT để kết nối tới nhau không?
2. Loại Service nào bạn dùng để expose một website ra internet trên cluster cloud, và loại nào cho DNS trực tiếp tới từng Pod?
3. Tên DNS nào phân giải Service `orders` trong namespace `shop`?
4. Khác biệt giữa Ingress resource và Ingress Controller là gì?
5. Bạn áp một NetworkPolicy chọn Pod X nhưng không liệt kê luật `ingress` nào. Traffic nào có thể tới X?

➡️ Tiếp theo: [05 — Workload](../05-workloads/README.md)
