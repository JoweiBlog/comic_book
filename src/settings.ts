import { ServiceUnavailableException } from '@nestjs/common';

const env = process.env;
const provider = env.ANALYSIS_PROVIDER || 'openai';
const qwenBase = (env.QIANWEN_BASE_URL || 'https://cn-beijing.maas.qianwenaiapi.com/api/v1').replace(/\/+$/, '');
const qwenKey = env.QIANWEN_API_KEY?.trim();
const gateway = openAIEndpoint(env.OPENAI_BASE_URL || 'https://api.openai.com/v1');
const gatewayKey = env.CODEX_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
const videoFormat = env.QIANWEN_API_FORMAT || 'happywan';
const videoModel = env.QIANWEN_MODEL || (videoFormat === 'newapi' ? '' : 'happywan');

// 直接粘贴完整接口地址时使用相应的请求格式，网关根地址仍默认用 Responses。
export function openAIEndpoint(value: string) {
  const url = value.trim().replace(/\/+$/, '');
  const route = url.endsWith('/chat/completions') ? '/chat/completions' : '/responses';
  const base = url.endsWith(route) ? url.slice(0, -route.length) : url;
  return { base: /^https?:\/\/[^/]+$/i.test(base) ? base + '/v1' : base, route };
}

function checkGateway(value: string, name: string) {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.search || url.hash) {
    throw new ServiceUnavailableException('请把 ' + name + ' 设置为网关地址，例如 https://你的网关/v1。');
  }
  if (url.hostname === 'docs.newapi.pro') {
    throw new ServiceUnavailableException('docs.newapi.pro 是文档站。请把 ' + name + ' 改为签发密钥的平台提供的 API 地址。');
  }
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
    ...gateway,
    key: gatewayKey,
    model: env.OPENAI_MODEL || 'gpt-5.4-mini',
  },
  video: videoFormat === 'newapi' ? {
    // New API 视频接口与分析共用一个网关地址和 CODEX_API_KEY。
    base: gateway.base,
    key: gatewayKey,
    model: videoModel,
    format: videoFormat,
  } : {
    base: qwenBase,
    key: qwenKey,
    model: videoModel,
    format: videoFormat,
  },
};

export function checkSettings() {
  const missing = [];
  if (!['openai', 'qianwen'].includes(settings.analysis.provider)) {
    throw new ServiceUnavailableException('ANALYSIS_PROVIDER 只能设置为 qianwen 或 openai。');
  }
  if (settings.analysis.provider === 'openai') {
    checkGateway(settings.analysis.base, 'OPENAI_BASE_URL');
  }
  if (settings.video.format === 'newapi') {
    checkGateway(settings.video.base, 'OPENAI_BASE_URL');
  }
  if (settings.analysis.provider === 'openai' && !settings.analysis.key) missing.push('CODEX_API_KEY');
  if (!settings.video.key) missing.push(settings.video.format === 'newapi' ? 'CODEX_API_KEY' : 'QIANWEN_API_KEY');
  if (missing.length) {
    throw new ServiceUnavailableException(
      '请先在 .env.local 填写 ' + missing.join(' 和 ') + '，然后重启服务。',
    );
  }
  if (!['happywan', 'openai', 'newapi'].includes(settings.video.format)) {
    throw new ServiceUnavailableException('QIANWEN_API_FORMAT 只能设置为 happywan、openai 或 newapi。');
  }
  if (settings.video.format === 'newapi' && !settings.video.model) {
    throw new ServiceUnavailableException('使用 New API 视频接口时，请在 .env.local 把 QIANWEN_MODEL 设置为网关提供的视频模型。');
  }
}
