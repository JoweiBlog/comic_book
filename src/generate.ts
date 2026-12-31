import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { api, ApiError, explain, request } from './api';
import type { Options } from './analyze';
import { dataUrl, extensions } from './media';
import { settings } from './settings';

const video = settings.video;

export interface Task {
  id?: string;
  task_id?: string;
  status?: string;
  url?: string;
  video_url?: string;
  data?: { url?: string }[];
  error?: { code?: string; message?: string };
  output?: {
    task_id: string;
    task_status: string;
    video_url?: string;
    message?: string;
    code?: string;
  };
}

async function upload(file: Express.Multer.File) {
  const path = '/uploads?action=getPolicy&model=' + encodeURIComponent(video.model);
  const { data } = await api<{ data: Record<string, string> }>('video', path);
  if (!data?.upload_host || !data.upload_dir || !data.signature) {
    throw new ApiError('千问没有返回有效的临时上传凭证，请检查地域和模型权限。');
  }
  const name = randomUUID() + '.' + extensions[file.mimetype];
  const key = data.upload_dir + '/' + name;
  const form = new FormData();
  form.set('OSSAccessKeyId', data.oss_access_key_id);
  form.set('Signature', data.signature);
  form.set('policy', data.policy);
  form.set('x-oss-object-acl', data.x_oss_object_acl);
  form.set('x-oss-forbid-overwrite', data.x_oss_forbid_overwrite);
  form.set('key', key);
  form.set('success_action_status', '200');
  form.set('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), name);
  const res = await request('千问素材上传', data.upload_host, { method: 'POST', body: form });
  await res.body?.cancel();
  return 'oss://' + key;
}

export async function submit(options: Options, files: Express.Multer.File[], reference?: string) {
  const { duration, resolution, ratio, prompt } = options;
  if (video.format === 'openai' || video.format === 'newapi') {
    // 兼容网关只接收单张参考图，其他素材已通过分析合并到提示词中。
    const dimensions: Record<string, [number, number, number]> = {
      '480P': [854, 480, 640], '720P': [1280, 720, 960], '1080P': [1920, 1080, 1440],
    };
    const [w, h, s] = dimensions[resolution];
    const [width, height] = ratio === '16:9' ? [w, h] : ratio === '9:16' ? [h, w] : [s, s];
    if (video.format === 'newapi') {
      return api<Task>('video', '/video/generations', {
        model: video.model,
        prompt,
        duration,
        width,
        height,
        image: reference ? reference.replace(/^data:[^;]+;base64,/, '') : undefined,
      });
    }
    return api<Task>('video', '/videos', {
      model: video.model, prompt, size: width + 'x' + height, seconds: String(duration),
      input_reference: reference ? { image_url: reference } : undefined,
    });
  }

  const media = [];
  for (const file of files) {
    const image = file.mimetype.startsWith('image/');
    media.push({
      type: image ? 'reference_image' : 'reference_video',
      url: image && file.size <= 2 * 1024 * 1024 ? dataUrl(file) : await upload(file),
    });
  }
  const headers: Record<string, string> = { 'X-DashScope-Async': 'enable' };
  if (media.some(item => item.url.startsWith('oss://'))) headers['X-DashScope-OssResourceResolve'] = 'enable';
  return api<Task>('video', '/services/aigc/video-generation/video-synthesis', {
    model: video.model,
    input: { prompt, media: media.length ? media : undefined },
    parameters: {
      reference_task_type: media.length ? 'reference' : 'auto',
      duration, resolution, ratio, audio: true,
    },
  }, headers);
}

// 只重试查询，不自动重发可能产生费用的创建请求。
export async function poll(
  input: Task | string,
  progress: (status: 'queued' | 'generating' | 'saving') => void,
  signal: AbortSignal,
) {
  const id = typeof input === 'string' ? input : input.output?.task_id || input.task_id || input.id;
  let task = typeof input === 'string' ? undefined : input;
  const native = video.format === 'happywan';
  const path = (native ? '/tasks/' : video.format === 'newapi' ? '/video/generations/' : '/videos/') +
    encodeURIComponent(id || '');
  const deadline = Date.now() + 60 * 60 * 1000;
  let failures = 0;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (!task) {
      try {
        task = await api<Task>('video', path, undefined, {}, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
        failures = 0;
      } catch (error) {
        if (!(error instanceof ApiError && error.retryable && ++failures <= 5)) throw error;
        await wait(5000, undefined, { signal });
        continue;
      }
    }
    const status = (task.output?.task_status || task.status || '').toLowerCase();
    if (['failed', 'error', 'cancelled', 'canceled', 'unknown', 'expired'].includes(status)) {
      throw new ApiError(explain('视频生成失败',
        task.output?.message || task.output?.code || task.error?.message || task.error?.code || status));
    }
    const url = task.output?.video_url || task.video_url || task.url || task.data?.[0]?.url;
    if (url && /^https?:\/\//i.test(url)) {
      progress('saving');
      return request('下载成片', url);
    }
    if (!id) throw new ApiError('视频接口没有返回任务编号，请检查 QIANWEN_API_FORMAT。');
    if (['completed', 'succeeded', 'success'].includes(status)) {
      if (video.format !== 'openai') {
        throw new ApiError(native ? '千问已完成任务，但未返回视频地址。' : '视频接口已完成任务，但未返回视频地址。');
      }
      progress('saving');
      return request('下载成片', video.base + path + '/content', {
        headers: { Authorization: 'Bearer ' + video.key },
      });
    }
    progress(['running', 'in_progress', 'processing'].includes(status) ? 'generating' : 'queued');
    task = undefined;
    await wait(5000, undefined, { signal });
  }
  throw new ApiError('等待成片超时，请在视频平台查询任务 ' + id + '，避免重复付费。');
}

export async function saveVideo(id: string, res: Response) {
  if (!res.body) throw new ApiError('成片文件为空。');
  await mkdir('outputs', { recursive: true });
  const path = join('outputs', id + '.mp4');
  const temp = join('outputs', '.' + id + '.part');
  try {
    let header = Buffer.alloc(0);
    async function* chunks() {
      for await (const chunk of res.body!) {
        if (header.length < 12) {
          header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
          if (header.length >= 12 && header.toString('ascii', 4, 8) !== 'ftyp') {
            throw new ApiError('视频接口返回的文件不是 MP4，请检查网关下载地址。');
          }
        }
        yield chunk;
      }
      if (header.length < 12) throw new ApiError('未收到完整的成片文件。');
    }
    await pipeline(chunks(), createWriteStream(temp));
    await rename(temp, path);
    return '/outputs/' + id + '.mp4';
  } finally {
    await rm(temp, { force: true });
  }
}
