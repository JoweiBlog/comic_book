import { Injectable, NotFoundException, ConflictException, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { analyze, Options } from './analyze';
import { ApiError } from './api';
import { poll, saveVideo, submit, Task } from './generate';
import { Job, JobStore, Status } from './jobs';
import { MediaError } from './media';
import { settings } from './settings';

function endpoint() {
  const url = new URL(settings.video.base);
  return url.origin + url.pathname;
}

function view({ endpoint, format, ...record }: Job) {
  return record;
}

@Injectable()
export class VideoService implements OnModuleInit, OnModuleDestroy {
  private readonly jobs = new JobStore();
  private readonly stop = new AbortController();

  onModuleInit() {
    for (const job of this.jobs.list(true)) {
      if (job.providerTaskId) {
        void this.follow(job, job.providerTaskId);
      } else {
        job.error = job.status === 'analyzing'
          ? '分析时服务重启，尚未提交视频任务，请重新选择素材。'
          : '提交时服务重启，未收到任务编号。请先在视频平台核对，避免重复付费。';
        this.update(job, 'failed');
      }
    }
  }

  onModuleDestroy() {
    this.stop.abort();
    this.jobs.close();
  }

  list() {
    return this.jobs.list().map(view);
  }

  private find(id: string) {
    const job = this.jobs.get(id);
    if (!job) throw new NotFoundException('没有找到这条任务，请刷新创作记录。');
    return job;
  }

  get(id: string) {
    return view(this.find(id));
  }

  private update(job: Job, status: Status) {
    if (this.stop.signal.aborted) return;
    job.status = status;
    this.jobs.save(job);
  }

  create(options: Options, files: Express.Multer.File[]) {
    if (this.jobs.list(true).length) {
      throw new ConflictException('已有视频正在生成，请在创作记录中查看进度。');
    }
    const job: Job = {
      id: randomUUID(), status: 'analyzing', time: Date.now(),
      title: options.prompt.slice(0, 100) || (files.some(file => file.mimetype.startsWith('video/')) ? '视频参考创作' : '图片参考创作'),
      ratio: options.ratio, duration: options.duration, resolution: options.resolution,
      endpoint: endpoint(), format: settings.video.format,
    };
    this.jobs.save(job);
    void this.start(job, options, files);
    return view(job);
  }

  // 此入口只能重新查询已有任务，不会执行分析或付费的创建请求。
  resume(id: string) {
    const job = this.find(id);
    if (!job.providerTaskId || job.status !== 'failed' || !job.canResume) {
      throw new ConflictException('当前任务无需重新查询。');
    }
    job.error = undefined;
    job.canResume = undefined;
    this.update(job, 'queued');
    void this.follow(job, job.providerTaskId);
    return view(job);
  }

  private fail(job: Job, error: unknown) {
    if (this.stop.signal.aborted) return;
    job.error = error instanceof ApiError || error instanceof MediaError
      ? error.message
      : job.status === 'saving' ? '保存成片失败，请检查网络和本地磁盘后重新查询。'
      : '处理失败，请检查素材和模型接口配置。';
    job.canResume = !!job.providerTaskId && !job.error.startsWith('视频生成失败');
    this.update(job, 'failed');
  }

  private async start(job: Job, options: Options, files: Express.Multer.File[]) {
    let task: Task;
    try {
      const { prompt, reference } = await analyze(options, files);
      if (this.stop.signal.aborted) return;
      this.update(job, 'submitting');
      task = await submit({ ...options, prompt }, files, reference);
      job.providerTaskId = task.output?.task_id || task.task_id || task.id;
      this.update(job, 'queued');
    } catch (error) {
      this.fail(job, error);
      return;
    } finally {
      files.length = 0;
    }
    await this.follow(job, task);
  }

  private async follow(job: Job, input: Task | string) {
    try {
      if (!settings.video.key || job.endpoint !== endpoint() || job.format !== settings.video.format) {
        throw new ApiError('请恢复原视频服务的接口地址、格式和密钥后重新查询。');
      }
      const res = await poll(input, status => {
        if (job.status !== status) this.update(job, status);
      }, this.stop.signal);
      this.stop.signal.throwIfAborted();
      job.videoUrl = await saveVideo(job.id, res);
      this.update(job, 'completed');
    } catch (error) {
      this.fail(job, error);
    }
  }
}
