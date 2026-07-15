# Module 05 — Workloads

## Learning objectives

By the end of this module you will:

- Run **batch tasks** that finish, using **Jobs** (completions, parallelism, `backoffLimit`).
- Schedule recurring work with **CronJobs** and understand cron syntax and concurrency.
- Run **one pod per node** with a **DaemonSet** for agents and log collectors.
- Use **init containers** to prepare a Pod before the app starts.
- Apply the **sidecar** pattern, including the **native sidecar** (a `restartPolicy: Always` init container).
- Explain how **`restartPolicy`** behaves across the different workload types.

---

## 1. Jobs — run to completion

A **Deployment** keeps pods running forever. A **Job** is the opposite: it runs a pod **until the task succeeds**, then stops. Think of batch work — a data migration, a backup, a one-off report.

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: pi
spec:
  completions: 4          # we want 4 successful pod runs
  parallelism: 2          # run at most 2 at a time
  backoffLimit: 4         # retry a failed pod up to 4 times, then mark the Job failed
  activeDeadlineSeconds: 120   # hard wall-clock limit for the whole Job
  template:
    spec:
      restartPolicy: Never       # Jobs use Never or OnFailure — never Always
      containers:
        - name: pi
          image: perl:5.40
          command: ["perl", "-Mbignum=bpi", "-wle", "print bpi(2000)"]
```

Key knobs:

- **`completions`** — how many pods must **succeed** for the Job to be complete. Default `1`.
- **`parallelism`** — how many pods run **at the same time**. With `completions: 4, parallelism: 2` the Job runs two waves of two.
- **`backoffLimit`** — how many **retries** across failed pods before the whole Job is marked `Failed`. Default `6`. Retries use exponential back-off (10s, 20s, 40s…).
- **`activeDeadlineSeconds`** — a wall-clock cap. When it trips, all pods are terminated and the Job fails, **regardless** of `backoffLimit`.
- **`restartPolicy`** — must be `Never` or `OnFailure`. `OnFailure` restarts the **container in place**; `Never` starts a **fresh pod** on failure (easier to inspect logs of each attempt).

📌 A "successful" pod means its container **exited 0**. Jobs are about exit codes, not liveness probes.

```bash
kubectl apply -f job.yaml
kubectl get jobs
kubectl get pods --selector=job-name=pi
kubectl logs job/pi            # logs from one of the Job's pods
kubectl delete job pi          # deleting the Job cleans up its pods
```

⚠️ Completed Jobs and their pods **stick around** so you can read logs. Clean them up, or set **`ttlSecondsAfterFinished`** to auto-delete a Job N seconds after it finishes.

---

## 2. CronJobs — scheduled Jobs

A **CronJob** creates a Job on a **time schedule** — like Linux `cron`, but for the cluster.

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-backup
spec:
  schedule: "0 2 * * *"          # 02:00 every day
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
              command: ["/bin/sh", "-c", "echo backing up...; sleep 5"]
```

**Cron syntax** — five fields, minute to weekday:

```
┌───────────── minute        (0 - 59)
│ ┌───────────── hour        (0 - 23)
│ │ ┌───────────── day-of-month (1 - 31)
│ │ │ ┌───────────── month     (1 - 12)
│ │ │ │ ┌───────────── day-of-week (0 - 6, Sun=0)
│ │ │ │ │
* * * * *
```

Examples: `* * * * *` = every minute · `*/5 * * * *` = every 5 minutes · `0 0 * * 0` = midnight every Sunday.

Important fields:

- **`concurrencyPolicy`** — what to do if the previous run is still going when the next is due:
  - `Allow` (default) — run them concurrently.
  - `Forbid` — skip the new run.
  - `Replace` — kill the old run and start the new one.
- **`startingDeadlineSeconds`** — if the controller misses the scheduled time (e.g. it was down), only start the Job if it's less than this many seconds late; otherwise skip that occurrence.
- **`successfulJobsHistoryLimit`** / **`failedJobsHistoryLimit`** — how many finished Jobs to keep for inspection. Defaults: `3` and `1`.
- **`suspend: true`** — pause the schedule without deleting the CronJob.

📌 The CronJob controller only checks the schedule roughly every ~10 seconds and is not a hard real-time scheduler. `startingDeadlineSeconds` protects you from a flood of missed runs firing at once.

Reusable manifest: [`manifests/labs/05-cronjob.yaml`](../../manifests/labs/05-cronjob.yaml).

---

## 3. DaemonSets — one pod per node

A **DaemonSet** ensures **exactly one copy of a pod runs on every node** (or every node matching a selector). When a node joins the cluster, the DaemonSet controller automatically schedules its pod there; when a node leaves, that pod is garbage-collected.

Typical uses: **log collectors** (Fluent Bit), **node monitoring agents** (node-exporter), **networking/CNI** and **storage** daemons — anything that must run **on every machine**.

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
      tolerations:                       # so it also lands on control-plane nodes
        - key: node-role.kubernetes.io/control-plane
          operator: Exists
          effect: NoSchedule
      containers:
        - name: logger
          image: busybox:1.36
          command: ["/bin/sh", "-c", "while true; do echo tick; sleep 30; done"]
```

- A DaemonSet has **no `replicas`** field — the node count *is* the replica count.
- Use **`nodeSelector`** or **affinity** in the pod template to run on a subset of nodes (e.g. only GPU nodes).
- Add **`tolerations`** to run on tainted nodes (control-plane nodes are tainted by default).
- `updateStrategy: RollingUpdate` (default) replaces pods node-by-node when you change the template.

📌 The DaemonSet controller reacts to node events. Add a node → a pod appears there automatically, no scaling command needed.

Reusable manifest: [`manifests/labs/05-daemonset.yaml`](../../manifests/labs/05-daemonset.yaml).

```bash
kubectl apply -f manifests/labs/05-daemonset.yaml
kubectl get daemonset node-logger
kubectl get pods -o wide --selector=app=node-logger   # one per node
```

---

## 4. Init containers — run before the app

A Pod can declare **init containers** that run **to completion, in order, before** any app container starts. If an init container fails, the kubelet restarts it (subject to the Pod's `restartPolicy`); the app containers do not start until **all** init containers have succeeded.

Common uses: **wait for a dependency** (a database or Service to be reachable), **run a schema migration**, **fetch config or clone a repo** into a shared volume.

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
        - 'until nc -z db 5432; do echo waiting for db; sleep 2; done'
  containers:
    - name: app
      image: nginx:1.27
```

- Init containers run **sequentially** in the order listed; each must exit 0 before the next starts.
- They can have **different images and tools** than the app (e.g. a `git` or `psql` image) — handy for setup work you don't want in the main image.
- They share the Pod's **volumes and network**, so they can prepare a volume the app then reads.

📌 Init containers are for **one-shot setup**. If you need something running **alongside** the app for the Pod's whole life, that's a **sidecar** (next section).

---

## 5. Sidecar containers

### The classic multi-container pattern

A Pod can run **multiple containers** that share the same network and volumes. A **sidecar** is a helper container next to the main app: a **logging sidecar** that tails and ships the app's log file, a **proxy sidecar** (Envoy in a service mesh), a config-reloader, etc.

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
    - name: log-shipper                # sidecar: reads the same file and prints it
      image: busybox:1.36
      command: ["/bin/sh", "-c", "tail -F /var/log/app/app.log"]
      volumeMounts:
        - name: logs
          mountPath: /var/log/app
  volumes:
    - name: logs
      emptyDir: {}
```

⚠️ With plain multi-container Pods, all containers are **peers**. In a **Job**, an ordinary sidecar that never exits keeps the Job pod "running" forever, so the Job never completes. The **native sidecar** below fixes exactly this.

### Native sidecars (stable in v1.29+)

A **native sidecar** is declared as an **init container with `restartPolicy: Always`**. This gives you the best of both:

- It **starts before** the main app containers (like an init container) and is guaranteed ready first.
- It **keeps running** alongside the app for the Pod's lifetime (like a sidecar).
- It **does not block Job completion** — the Job is done when the main containers exit, and native sidecars are then terminated automatically.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: app-native-sidecar
spec:
  initContainers:
    - name: log-shipper
      image: busybox:1.36
      restartPolicy: Always          # <-- this makes it a native sidecar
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

📌 Rule of thumb: sidecar that must be up **before and during** the app, or a sidecar **inside a Job** → use a **native sidecar** (`restartPolicy: Always` init container). Plain peer sidecars are still fine for simple long-running Deployments.

---

## 6. `restartPolicy` across workloads

`restartPolicy` is set on the **Pod** and governs what the kubelet does when a **container exits**:

| Value | Behavior |
|-------|----------|
| `Always` | Restart the container whenever it exits (success or failure). **Default**, and the only allowed value for Deployments/DaemonSets/StatefulSets. |
| `OnFailure` | Restart only if it exits non-zero. Common for **Jobs**. |
| `Never` | Never restart; on failure the pod ends. Common for **Jobs** you want to inspect per attempt. |

- **Deployment / DaemonSet / StatefulSet** pods → effectively always `Always` (long-running services).
- **Job / CronJob** pods → `Never` or `OnFailure` (they are meant to finish).
- **Native sidecars** override the Pod policy per-container with `restartPolicy: Always` on the init container.

⚠️ A pod stuck restarting a failing container shows **`CrashLoopBackOff`** — the kubelet backs off exponentially between restarts. That's `restartPolicy: Always` doing its job on a broken container.

---

## 🧪 Lab 1 — CronJob every minute, inspect Job history

```bash
# 1. Create the CronJob (runs every minute)
kubectl apply -f manifests/labs/05-cronjob.yaml

# 2. Look at the CronJob — note LAST SCHEDULE fills in after ~1 minute
kubectl get cronjob hello-cron

# 3. Watch Jobs get created, one per minute
kubectl get jobs --watch
#    Press Ctrl+C after you see 2-3 appear (hello-cron-28xxxxxxx)

# 4. Inspect the Job history the CronJob keeps
kubectl get jobs --selector=app=hello-cron

# 5. Read the output of the most recent run
kubectl logs job/$(kubectl get jobs --selector=app=hello-cron \
  --sort-by=.metadata.creationTimestamp -o jsonpath='{.items[-1:].metadata.name}')

# 6. Confirm history is capped at successfulJobsHistoryLimit (3)
#    After several minutes, no more than 3 successful Jobs remain
kubectl get jobs --selector=app=hello-cron

# 7. Clean up
kubectl delete -f manifests/labs/05-cronjob.yaml
```

**What to observe:** a new Job (and pod) appears every minute; old ones are pruned once you exceed `successfulJobsHistoryLimit: 3`. `concurrencyPolicy: Forbid` means a slow run would cause the next minute's run to be **skipped**, not stacked.

---

## 🧪 Lab 2 — Init container that waits for a Service + logging sidecar

```bash
# 1. Create the Pod. The init container blocks until the "db" Service exists.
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
      command: ["/bin/sh", "-c", "until nc -z db 5432; do echo waiting for db; sleep 2; done; echo db is up"]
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

# 2. The Pod is stuck in Init — the init container is waiting for "db"
kubectl get pod web-with-init
kubectl logs web-with-init -c wait-for-db     # "waiting for db" repeated

# 3. Create the Service the init container is waiting on
kubectl create service clusterip db --tcp=5432:5432

# 4. Within a few seconds the init container succeeds and the app starts
kubectl get pod web-with-init                 # now Running

# 5. Read the app's logs through the logging sidecar
kubectl logs web-with-init -c log-sidecar     # "request 0", "request 1", ...

# 6. Clean up
kubectl delete pod web-with-init
kubectl delete service db
```

**What to observe:** the Pod stays in `Init:0/1` until the `db` Service resolves. Once the init container exits 0, both the `app` and `log-sidecar` containers start and share the `logs` volume — the sidecar streams what the app writes.

---

## Recap

- **Job** — runs pods until `completions` succeed; tune `parallelism`, `backoffLimit`, `activeDeadlineSeconds`; `restartPolicy` is `Never`/`OnFailure`.
- **CronJob** — creates Jobs on a cron `schedule`; control overlap with `concurrencyPolicy` and history with `*JobsHistoryLimit`.
- **DaemonSet** — one pod per node, auto-scheduled onto new nodes; for agents and log collectors.
- **Init containers** — run once, in order, before the app; for waiting on dependencies or migrations.
- **Sidecars** — helper containers sharing the Pod; use **native sidecars** (`restartPolicy: Always` init container) when they must start first or live inside a Job.
- **`restartPolicy`** differs by workload: services use `Always`, Jobs use `Never`/`OnFailure`.

## Self-check

1. A Job has `completions: 6, parallelism: 3`. How many pods run at once, and how many must succeed?
2. What does `concurrencyPolicy: Forbid` do when a scheduled run overlaps the previous one?
3. Why does a DaemonSet have no `replicas` field?
4. Your app must wait for a migration to finish before starting. Init container or sidecar?
5. Why does an ordinary (non-native) sidecar break a Job, and how does a native sidecar fix it?

➡️ Next: [06 — Observability](../06-observability/README.md)
