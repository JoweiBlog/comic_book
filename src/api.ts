import { settings } from './settings';

export class ApiError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

export function explain(upstream: string, detail: unknown) {
  let reason = typeof detail === 'string' ? detail : '请检查模型、接口地址及账户权限。';
  for (const key of [settings.analysis.key, settings.video.key]) {
    if (key) reason = reason.replaceAll(key, '***');
  }
  return upstream + ' · ' + reason.replace(/data:[^\s]+|https?:\/\/[^\s]+/gi, '[链接]').slice(0, 260);
}

export async function request(label: string, url: string, init: RequestInit = {}) {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(120000), ...init });
  } catch (error) {
    const code = ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code;
    const reason = code === 'ECONNRESET' ? '连接被重置，请检查当前网络、代理和服务地域。'
      : '连接失败或超时，请检查网络和接口地址。';
    throw new ApiError(label + reason, true);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(explain(label + ' (' + res.status + ')', data?.error?.message ?? data?.message),
      res.status === 429 || res.status >= 500);
  }
  return res;
}

export async function api<T>(target: 'analysis' | 'video', path: string, body?: unknown, headers = {}, signal?: AbortSignal): Promise<T> {
  const { base, key } = settings[target];
  const label = target === 'video' ? '视频接口' :
    settings.analysis.provider === 'qianwen' ? '千问分析' : 'OpenAI';
  const res = await request(label, base + path, {
    ...(signal ? { signal } : {}),
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!data) throw new ApiError(label + '没有返回有效的 JSON，请检查接口地址。');
  if (data.error) throw new ApiError(explain(label, data.error.message ?? data.error));
  return data;
}
