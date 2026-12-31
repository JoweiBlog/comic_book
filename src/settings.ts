import { ServiceUnavailableException } from '@nestjs/common';

const env = process.env;
const provider = env.ANALYSIS_PROVIDER || 'openai';
const qwenBase = (env.QIANWEN_BASE_URL || 'https://cn-beijing.maas.qianwenaiapi.com/api/v1').replace(/\/+$/, '');
const qwenKey = env.QIANWEN_API_KEY?.trim();

// 直接粘贴完整接口地址时使用相应的请求格式，网关根地址仍默认用 Responses。
export function openAIEndpoint(value: string) {
  const url = value.trim().replace(/\/+$/, '');
  const route = url.endsWith('/chat/completions') ? '/chat/completions' : '/responses';
  const base = url.endsWith(route) ? url.slice(0, -route.length) : url;
  return { base: /^https?:\/\/[^/]+$/i.test(base) ? base + '/v1' : base, route };
}

export const settings = {
  analysis: provider === 'qianwen' ? {
    provider,
    base: qwenBase.replace(/\/api\/v1$/, '/compatible-mode/v1'),
    route: '/chat/completions',
    key: qwenKey,
    model: env.QIANWEN_ANALYSIS_MODEL || 'qwen3.5-flash',
  } : {
    provider,
    ...openAIEndpoint(env.OPENAI_BASE_URL || 'https://api.openai.com/v1'),
    key: env.CODEX_API_KEY?.trim() || env.OPENAI_API_KEY?.trim(),
    model: env.OPENAI_MODEL || 'gpt-5.4-mini',
  },
  video: {
    base: qwenBase,
    key: qwenKey,
    model: env.QIANWEN_MODEL || 'happywan',
    format: env.QIANWEN_API_FORMAT || 'happywan',
  },
};

export function checkSettings() {
  const missing = [];
  if (!['openai', 'qianwen'].includes(settings.analysis.provider)) {
    throw new ServiceUnavailableException('ANALYSIS_PROVIDER 只能设置为 qianwen 或 openai。');
  }
  if (settings.analysis.provider === 'openai') {
    const url = URL.parse(settings.analysis.base);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.search || url.hash) {
      throw new ServiceUnavailableException('请把 OPENAI_BASE_URL 设置为网关地址，例如 https://你的网关/v1。');
    }
    if (url.hostname === 'docs.newapi.pro') {
      throw new ServiceUnavailableException('docs.newapi.pro 是文档站。请把 OPENAI_BASE_URL 改为签发密钥的平台提供的 API 地址。');
    }
  }
  if (settings.analysis.provider === 'openai' && !settings.analysis.key) missing.push('CODEX_API_KEY');
  if (!settings.video.key) missing.push('QIANWEN_API_KEY');
  if (missing.length) {
    throw new ServiceUnavailableException(
      '请先在 .env.local 填写 ' + missing.join(' 和 ') + '，然后重启服务。',
    );
  }
  if (!['happywan', 'openai'].includes(settings.video.format)) {
    throw new ServiceUnavailableException('QIANWEN_API_FORMAT 只能设置为 happywan 或 openai。');
  }
}
