# Module 05 — Workload

## Mục tiêu

Sau module này bạn sẽ:

- Chạy **tác vụ batch** có điểm kết thúc bằng **Job** (completions, parallelism, `backoffLimit`).
- Lập lịch công việc định kỳ với **CronJob** và hiểu cú pháp cron cùng chính sách chạy đồng thời.
- Chạy **một pod trên mỗi node** bằng **DaemonSet** cho agent và bộ thu log.
- Dùng **init container** để chuẩn bị Pod trước khi app khởi động.
- Áp dụng mẫu **sidecar**, gồm cả **native sidecar** (init container có `restartPolicy: Always`).
- Giải thích cách **`restartPolicy`** hoạt động khác nhau giữa các loại workload.

---

## 1. Job — chạy đến khi hoàn thành

Một **Deployment** giữ pod chạy mãi mãi. Một **Job** thì ngược lại: nó chạy pod **cho đến khi tác vụ thành công** rồi dừng. Hãy nghĩ đến công việc batch — di trú dữ liệu, sao lưu, một báo cáo chạy một lần.

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: pi
spec:
  completions: 4          # cần 4 lần pod chạy thành công
  parallelism: 2          # chạy tối đa 2 pod cùng lúc
  backoffLimit: 4         # thử lại pod lỗi tối đa 4 lần, sau đó Job bị coi là thất bại
  activeDeadlineSeconds: 120   # giới hạn thời gian thực (wall-clock) cho cả Job
  template:
    spec:
      restartPolicy: Never       # Job dùng Never hoặc OnFailure — không bao giờ Always
      containers:
        - name: pi
          image: perl:5.40
          command: ["perl", "-Mbignum=bpi", "-wle", "print bpi(2000)"]
```

Các tham số quan trọng:

- **`completions`** — bao nhiêu pod phải **thành công** thì Job mới hoàn thành. Mặc định `1`.
- **`parallelism`** — bao nhiêu pod chạy **cùng lúc**. Với `completions: 4, parallelism: 2` Job chạy hai đợt, mỗi đợt hai pod.
- **`backoffLimit`** — số lần **thử lại** trên các pod lỗi trước khi cả Job bị đánh dấu `Failed`. Mặc định `6`. Thử lại theo back-off tăng dần (10s, 20s, 40s…).
- **`activeDeadlineSeconds`** — trần thời gian thực. Khi vượt quá, mọi pod bị dừng và Job thất bại, **bất kể** `backoffLimit`.
- **`restartPolicy`** — phải là `Never` hoặc `OnFailure`. `OnFailure` khởi động lại **container tại chỗ**; `Never` tạo **pod mới** khi lỗi (dễ xem log của từng lần thử hơn).

📌 Pod "thành công" nghĩa là container của nó **thoát với mã 0**. Job quan tâm đến exit code, không phải liveness probe.

```bash
kubectl apply -f job.yaml
kubectl get jobs
kubectl get pods --selector=job-name=pi
kubectl logs job/pi            # log từ một trong các pod của Job
kubectl delete job pi          # xóa Job sẽ dọn luôn các pod của nó
```

⚠️ Job đã hoàn thành và pod của nó **vẫn còn lại** để bạn đọc log. Hãy dọn thủ công, hoặc đặt **`ttlSecondsAfterFinished`** để tự xóa Job sau N giây kể từ khi kết thúc.

---

## 2. CronJob — Job theo lịch

Một **CronJob** tạo ra Job theo **lịch thời gian** — giống `cron` của Linux, nhưng cho cả cluster.

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-backup
spec:
  schedule: "0 2 * * *"          # 02:00 mỗi ngày
  concurrencyPolicy: Forbid
  startingDeadlineSeconds: 60
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      backoffLimit: 2
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: backup
              image: busybox:1.36
              command: ["/bin/sh", "-c", "echo dang sao luu...; sleep 5"]
```

**Cú pháp cron** — năm trường, từ phút đến thứ trong tuần:

```
┌───────────── phút          (0 - 59)
│ ┌───────────── giờ         (0 - 23)
│ │ ┌───────────── ngày trong tháng (1 - 31)
│ │ │ ┌───────────── tháng   (1 - 12)
│ │ │ │ ┌───────────── thứ trong tuần (0 - 6, CN=0)
│ │ │ │ │
* * * * *
```

Ví dụ: `* * * * *` = mỗi phút · `*/5 * * * *` = mỗi 5 phút · `0 0 * * 0` = 0h mỗi Chủ nhật.

Các trường quan trọng:

- **`concurrencyPolicy`** — làm gì nếu lần chạy trước còn đang chạy khi lần kế tiếp đến hạn:
  - `Allow` (mặc định) — chạy song song.
  - `Forbid` — bỏ qua lần chạy mới.
  - `Replace` — dừng lần cũ và bắt đầu lần mới.
- **`startingDeadlineSeconds`** — nếu controller bỏ lỡ thời điểm đã lên lịch (ví dụ nó vừa bị down), chỉ khởi động Job nếu trễ ít hơn số giây này; nếu không thì bỏ qua lần đó.
- **`successfulJobsHistoryLimit`** / **`failedJobsHistoryLimit`** — giữ lại bao nhiêu Job đã kết thúc để kiểm tra. Mặc định: `3` và `1`.
- **`suspend: true`** — tạm dừng lịch mà không xóa CronJob.

📌 Controller của CronJob chỉ kiểm tra lịch khoảng mỗi ~10 giây và không phải bộ lập lịch thời gian thực chính xác tuyệt đối. `startingDeadlineSeconds` bảo vệ bạn khỏi việc hàng loạt lần chạy bị lỡ cùng nổ ra một lúc.

Manifest tái sử dụng: [`manifests/labs/05-cronjob.yaml`](../../manifests/labs/05-cronjob.yaml).

---

## 3. DaemonSet — một pod trên mỗi node

Một **DaemonSet** đảm bảo **đúng một bản sao pod chạy trên mỗi node** (hoặc mỗi node khớp selector). Khi một node tham gia cluster, controller của DaemonSet tự động lên lịch pod của nó ở đó; khi node rời đi, pod đó được thu dọn.

Dùng điển hình: **bộ thu log** (Fluent Bit), **agent giám sát node** (node-exporter), daemon **mạng/CNI** và **lưu trữ** — bất cứ thứ gì phải chạy **trên mọi máy**.

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: node-logger
spec:
  selector:
    matchLabels:
      app: node-logger
  template:
    metadata:
      labels:
        app: node-logger
    spec:
      tolerations:                       # để pod cũng chạy được trên node control-plane
        - key: node-role.kubernetes.io/control-plane
          operator: Exists
          effect: NoSchedule
      containers:
        - name: logger
          image: busybox:1.36
          command: ["/bin/sh", "-c", "while true; do echo tick; sleep 30; done"]
```

- DaemonSet **không có** trường `replicas` — số node *chính là* số bản sao.
- Dùng **`nodeSelector`** hoặc **affinity** trong pod template để chỉ chạy trên một tập node (ví dụ chỉ node GPU).
- Thêm **`tolerations`** để chạy trên node bị taint (node control-plane mặc định bị taint).
- `updateStrategy: RollingUpdate` (mặc định) thay pod theo từng node khi bạn đổi template.

📌 Controller của DaemonSet phản ứng với sự kiện node. Thêm một node → một pod tự xuất hiện ở đó, không cần lệnh scale nào.

Manifest tái sử dụng: [`manifests/labs/05-daemonset.yaml`](../../manifests/labs/05-daemonset.yaml).

```bash
kubectl apply -f manifests/labs/05-daemonset.yaml
kubectl get daemonset node-logger
kubectl get pods -o wide --selector=app=node-logger   # một pod mỗi node
```

---

## 4. Init container — chạy trước app

Một Pod có thể khai báo **init container** chạy **đến khi hoàn thành, theo thứ tự, trước khi** bất kỳ app container nào khởi động. Nếu một init container thất bại, kubelet khởi động lại nó (theo `restartPolicy` của Pod); các app container không khởi động cho đến khi **tất cả** init container thành công.

Dùng phổ biến: **chờ một dependency** (một database hay Service có thể kết nối được), **chạy migration schema**, **tải config hoặc clone repo** vào một volume dùng chung.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: app-with-init
spec:
  initContainers:
    - name: wait-for-db
      image: busybox:1.36
      command:
        - /bin/sh
        - -c
        - 'until nc -z db 5432; do echo dang cho db; sleep 2; done'
  containers:
    - name: app
      image: nginx:1.27
```

- Init container chạy **tuần tự** theo thứ tự liệt kê; mỗi cái phải thoát 0 trước khi cái kế tiếp bắt đầu.
- Chúng có thể dùng **image và công cụ khác** với app (ví dụ image `git` hay `psql`) — tiện cho việc chuẩn bị mà bạn không muốn đưa vào image chính.
- Chúng chia sẻ **volume và network** của Pod, nên có thể chuẩn bị một volume để app đọc sau đó.

📌 Init container dành cho **thiết lập một lần**. Nếu bạn cần thứ gì đó chạy **song song** với app suốt vòng đời Pod, đó là **sidecar** (phần kế tiếp).

---

## 5. Sidecar container

### Mẫu nhiều container cổ điển

Một Pod có thể chạy **nhiều container** cùng chia sẻ network và volume. Một **sidecar** là container phụ trợ bên cạnh app chính: một **logging sidecar** đọc và gửi file log của app, một **proxy sidecar** (Envoy trong service mesh), một bộ reload config, v.v.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: app-with-sidecar
spec:
  containers:
    - name: app
      image: busybox:1.36
      command: ["/bin/sh", "-c", "i=0; while true; do echo \"log line $i\" >> /var/log/app/app.log; i=$((i+1)); sleep 2; done"]
      volumeMounts:
        - name: logs
          mountPath: /var/log/app
    - name: log-shipper                # sidecar: đọc cùng file và in ra
      image: busybox:1.36
      command: ["/bin/sh", "-c", "tail -F /var/log/app/app.log"]
      volumeMounts:
        - name: logs
          mountPath: /var/log/app
  volumes:
    - name: logs
      emptyDir: {}
```

⚠️ Với Pod nhiều container thông thường, mọi container là **ngang hàng**. Trong một **Job**, một sidecar thường không bao giờ thoát sẽ giữ pod của Job "đang chạy" mãi mãi, nên Job không bao giờ hoàn thành. **Native sidecar** bên dưới giải quyết đúng vấn đề này.

### Native sidecar (ổn định từ v1.29+)

Một **native sidecar** được khai báo như một **init container có `restartPolicy: Always`**. Điều này cho bạn cả hai điều tốt nhất:

- Nó **khởi động trước** các app container chính (như init container) và chắc chắn sẵn sàng trước.
- Nó **tiếp tục chạy** song song với app suốt vòng đời Pod (như sidecar).
- Nó **không chặn việc hoàn thành Job** — Job xong khi các container chính thoát, rồi native sidecar tự động bị dừng.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: app-native-sidecar
spec:
  initContainers:
    - name: log-shipper
      image: busybox:1.36
      restartPolicy: Always          # <-- điều này biến nó thành native sidecar
      command: ["/bin/sh", "-c", "tail -F /var/log/app/app.log 2>/dev/null || sleep 999999"]
      volumeMounts:
        - name: logs
          mountPath: /var/log/app
  containers:
    - name: app
      image: busybox:1.36
      command: ["/bin/sh", "-c", "i=0; while true; do echo \"line $i\" >> /var/log/app/app.log; i=$((i+1)); sleep 2; done"]
      volumeMounts:
        - name: logs
          mountPath: /var/log/app
  volumes:
    - name: logs
      emptyDir: {}
```

📌 Quy tắc ngón tay cái: sidecar phải sẵn sàng **trước và trong** khi app chạy, hoặc sidecar **bên trong một Job** → dùng **native sidecar** (init container có `restartPolicy: Always`). Sidecar ngang hàng thông thường vẫn ổn cho Deployment chạy dài đơn giản.

---

## 6. `restartPolicy` giữa các workload

`restartPolicy` được đặt trên **Pod** và quyết định kubelet làm gì khi một **container thoát**:

| Giá trị | Hành vi |
|---------|---------|
| `Always` | Khởi động lại container mỗi khi nó thoát (thành công hay lỗi). **Mặc định**, và là giá trị duy nhất được phép cho Deployment/DaemonSet/StatefulSet. |
| `OnFailure` | Chỉ khởi động lại nếu thoát khác 0. Phổ biến cho **Job**. |
| `Never` | Không bao giờ khởi động lại; khi lỗi thì pod kết thúc. Phổ biến cho **Job** mà bạn muốn kiểm tra từng lần thử. |

- Pod của **Deployment / DaemonSet / StatefulSet** → thực chất luôn là `Always` (dịch vụ chạy dài).
- Pod của **Job / CronJob** → `Never` hoặc `OnFailure` (chúng sinh ra để kết thúc).
- **Native sidecar** ghi đè chính sách của Pod theo từng container bằng `restartPolicy: Always` trên init container.

⚠️ Một pod kẹt khi khởi động lại container lỗi liên tục sẽ hiện **`CrashLoopBackOff`** — kubelet chờ tăng dần giữa các lần khởi động lại. Đó là `restartPolicy: Always` đang làm việc trên một container hỏng.

---

## 🧪 Lab 1 — CronJob mỗi phút, kiểm tra lịch sử Job

```bash
# 1. Tạo CronJob (chạy mỗi phút)
kubectl apply -f manifests/labs/05-cronjob.yaml

# 2. Xem CronJob — cột LAST SCHEDULE có giá trị sau khoảng 1 phút
kubectl get cronjob hello-cron

# 3. Theo dõi Job được tạo, mỗi phút một cái
kubectl get jobs --watch
#    Nhấn Ctrl+C sau khi thấy 2-3 cái xuất hiện (hello-cron-28xxxxxxx)

# 4. Kiểm tra lịch sử Job mà CronJob giữ lại
kubectl get jobs --selector=app=hello-cron

# 5. Đọc output của lần chạy gần nhất
kubectl logs job/$(kubectl get jobs --selector=app=hello-cron \
  --sort-by=.metadata.creationTimestamp -o jsonpath='{.items[-1:].metadata.name}')

# 6. Xác nhận lịch sử bị giới hạn bởi successfulJobsHistoryLimit (3)
#    Sau vài phút, không quá 3 Job thành công còn lại
kubectl get jobs --selector=app=hello-cron

# 7. Dọn dẹp
kubectl delete -f manifests/labs/05-cronjob.yaml
```

**Cần quan sát:** một Job (và pod) mới xuất hiện mỗi phút; các cái cũ bị cắt bớt khi vượt `successfulJobsHistoryLimit: 3`. `concurrencyPolicy: Forbid` nghĩa là một lần chạy chậm sẽ khiến lần chạy phút kế tiếp bị **bỏ qua**, không xếp chồng.

---

## 🧪 Lab 2 — Init container chờ một Service + logging sidecar

```bash
# 1. Tạo Pod. Init container chặn cho đến khi Service "db" tồn tại.
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: web-with-init
  labels:
    app: web-with-init
spec:
  initContainers:
    - name: wait-for-db
      image: busybox:1.36
      command: ["/bin/sh", "-c", "until nc -z db 5432; do echo dang cho db; sleep 2; done; echo db da san sang"]
  containers:
    - name: app
      image: busybox:1.36
      command: ["/bin/sh", "-c", "i=0; while true; do echo \"request $i\" >> /var/log/app/app.log; i=$((i+1)); sleep 2; done"]
      volumeMounts:
        - {name: logs, mountPath: /var/log/app}
    - name: log-sidecar
      image: busybox:1.36
      command: ["/bin/sh", "-c", "tail -F /var/log/app/app.log"]
      volumeMounts:
        - {name: logs, mountPath: /var/log/app}
  volumes:
    - name: logs
      emptyDir: {}
EOF

# 2. Pod kẹt ở trạng thái Init — init container đang chờ "db"
kubectl get pod web-with-init
kubectl logs web-with-init -c wait-for-db     # "dang cho db" lặp lại

# 3. Tạo Service mà init container đang chờ
kubectl create service clusterip db --tcp=5432:5432

# 4. Trong vài giây init container thành công và app khởi động
kubectl get pod web-with-init                 # bây giờ là Running

# 5. Đọc log của app qua logging sidecar
kubectl logs web-with-init -c log-sidecar     # "request 0", "request 1", ...

# 6. Dọn dẹp
kubectl delete pod web-with-init
kubectl delete service db
```

**Cần quan sát:** Pod ở trạng thái `Init:0/1` cho đến khi Service `db` phân giải được. Khi init container thoát 0, cả container `app` và `log-sidecar` khởi động và chia sẻ volume `logs` — sidecar phát trực tiếp những gì app ghi ra.

---

## Tóm tắt

- **Job** — chạy pod đến khi đủ `completions` thành công; điều chỉnh `parallelism`, `backoffLimit`, `activeDeadlineSeconds`; `restartPolicy` là `Never`/`OnFailure`.
- **CronJob** — tạo Job theo `schedule` kiểu cron; kiểm soát chồng lấp bằng `concurrencyPolicy` và lịch sử bằng `*JobsHistoryLimit`.
- **DaemonSet** — một pod trên mỗi node, tự lên lịch vào node mới; dành cho agent và bộ thu log.
- **Init container** — chạy một lần, theo thứ tự, trước app; để chờ dependency hoặc chạy migration.
- **Sidecar** — container phụ trợ chia sẻ Pod; dùng **native sidecar** (init container `restartPolicy: Always`) khi nó phải khởi động trước hoặc sống bên trong một Job.
- **`restartPolicy`** khác nhau theo workload: dịch vụ dùng `Always`, Job dùng `Never`/`OnFailure`.

## Tự kiểm tra

1. Một Job có `completions: 6, parallelism: 3`. Bao nhiêu pod chạy cùng lúc, và bao nhiêu phải thành công?
2. `concurrencyPolicy: Forbid` làm gì khi một lần chạy theo lịch chồng lên lần trước?
3. Vì sao DaemonSet không có trường `replicas`?
4. App của bạn phải chờ một migration xong trước khi khởi động. Init container hay sidecar?
5. Vì sao một sidecar thường (không phải native) làm hỏng một Job, và native sidecar sửa điều đó thế nào?

➡️ Tiếp theo: [06 — Giám sát](../06-observability/README.md)
