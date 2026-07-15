# Module 08 — Nâng cao

Đến đây bạn đã biết deploy, cấu hình, expose, quan sát và bảo mật workload. Module này giúp cluster trở nên **hiệu quả và co giãn**: tự động scale theo tải, chia sẻ tài nguyên node công bằng, đặt Pod có chủ đích, đóng gói ứng dụng bằng **Helm**, và mở rộng chính Kubernetes bằng **Operator** và **CRD**.

## Mục tiêu

Sau module này bạn sẽ:

- Tự động scale workload bằng **HorizontalPodAutoscaler** (HPA) theo CPU, memory và custom metric, và hiểu **VPA** cùng **Cluster Autoscaler** bổ trợ ra sao.
- Đặt **requests** và **limits** đúng và dự đoán được **QoS class** của Pod.
- Giới hạn một namespace bằng **LimitRange** và **ResourceQuota**.
- Điều khiển scheduling bằng **nodeSelector**, **node/pod affinity & anti-affinity**, **taint & toleration**, và **topology spread constraint**.
- Cài đặt và templating ứng dụng bằng **Helm** chart, values và release.
- Giải thích **Operator pattern** và định nghĩa một **CustomResourceDefinition (CRD)**.

---

## 1. Autoscaling

Kubernetes tự scale theo ba trục độc lập. Đừng nhầm lẫn chúng:

| Autoscaler | Scale cái gì | Điều chỉnh |
| --- | --- | --- |
| **HPA** (Horizontal Pod Autoscaler) | số lượng **Pod** | `replicas` của Deployment/StatefulSet |
| **VPA** (Vertical Pod Autoscaler) | **kích thước** Pod | `requests`/`limits` của mỗi Pod |
| **Cluster Autoscaler** | số lượng **Node** | thêm/bớt node khi Pod không schedule được |

### HorizontalPodAutoscaler (HPA)

HPA theo dõi một metric (mặc định là CPU) và tăng/giảm số replica để giữ metric đó gần một mục tiêu. Công thức cốt lõi:

```
desiredReplicas = ceil( currentReplicas × ( currentMetric / targetMetric ) )
```

Nếu 3 Pod trung bình 90% CPU và mục tiêu là 50%, HPA muốn `ceil(3 × 90/50) = 6` replica.

⚠️ **Cần metrics-server.** Metric CPU/memory đến từ add-on **metrics-server**, thứ không được cài mặc định trên nhiều cluster. Hãy cài và xác nhận `kubectl top pods` chạy được trước khi mong HPA làm gì — thiếu nó, HPA hiển thị `<unknown>` cho metric.

```bash
kubectl top nodes            # lỗi nếu thiếu metrics-server
kubectl top pods
```

API ổn định là **`autoscaling/v2`** (đừng dùng `v1` cũ, chỉ hỗ trợ CPU). Đây là HPA đầy đủ, lưu tại [`manifests/labs/08-hpa.yaml`](../../manifests/labs/08-hpa.yaml):

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: php-apache
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: php-apache
  minReplicas: 1
  maxReplicas: 10
  metrics:
    - type: Resource            # CPU theo % của CPU request của Pod
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 50
    - type: Resource            # memory theo giá trị trung bình tuyệt đối
      resource:
        name: memory
        target:
          type: AverageValue
          averageValue: 100Mi
  behavior:                     # tinh chỉnh tuỳ chọn của v2
    scaleUp:
      stabilizationWindowSeconds: 0
    scaleDown:
      stabilizationWindowSeconds: 300   # tránh scale xuống quá nhanh (flapping)
```

📌 **Ý chính:** Workload đích **bắt buộc phải khai báo CPU/memory requests** — HPA tính utilisation *tương đối với request*. Không có request → không có utilisation → HPA không scale được.

Với **nhiều metric**, HPA tính số replica mong muốn cho từng metric rồi lấy giá trị **lớn nhất** — nó scale lên nếu *bất kỳ* metric nào yêu cầu.

**Custom & external metric.** Ngoài CPU/memory, bạn có thể scale theo metric ứng dụng (request/giây, độ sâu queue). Dùng `type: Pods` hoặc `type: Object` cho custom metric trong cluster, hoặc `type: External` cho thứ bên ngoài cluster (ví dụ queue của cloud). Chúng cần một **custom-metrics adapter** (thường là Prometheus Adapter hoặc KEDA) hiện thực API `custom.metrics.k8s.io` / `external.metrics.k8s.io`.

```yaml
  metrics:
    - type: Pods                # một custom metric theo từng Pod
      pods:
        metric:
          name: http_requests_per_second
        target:
          type: AverageValue
          averageValue: "100"
```

### VerticalPodAutoscaler (VPA) — ngắn gọn

VPA "right-size" Pod bằng cách đề xuất (hoặc áp dụng) `requests`/`limits` tốt hơn dựa trên mức sử dụng thực tế. Nó có ba chế độ: `Off` (chỉ đề xuất), `Initial` (đặt lúc tạo), và `Auto` (evict và tạo lại Pod với kích thước mới). Đây là **add-on**, không có sẵn.

⚠️ Đừng chạy HPA và VPA trên **cùng một metric CPU/memory** — chúng sẽ đánh nhau. Chỉ kết hợp khi HPA scale theo *custom* metric còn VPA tinh chỉnh CPU/memory.

### Cluster Autoscaler — ngắn gọn

Khi Pod kẹt ở trạng thái `Pending` vì không node nào còn chỗ, **Cluster Autoscaler** yêu cầu cloud provider thêm node; khi node ít dùng, nó drain và bỏ node đi. Nó phản ứng theo **scheduler**, nên `requests` chính xác là thứ giúp nó hoạt động. (Karpenter là lựa chọn thay thế phổ biến trên AWS.)

---

## 2. Quản lý tài nguyên

### requests vs limits

Mỗi container có thể khai báo hai con số cho mỗi loại tài nguyên:

- **`requests`** — thứ scheduler **giữ chỗ (reserve)**. Nó chọn node còn ít nhất từng đó tài nguyên, và đây là baseline cho HPA CPU utilisation.
- **`limits`** — **trần cứng** mà kubelet ép buộc lúc chạy.

Cách ép buộc khác nhau theo tài nguyên:

| | Vượt limit → |
| --- | --- |
| **CPU** | container bị **throttle** (làm chậm), không bao giờ bị kill |
| **Memory** | container bị **OOMKilled** và restart |

### QoS class

Kubernetes gán cho mỗi Pod một class **Quality of Service** từ requests/limits. Khi node thiếu memory, kubelet evict theo thứ tự **BestEffort trước, Guaranteed sau cùng**.

| QoS class | Điều kiện |
| --- | --- |
| **Guaranteed** | mọi container đặt `requests == limits` cho **cả** CPU và memory |
| **Burstable** | có ít nhất một request/limit được đặt, nhưng chưa đạt Guaranteed |
| **BestEffort** | **không** đặt request hay limit nào |

```bash
kubectl get pod <name> -o jsonpath='{.status.qosClass}{"\n"}'
```

📌 **Ý chính:** Đặt requests ở khắp nơi (để scheduler và autoscaler hoạt động), và đặt memory `limit == request` cho các Pod quan trọng để chúng thành **Guaranteed**.

### LimitRange và ResourceQuota

Hai object phạm vi namespace giúp cluster dùng chung công bằng:

- **LimitRange** áp **giá trị mặc định** và **min/max** cho từng container. Pod không khai báo request sẽ nhận mặc định; Pod xin quá nhiều sẽ bị từ chối.
- **ResourceQuota** giới hạn **tổng** requests/limits và số lượng object cho cả namespace. Khi có quota, mọi Pod **bắt buộc** khai báo requests/limits nếu không sẽ bị từ chối tạo.

Deployment đầy đủ (QoS Guaranteed) cùng LimitRange và ResourceQuota được lưu tại [`manifests/labs/08-resources.yaml`](../../manifests/labs/08-resources.yaml):

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: resources-demo
spec:
  replicas: 2
  selector:
    matchLabels:
      app: resources-demo
  template:
    metadata:
      labels:
        app: resources-demo
    spec:
      containers:
        - name: app
          image: nginx:1.27
          resources:
            requests:
              cpu: "100m"
              memory: "128Mi"
            limits:
              cpu: "100m"        # == request → Guaranteed
              memory: "128Mi"    # == request → Guaranteed
```

---

## 3. Scheduling

Scheduler quyết định mỗi Pod chạy trên **node nào**. Bạn lái nó bằng các công cụ sau, từ đơn giản đến biểu đạt nhất.

### nodeSelector

Công cụ thô nhất: Pod chỉ đặt lên node mang **tất cả** các label đã cho.

```yaml
spec:
  nodeSelector:
    disktype: ssd
```

### Node affinity / anti-affinity

`nodeAffinity` là nodeSelector giàu tính năng hơn với các operator (`In`, `NotIn`, `Exists`) và hai mức độ:

- `requiredDuringSchedulingIgnoredDuringExecution` — luật **cứng**; không thoả ⇒ Pod ở `Pending`.
- `preferredDuringSchedulingIgnoredDuringExecution` — ưu tiên **mềm** kèm `weight`.

(Anti-affinity cho node chỉ là `NotIn` / `DoesNotExist`.)

### Pod affinity / anti-affinity

Đặt Pod **tương đối với Pod khác** (theo label), trong một `topologyKey` (ví dụ hostname, zone).

- **Pod affinity** — đặt gần nhau: "chạy gần các Pod có label `app=cache`."
- **Pod anti-affinity** — trải ra: "đừng đặt hai Pod `app=web` trên cùng một node" (pattern HA kinh điển).

```yaml
  affinity:
    podAntiAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        - labelSelector:
            matchLabels:
              app: web
          topologyKey: kubernetes.io/hostname   # mỗi node một cái
```

### Taint & toleration

Affinity là Pod chọn node. **Taint** là *node đẩy Pod ra*. Một node bị taint sẽ từ chối mọi Pod thiếu **toleration** khớp.

```bash
kubectl taint nodes node1 gpu=true:NoSchedule     # thêm
kubectl taint nodes node1 gpu=true:NoSchedule-    # gỡ (dấu - ở cuối)
```

Effect: `NoSchedule` (không đặt Pod mới), `PreferNoSchedule` (mềm), `NoExecute` (còn evict cả Pod không tolerate đang chạy).

Đây là một Pod kết hợp **node affinity + pod anti-affinity + một toleration**:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: scheduled-pod
  labels:
    app: web
spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: disktype
                operator: In
                values: ["ssd"]
    podAntiAffinity:
      preferredDuringSchedulingIgnoredDuringExecution:
        - weight: 100
          podAffinityTerm:
            labelSelector:
              matchLabels:
                app: web
            topologyKey: kubernetes.io/hostname
  tolerations:
    - key: "gpu"
      operator: "Equal"
      value: "true"
      effect: "NoSchedule"
  containers:
    - name: web
      image: nginx:1.27
```

⚠️ **Toleration là giấy phép, không phải nam châm.** Tolerate một taint chỉ *cho phép* Pod được đặt lên node đó — nó không *kéo* Pod về đó. Dùng affinity để thu hút, taint/toleration để đẩy/dành riêng.

### Topology spread constraint

Cách hiện đại để trải đều replica qua các zone hoặc node. `maxSkew` là độ lệch cho phép giữa các miền topology.

```yaml
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone
      whenUnsatisfiable: DoNotSchedule     # hoặc ScheduleAnyway (mềm)
      labelSelector:
        matchLabels:
          app: web
```

---

## 4. Helm

**Helm** là **trình quản lý gói (package manager)** thực tế cho Kubernetes. Thay vì viết tay và apply cả tá manifest, bạn cài một **chart** — một gói có phiên bản, tham số hoá.

Khái niệm chính:

- **Chart** — một bó manifest được template hoá cùng metadata (`Chart.yaml`).
- **values.yaml** — cấu hình mặc định của chart; bạn override khi cài.
- **Templating** — manifest là Go template (`{{ .Values.image.tag }}`) render theo values.
- **Release** — một bản cài của chart trong cluster (có tên, phiên bản, upgrade và rollback được).
- **Repository** — một index HTTP chứa chart (ví dụ Bitnami).

### Dùng một chart

```bash
helm repo add bitnami https://charts.bitnami.com/bitnami
helm repo update

helm search repo nginx
helm install my-nginx bitnami/nginx --set service.type=ClusterIP
helm list
helm upgrade my-nginx bitnami/nginx --set replicaCount=3
helm rollback my-nginx 1
helm uninstall my-nginx
```

`--set` override một value; với nhiều value, truyền file bằng `-f my-values.yaml`.

### Tạo một chart đơn giản

```bash
helm create mychart
```

tạo ra:

```
mychart/
├── Chart.yaml          # tên, version, appVersion
├── values.yaml         # cấu hình mặc định
├── templates/          # manifest được template hoá
│   ├── deployment.yaml
│   ├── service.yaml
│   ├── _helpers.tpl    # đoạn template dùng lại
│   └── NOTES.txt       # thông báo sau khi cài
└── charts/             # subchart phụ thuộc
```

Một template tham chiếu values như sau:

```yaml
# templates/deployment.yaml (trích)
spec:
  replicas: {{ .Values.replicaCount }}
  template:
    spec:
      containers:
        - name: {{ .Chart.Name }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
```

```bash
helm template mychart          # render cục bộ không cài (rất tiện để debug)
helm install demo ./mychart -f prod-values.yaml
```

📌 **Ý chính:** Chart tách *cấu trúc* (templates) khỏi *cấu hình* (values), nên một chart deploy được lên dev, staging và prod với các file values khác nhau.

---

## 5. Operator & CRD

Kubernetes mở rộng được: bạn có thể thêm **kiểu tài nguyên của riêng mình** và **controller của riêng mình**.

### CustomResourceDefinition (CRD)

Một **CRD** đăng ký một `kind` mới với API server. Sau đó `kubectl get <kind-của-bạn>` chạy y như một kind có sẵn. Đây là CRD tối giản định nghĩa tài nguyên `CronTab`:

```yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: crontabs.stable.example.com      # phải là <plural>.<group>
spec:
  group: stable.example.com
  scope: Namespaced
  names:
    plural: crontabs
    singular: crontab
    kind: CronTab
    shortNames: ["ct"]
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                cronSpec:
                  type: string
                replicas:
                  type: integer
```

Giờ bạn có thể tạo instance của kiểu mới:

```yaml
apiVersion: stable.example.com/v1
kind: CronTab
metadata:
  name: my-crontab
spec:
  cronSpec: "* * * * */5"
  replicas: 3
```

Bản thân CRD chỉ **lưu trữ** dữ liệu. Nó không làm gì cho đến khi một controller hành động dựa trên nó.

### Operator pattern

Một **Operator** = một **CRD** + một **custom controller** chạy đúng vòng lặp reconciliation mà Kubernetes dùng nội bộ. Controller theo dõi các instance của CRD và liên tục đưa thế giới thực về đúng spec đã khai báo — mã hoá kiến thức vận hành mà một admin sẽ tự làm.

```
Người dùng tạo một CronTab CR
        │  watch
        ▼
 Custom controller  ──reconcile──▶  tạo/cập nhật object thật (Job, Pod, …)
        ▲                                        │
        └────────── quan sát trạng thái thực ◀────┘
```

Operator thực tế tự động hoá phần mềm stateful phức tạp: operator `PostgreSQL` lo backup và failover; operator `Prometheus` quản lý cấu hình scrape; cert-manager reconcile chứng chỉ TLS.

### Tự xây vs dùng sẵn

⚠️ **Ưu tiên operator có sẵn.** Xây một operator là công việc kỹ thuật thực thụ (Kubebuilder / Operator SDK, hiểu sâu API, lo về upgrade và RBAC). Chỉ tự xây khi bạn có logic vận hành thật sự mới mà không operator nào phủ. Với phần mềm phổ biến (database, queue, TLS), gần như luôn có operator cộng đồng trưởng thành — hãy dùng nó.

---

## 🧪 Lab 1 — Tạo HPA, tạo tải, xem nó scale

**Mục tiêu:** deploy một app nặng CPU kèm HPA, dội tải vào, xem replica tăng rồi giảm.

**Điều kiện tiên quyết:** đã cài metrics-server. Trên minikube: `minikube addons enable metrics-server`. Trên kind, apply manifest metrics-server (với `--kubelet-insecure-tls`). Kiểm tra bằng `kubectl top nodes`.

```bash
# 1. Deploy app + HPA
kubectl apply -f manifests/labs/08-hpa.yaml
kubectl get hpa php-apache        # TARGETS có thể là <unknown> ~30s rồi thành %

# 2. Theo dõi HPA ở một terminal
kubectl get hpa php-apache -w

# 3. Tạo tải ở terminal khác (vòng lặp request vô hạn)
kubectl run -it --rm load-generator --image=busybox:1.36 --restart=Never -- \
  /bin/sh -c "while true; do wget -q -O- http://php-apache; done"

# 4. Quan sát: trong 1–2 phút CPU vượt 50% và REPLICAS leo dần tới 10
kubectl get pods -l app=php-apache

# 5. Dừng tải (Ctrl+C load-generator). Sau cửa sổ scaleDown 5 phút,
#    replicas giảm dần về 1.
```

**Cần quan sát:** cột `TARGETS` bám theo CPU so với mục tiêu 50%; `REPLICAS` tăng nhanh (cửa sổ scaleUp 0s) và giảm chậm (cửa sổ scaleDown 300s) — sự bất đối xứng này chống flapping.

⚠️ Nếu `TARGETS` vẫn là `<unknown>`, metrics-server không hoạt động (`kubectl top pods` lỗi) hoặc Deployment thiếu CPU requests.

---

## 🧪 Lab 2 — Cài một Helm chart và override một value

**Mục tiêu:** cài nginx từ Bitnami và override một value; tuỳ chọn dùng taint + toleration.

```bash
# 1. Thêm repo và cài
helm repo add bitnami https://charts.bitnami.com/bitnami
helm repo update
helm install web bitnami/nginx --set service.type=ClusterIP

# 2. Kiểm tra release
helm list
kubectl get deploy,svc -l app.kubernetes.io/instance=web
helm get values web            # chỉ hiện các override của bạn

# 3. Override value khác qua upgrade (scale lên 3 replica)
helm upgrade web bitnami/nginx --set service.type=ClusterIP --set replicaCount=3
kubectl get pods -l app.kubernetes.io/instance=web    # giờ 3 Pod

# 4. Rollback và dọn dẹp
helm rollback web 1
helm uninstall web
```

**Tuỳ chọn — taint một node và tolerate nó:**

```bash
# Chọn một node
kubectl get nodes
kubectl taint nodes <node> dedicated=web:NoSchedule

# Pod thường sẽ không schedule lên đó; Pod có toleration này thì được:
#   tolerations:
#     - key: "dedicated"
#       operator: "Equal"
#       value: "web"
#       effect: "NoSchedule"

kubectl taint nodes <node> dedicated=web:NoSchedule-   # gỡ khi xong
```

**Cần quan sát:** `helm get values` chỉ hiện các override của bạn, không hiện toàn bộ mặc định; mỗi `helm upgrade`/`rollback` tạo một **revision** mới xem được bằng `helm history web`.

---

## Tóm tắt

- **HPA** scale số Pod theo CPU/memory (tương đối với *requests*) hoặc custom metric — cần **metrics-server**; dùng API ổn định **`autoscaling/v2`**. **VPA** đổi kích thước Pod; **Cluster Autoscaler** thêm/bớt node.
- **requests** được scheduler giữ chỗ; **limits** được kubelet ép buộc (CPU throttle, memory OOMKilled). requests/limits quyết định **QoS class** (Guaranteed / Burstable / BestEffort).
- **LimitRange** đặt mặc định/giới hạn cho từng container; **ResourceQuota** giới hạn cả namespace.
- Lái scheduling bằng **nodeSelector**, **node/pod affinity & anti-affinity**, **taint & toleration** (đẩy/dành riêng), và **topology spread constraint** (phân bố đều).
- **Helm** đóng gói app thành **chart**; **values** tham số hoá chúng, một bản cài là một **release**, và template render ra manifest.
- Một **Operator** ghép một **CRD** với một custom controller reconcile nó. Ưu tiên operator có sẵn hơn tự xây.

## Tự kiểm tra

1. Một HPA nhắm 50% CPU; 4 Pod hiện trung bình 80%. Nó muốn bao nhiêu replica, và công thức nào cho ra con số đó?
2. Vì sao HPA hiển thị `<unknown>` cho metric, và hai điều kiện nào phải đúng để sửa?
3. Một Pod đặt `requests: {cpu: 100m, memory: 128Mi}` và `limits: {cpu: 200m, memory: 128Mi}`. QoS class của nó là gì và vì sao?
4. Điều gì xảy ra với container vượt limit **memory** so với limit **CPU**?
5. Khác biệt giữa taint/toleration và node affinity trong việc kiểm soát vị trí đặt Pod là gì?
6. Trong Helm, quan hệ giữa chart, release và `values.yaml` là gì?
7. Một Operator gồm hai phần nào, và controller làm gì mà một CRD trần không làm được?

---

➡️ Tiếp theo: [09 — Production](../09-production/README.md)
