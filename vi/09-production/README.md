# Module 09 — Production

Bạn đã biết triển khai ứng dụng. Giờ hãy làm cho chúng *sẵn sàng cho production*: được ship
tự động, chịu được lỗi node và nâng cấp, tối ưu chi phí, và khôi phục được sau thảm họa.
Module này gắn kết mọi thứ lại thành cách các đội thực sự vận hành Kubernetes.

## Mục tiêu

Sau module này bạn có thể:

- Xây dựng pipeline CI/CD theo luồng build → push image → deploy.
- Giải thích mô hình GitOps và viết một ArgoCD `Application`.
- Chọn giữa cluster managed (EKS/GKE/AKS) và self-hosted.
- Làm workload tin cậy với PodDisruptionBudget, nhiều replica, anti-affinity, graceful shutdown.
- Nâng cấp cluster và drain node an toàn, tôn trọng version skew.
- Right-size requests, autoscale, và cô lập tenant bằng ResourceQuota.
- Backup etcd và cả cluster (Velero) để phục hồi thảm họa.
- Đi qua một checklist production readiness.

---

## 1. CI/CD cho Kubernetes

📌 CI/CD biến một `git push` thành một bản deploy đang chạy, không cần gõ `kubectl` bằng tay.

Pipeline có ba giai đoạn:

1. **Build** — build một Docker image từ mã nguồn.
2. **Push** — đẩy image lên registry (GHCR, Docker Hub, ECR, GCR, ACR), gắn tag theo
   **git SHA** để mỗi bản build là bất biến và truy vết được.
3. **Deploy** — cập nhật cluster chạy image mới, bằng `kubectl set image`, `kubectl apply`,
   hoặc `helm upgrade`.

⚠️ Đừng bao giờ deploy `:latest` trong production. `:latest` có thể thay đổi — bạn không biết
mã nào đang chạy, và rollback trở thành đoán mò. Hãy tag theo git SHA.

Dưới đây là một workflow GitHub Actions hoàn chỉnh (cũng được lưu tại
[`09-github-actions.yaml`](../../manifests/labs/09-github-actions.yaml)):

```yaml
name: build-and-deploy
on:
  push:
    branches: ["main"]
env:
  REGISTRY: ghcr.io
  IMAGE_NAME: ${{ github.repository }}
jobs:
  build-push-deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - name: Log in to registry
        uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - name: Build and push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: |
            ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:${{ github.sha }}
            ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:latest
      - uses: azure/setup-kubectl@v4
        with:
          version: "v1.31.0"
      - name: Configure kubeconfig
        run: |
          mkdir -p "$HOME/.kube"
          echo "${{ secrets.KUBE_CONFIG_DATA }}" | base64 -d > "$HOME/.kube/config"
      - name: Deploy
        run: |
          kubectl set image deployment/my-app \
            web=${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:${{ github.sha }} -n production
          kubectl rollout status deployment/my-app -n production --timeout=120s
```

`kubectl rollout status` sẽ chặn cho đến khi rollout thành công, nên pipeline sẽ báo lỗi rõ ràng
nếu phiên bản mới không bao giờ khỏe mạnh.

---

## 2. GitOps

CI/CD kiểu **push** (ở trên) cấp cho pipeline credential của cluster và pipeline đẩy thay đổi vào.
**GitOps** đảo ngược điều này: một controller *bên trong* cluster liên tục kéo (pull) trạng thái
mong muốn từ git và reconcile cluster cho khớp.

Mô hình GitOps:

- **Git là nguồn sự thật duy nhất.** Trạng thái mong muốn của cluster nằm ở dạng manifest trong repo.
- **Một controller đồng bộ** cluster với git. Nếu ai đó sửa cluster bằng tay, controller phát hiện
  **drift** và đưa nó trở lại đúng như git.
- **Mọi thay đổi là một git commit** — review được, audit được, revert được bằng `git revert`.

Hai công cụ phổ biến nhất:

- **ArgoCD** — một controller kèm web UI trực quan hóa trạng thái sync và diff. Bạn định nghĩa các
  tài nguyên `Application` trỏ tới repo git.
- **Flux** — một tập controller, thuần GitOps, không có UI tích hợp; cấu hình hoàn toàn qua CRD.

Cả hai đều xuất sắc. ArgoCD dễ bắt đầu hơn nhờ có UI.

Một manifest ArgoCD `Application`:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: my-app
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/your-org/your-gitops-repo.git
    targetRevision: main
    path: manifests/production      # thư mục chứa manifest trong repo
  destination:
    server: https://kubernetes.default.svc   # cluster mà ArgoCD đang chạy
    namespace: production
  syncPolicy:
    automated:
      prune: true        # xóa tài nguyên đã bị bỏ khỏi git
      selfHeal: true     # hoàn tác thay đổi thủ công về đúng trạng thái git
    syncOptions:
      - CreateNamespace=true
```

Với `selfHeal: true`, ArgoCD hoàn tác mọi `kubectl edit` thủ công. Với `prune: true`, xóa một
manifest khỏi git sẽ xóa nó khỏi cluster. Đó là sức mạnh *và* kỷ luật của GitOps.

---

## 3. Managed Kubernetes

Tự vận hành control plane (API server, etcd, scheduler, controller-manager) là công việc thật sự:
HA, nâng cấp, xoay vòng chứng chỉ, backup etcd. **Managed Kubernetes** giao việc đó cho nhà cung cấp
cloud.

| Nhà cung cấp | Dịch vụ | Ghi chú |
|--------------|---------|---------|
| AWS | **EKS** | Control plane được quản lý; bạn (hoặc Fargate) quản lý node. Tích hợp sâu với AWS. |
| Google | **GKE** | Trưởng thành nhất; chế độ Autopilot quản lý cả node cho bạn. |
| Azure | **AKS** | Control plane miễn phí; tích hợp chặt với Azure AD / ACR. |

📌 Với cluster managed, nhà cung cấp vận hành và nâng cấp control plane. Bạn vẫn sở hữu workload,
node pool (trừ chế độ "auto" hoàn toàn), và cấu hình.

**Managed hay self-hosted:**

- **Chọn managed** khi bạn muốn tập trung vào ứng dụng, cần control plane HA mà không phải vất vả,
  hoặc muốn load balancer, IAM, storage native của cloud. Đây là lựa chọn mặc định của hầu hết các đội.
- **Chọn self-hosted** (kubeadm, k3s, Talos) cho môi trường on-prem/air-gapped, yêu cầu chủ quyền dữ
  liệu nghiêm ngặt, triển khai edge, hoặc khi cần tùy biến control plane mà nhà cung cấp không cho phép.

---

## 4. Reliability (độ tin cậy)

Ứng dụng production phải sống sót qua lỗi node, nâng cấp, và deploy mà không rớt traffic.

### Nhiều replica + anti-affinity

Chạy **ít nhất 2–3 replica** để mất một Pod (hoặc node) không làm sập ứng dụng. Sau đó trải chúng
qua các node và zone để lỗi một node/zone không thể giết hết:

```yaml
spec:
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone   # hoặc kubernetes.io/hostname
      whenUnsatisfiable: DoNotSchedule
      labelSelector:
        matchLabels:
          app: my-app
```

`topologySpreadConstraints` là cách thay thế hiện đại cho pod anti-affinity — dễ suy luận hơn và
hỗ trợ trải đều qua các zone.

### PodDisruptionBudget (PDB)

PDB giới hạn số Pod được phép down cùng lúc trong các gián đoạn **voluntary** (drain, nâng cấp,
autoscaler thu nhỏ). Nó **không** bảo vệ khỏi gián đoạn involuntary (lỗi phần cứng, OOM kill).

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: my-app
spec:
  minAvailable: 2          # hoặc maxUnavailable: 1
  selector:
    matchLabels:
      app: my-app
```

⚠️ Một PDB có `minAvailable` bằng đúng số replica sẽ **chặn drain vĩnh viễn** — không Pod nào được
evict cả. Luôn chừa khoảng dư (ví dụ `minAvailable: 2` cho 3 replica).

### Graceful shutdown & deploy không downtime

Khi một Pod bị chấm dứt, kubelet:

1. Gỡ Pod khỏi Service Endpoints (để traffic mới ngừng đến) **và** chạy hook `preStop`, gần như
   cùng lúc.
2. Gửi **SIGTERM** tới tiến trình chính của container.
3. Chờ tối đa `terminationGracePeriodSeconds` (mặc định 30s).
4. Gửi **SIGKILL** nếu tiến trình chưa thoát.

Để không downtime, ứng dụng của bạn phải:

- **Xử lý SIGTERM** — ngừng nhận việc mới, hoàn tất các request đang xử lý, rồi thoát.
- Dùng một **`preStop` sleep** để lấp khoảng thời gian ngắn mà Pod vẫn có thể nhận traffic trước
  khi Endpoints kịp lan truyền:

```yaml
lifecycle:
  preStop:
    exec:
      command: ["/bin/sh", "-c", "sleep 5"]
```

- Kết hợp với **readiness probe**, điều này đảm bảo rolling update chỉ chuyển traffic sang các Pod
  thực sự sẵn sàng, và các Pod cũ được drain sạch. Đó chính là ý nghĩa của "deploy không downtime".

---

## 5. Nâng cấp cluster & bảo trì node

Để đưa một node ra khỏi phục vụ an toàn (vá OS, phần cứng, hoặc nâng cấp):

```bash
$ kubectl cordon <node>     # đánh dấu unschedulable — không Pod MỚI nào được đưa vào đây
$ kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
                             # evict các pod hiện có (tôn trọng PDB), lên lịch lại nơi khác
# ... bảo trì ...
$ kubectl uncordon <node>   # đánh dấu schedulable trở lại
```

- `cordon` ngừng lên lịch Pod mới; các Pod hiện có vẫn chạy.
- `drain` vừa cordon **vừa** evict các Pod. Việc evict tôn trọng PodDisruptionBudget, nên một PDB
  cấu hình tốt giữ cho ứng dụng sẵn sàng trong lúc drain.
- Cần `--ignore-daemonsets` vì Pod của DaemonSet không thể lên lịch lại ra khỏi node.

📌 **Version skew:** nâng cấp **control plane trước**, rồi tới node. kubelet có thể chậm hơn API
server tới **3 minor version** (ví dụ API v1.31, kubelet v1.28+), nhưng **không bao giờ vượt lên
trước**. Nâng cấp **từng minor version một** — không thể nhảy từ v1.29 lên v1.31 trực tiếp.

---

## 6. Chi phí & hiệu quả

Kubernetes tính tiền theo node, và node được kích cỡ để vừa với **requests** bạn khai báo. Requests
sai làm lãng phí tiền hoặc gây bất ổn.

- **Right-size requests.** Đặt `requests` dựa trên mức dùng thực tế quan sát được (dùng `kubectl top`
  hoặc Prometheus). Requests quá cao làm kẹt tài nguyên; quá thấp gây CPU throttling và OOM kill.
  Quy tắc tốt: đặt `requests` gần p50–p90 của mức dùng thực, và `limits` (memory) ở mức trần an toàn.
- **Autoscale:**
  - **HPA** scale số *replica* của Pod theo CPU/memory/custom metric.
  - **VPA** khuyến nghị/điều chỉnh *requests* của Pod.
  - **Cluster Autoscaler / Karpenter** thêm và bớt *node* theo nhu cầu của Pod.
- **Multi-tenancy với ResourceQuota.** Cấp cho mỗi đội một namespace và giới hạn tổng mức tiêu thụ:

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: team-quota
  namespace: team-a
spec:
  hard:
    requests.cpu: "10"
    requests.memory: 20Gi
    limits.cpu: "20"
    limits.memory: 40Gi
    pods: "50"
```

Kết hợp với một `LimitRange` để đặt requests/limits mặc định cho mỗi Pod, để người dùng không thể bỏ qua.

---

## 7. Backup & phục hồi thảm họa

Có hai lớp cần backup:

- **etcd** — bộ não của cluster; nó chứa *toàn bộ* trạng thái Kubernetes. Trên cluster tự quản, hãy
  snapshot nó định kỳ:

```bash
$ ETCDCTL_API=3 etcdctl snapshot save snapshot.db \
    --endpoints=https://127.0.0.1:2379 \
    --cacert=/etc/kubernetes/pki/etcd/ca.crt \
    --cert=/etc/kubernetes/pki/etcd/server.crt \
    --key=/etc/kubernetes/pki/etcd/server.key
```

  Trên cluster managed (EKS/GKE/AKS) nhà cung cấp tự backup etcd cho bạn.

- **Velero** — backup các đối tượng Kubernetes **và** dữ liệu PersistentVolume lên object storage
  (S3, GCS). Nó có thể backup cả một namespace hoặc cluster, restore vào cluster mới (migration/DR),
  và chạy theo lịch:

```bash
$ velero backup create prod-daily --include-namespaces production
$ velero restore create --from-backup prod-daily
```

📌 Một bản backup bạn chưa từng restore thì không phải là backup. Hãy test restore thường xuyên.

---

## 8. Checklist production readiness

Trước khi gọi một workload là sẵn sàng cho production:

- [ ] **≥ 2 replica**, trải qua node/zone (`topologySpreadConstraints`).
- [ ] **PodDisruptionBudget** có khoảng dư (không chặn drain).
- [ ] **`requests` và `limits`** tài nguyên đặt theo mức dùng thực.
- [ ] **Liveness, readiness, (và startup) probe** được cấu hình.
- [ ] **Graceful shutdown**: xử lý SIGTERM + `preStop` + `terminationGracePeriodSeconds` hợp lý.
- [ ] Chiến lược **rolling update** được chỉnh (`maxUnavailable` / `maxSurge`).
- [ ] **HPA** (hoặc kế hoạch scale thủ công) cho tải dự kiến.
- [ ] **Image ghim theo digest/SHA**, kéo từ registry riêng; không dùng `:latest`.
- [ ] Pipeline **CI/CD hoặc GitOps** — không `kubectl apply` thủ công lên prod.
- [ ] **Secret** được quản lý đúng cách (sealed-secrets / external secrets, không commit vào git).
- [ ] **Monitoring & alerting** (Prometheus/Grafana) và log tập trung.
- [ ] **NetworkPolicy** hạn chế traffic; RBAC theo nguyên tắc tối thiểu quyền.
- [ ] **Backup** (etcd + Velero) với một bản restore **đã được test**.
- [ ] **Runbook** cho on-call: cách rollback, drain, và restore.

---

## 🧪 Lab 1 — PDB được tôn trọng khi drain node

Cần một cluster nhiều node (`kind create cluster --config` có worker, hoặc cluster cloud).

```bash
$ kubectl apply -f manifests/labs/09-pdb.yaml
$ kubectl get pods -o wide -l app=pdb-demo      # để ý chúng nằm ở node nào

# Chọn một node đang chứa pod pdb-demo:
$ kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
```

Quan sát điều xảy ra: drain evict các Pod **từng cái một**, luôn giữ `minAvailable: 2` còn sống.
Nếu evict Pod tiếp theo sẽ tụt xuống dưới 2, drain sẽ **chờ** (bạn sẽ thấy "Cannot evict pod as it
would violate the pod's disruption budget"). Trong lúc đó các Pod mới được lên lịch sang node khác.

```bash
$ kubectl get pods -l app=pdb-demo -w     # ở terminal khác, xem quá trình diễn ra
$ kubectl uncordon <node>                  # khôi phục node khi xong
```

📌 Bạn vừa chứng kiến PDB đảm bảo tính sẵn sàng trong một gián đoạn voluntary.

---

## 🧪 Lab 2 — CI workflow + ArgoCD app

**Phần A — Pipeline CI.** Trong repo bất kỳ có `Dockerfile`, đặt workflow tham chiếu vào
`.github/workflows/deploy.yaml`:

```bash
$ mkdir -p .github/workflows
$ cp manifests/labs/09-github-actions.yaml .github/workflows/deploy.yaml
```

Sửa `IMAGE_NAME` và bước deploy cho khớp ứng dụng của bạn, thêm secret `KUBE_CONFIG_DATA` trong
GitHub → Settings → Secrets, rồi `git push` lên `main` và xem tab Actions build, push, và deploy.

**Phần B — ArgoCD (tùy chọn).** Cài ArgoCD và trỏ một `Application` vào các manifest của khóa học:

```bash
$ kubectl create namespace argocd
$ kubectl apply -n argocd \
    -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml

# Tạo một Application (sửa repoURL/path thành fork của bạn cho các manifest này):
$ kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: course-app
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/your-org/k8s-course.git
    targetRevision: main
    path: manifests/labs
  destination:
    server: https://kubernetes.default.svc
    namespace: default
  syncPolicy:
    automated: { prune: true, selfHeal: true }
EOF

$ kubectl -n argocd get applications
```

Mở UI ArgoCD (`kubectl -n argocd port-forward svc/argocd-server 8080:443`) và xem nó đồng bộ cluster
với git. Thử `kubectl delete` một tài nguyên đã sync — `selfHeal` sẽ tạo lại nó.

---

## Tóm tắt

- **CI/CD** ship code tự động: build → push (gắn SHA) → deploy.
- **GitOps** biến git thành nguồn sự thật; ArgoCD/Flux reconcile cluster theo nó.
- Cluster **managed** (EKS/GKE/AKS) loại bỏ vất vả control plane; self-host cho on-prem/edge.
- **Reliability** = replica + trải node/zone + **PDB** + graceful shutdown + probe.
- **Drain/cordon/uncordon** di chuyển Pod an toàn; tôn trọng **version skew** (control plane trước, từng minor một).
- **Right-size** requests, **autoscale** (HPA/VPA/Cluster Autoscaler), cô lập bằng **ResourceQuota**.
- **Backup** etcd + Velero, và **test restore**.

## Tự kiểm tra

1. Vì sao tag image theo git SHA thay vì `:latest`?
2. Khác biệt giữa CI/CD kiểu push và GitOps là gì?
3. `selfHeal: true` trong một ArgoCD `Application` làm gì?
4. PDB bảo vệ khỏi loại gián đoạn nào — và *không* bảo vệ khỏi loại nào?
5. Vì sao một PDB cấu hình sai có thể chặn drain node vĩnh viễn?
6. Sắp xếp thứ tự nâng cấp cluster: node, control plane. Version skew tối đa của kubelet là bao nhiêu?
7. `preStop` sleep + xử lý SIGTERM đạt được hai điều gì trong một rolling update?
8. Vì sao "một bản backup bạn chưa từng restore" thực chất không phải là backup?

---

➡️ Tiếp theo: [10 — Dự án Fullstack](../10-fullstack-project/README.md)
