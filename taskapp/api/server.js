// Minimal Task API — Express + PostgreSQL + Redis.
// Reference backend for the fullstack capstone. Reads config from env (injected by ConfigMap/Secret).
const express = require("express");
const { Pool } = require("pg");
const { createClient } = require("redis");

const app = express();
app.use(express.json());

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});

const redis = createClient({
  url: `redis://${process.env.REDIS_HOST}:${process.env.REDIS_PORT || 6379}`,
});
redis.on("error", (e) => console.error("redis error", e.message));

// --- Schema bootstrap (idempotent). In production use a migration tool. ---
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tasks (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      done BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}

// --- Health endpoints used by Kubernetes probes ---
app.get("/healthz/live", (_req, res) => res.json({ status: "ok" }));
app.get("/healthz/ready", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ready" });
  } catch {
    res.status(503).json({ status: "not-ready" });
  }
});

// --- API: list tasks (cached in Redis for 10s) ---
app.get("/api/tasks", async (_req, res) => {
  try {
    const cached = await redis.get("tasks");
    if (cached) return res.json({ source: "cache", tasks: JSON.parse(cached) });
    const { rows } = await pool.query("SELECT * FROM tasks ORDER BY id DESC");
    await redis.setEx("tasks", 10, JSON.stringify(rows));
    res.json({ source: "db", tasks: rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- API: create a task ---
app.post("/api/tasks", async (req, res) => {
  const { title } = req.body || {};
  if (!title) return res.status(400).json({ error: "title required" });
  try {
    const { rows } = await pool.query(
      "INSERT INTO tasks (title) VALUES ($1) RETURNING *",
      [title]
    );
    await redis.del("tasks"); // invalidate cache
    res.status(201).json(rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const port = Number(process.env.PORT || 8080);
(async () => {
  await redis.connect().catch(() => {});
  await initDb();
  app.listen(port, () => console.log(`API listening on :${port}`));
})();
