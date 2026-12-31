import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type Status = 'analyzing' | 'submitting' | 'queued' | 'generating' | 'saving' | 'completed' | 'failed';
export interface Job {
  id: string;
  time: number;
  title: string;
  status: Status;
  ratio?: string;
  duration?: number;
  resolution?: string;
  providerTaskId?: string;
  endpoint?: string;
  format?: string;
  videoUrl?: string;
  error?: string;
  canResume?: boolean;
}

const columns = `id, created_at AS time, title, status, ratio, duration, resolution,
  provider_task_id AS providerTaskId, endpoint, format, video_url AS videoUrl, error, can_resume AS canResume`;
const unfinished = "status NOT IN ('completed', 'failed')";

function rowToJob(row: Record<string, unknown>) {
  return { ...row, canResume: Boolean(row.canResume) } as Job;
}

export class JobStore {
  private readonly db: DatabaseSync;

  constructor() {
    mkdirSync('data', { recursive: true });
    mkdirSync('outputs', { recursive: true });
    this.db = new DatabaseSync(join('data', 'videos.sqlite'));
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS video_jobs (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        ratio TEXT, duration INTEGER, resolution TEXT,
        provider_task_id TEXT, endpoint TEXT, format TEXT,
        video_url TEXT, error TEXT, can_resume INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE INDEX IF NOT EXISTS video_jobs_time ON video_jobs(created_at DESC);
    `);
    this.restore();
  }

  close() {
    this.db.close();
  }

  get(id: string) {
    const row = this.db.prepare('SELECT ' + columns + ' FROM video_jobs WHERE id = ?').get(id);
    return row && rowToJob(row);
  }

  list(onlyActive = false) {
    const where = onlyActive ? ' WHERE ' + unfinished : '';
    return this.db.prepare('SELECT ' + columns + ' FROM video_jobs' + where + ' ORDER BY created_at DESC')
      .all().map(rowToJob);
  }

  save(job: Job) {
    this.db.prepare(`
      INSERT INTO video_jobs
        (id, created_at, updated_at, title, status, ratio, duration, resolution,
         provider_task_id, endpoint, format, video_url, error, can_resume)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        updated_at = excluded.updated_at, status = excluded.status,
        provider_task_id = excluded.provider_task_id, video_url = excluded.video_url,
        error = excluded.error, can_resume = excluded.can_resume
    `).run(
      job.id, Math.trunc(job.time), Date.now(), job.title, job.status,
      job.ratio ?? null, job.duration ?? null, job.resolution ?? null,
      job.providerTaskId ?? null, job.endpoint ?? null, job.format ?? null,
      job.videoUrl ?? null, job.error ?? null, Number(!!job.canResume),
    );
  }

  private restore() {
    // 旧版 JSON 只补充缺失的行，不能覆盖数据库中的新状态。
    if (existsSync('.video-jobs')) {
      for (const name of readdirSync('.video-jobs')) {
        const id = name.slice(0, -5);
        if (!name.endsWith('.json') || !uuid.test(id) || this.get(id)) continue;
        let old: Job;
        try {
          old = JSON.parse(readFileSync(join('.video-jobs', name), 'utf8'));
        } catch {
          console.warn('无法读取旧任务记录', name);
          continue;
        }
        if (old?.id === id && Number.isFinite(old.time) && old.title && old.status) this.save(old);
      }
    }

    // MP4 改名完成但状态尚未写入时，即使进程退出也能找回成片。
    for (const name of readdirSync('outputs')) {
      const id = name.slice(0, -4);
      if (!name.endsWith('.mp4') || !uuid.test(id)) continue;
      const stat = statSync(join('outputs', name));
      if (!stat.isFile() || stat.size < 12) continue;
      const job: Job = this.get(id) ?? { id, title: '本地成片', time: stat.mtimeMs, status: 'completed' };
      const videoUrl = '/outputs/' + name;
      if (job.status !== 'completed' || job.videoUrl !== videoUrl) {
        this.save({ ...job, status: 'completed', videoUrl, error: undefined, canResume: false });
      }
    }
    for (const job of this.list()) {
      if (job.status === 'completed' && !existsSync(join('outputs', job.id + '.mp4'))) {
        this.save({ ...job, status: 'failed', error: '本地视频已移走或删除。',
          videoUrl: undefined, canResume: !!job.providerTaskId });
      }
    }
  }
}
