CREATE TABLE video_jobs (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  title TEXT NOT NULL,
  ratio TEXT NOT NULL,
  duration INTEGER NOT NULL,
  resolution TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_task_id TEXT,
  next_poll INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  can_resume INTEGER NOT NULL DEFAULT 0
) STRICT;
--> statement-breakpoint
CREATE INDEX jobs_by_owner ON video_jobs(owner, created_at DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX one_active_job ON video_jobs(owner) WHERE status NOT IN ('failed','completed');
