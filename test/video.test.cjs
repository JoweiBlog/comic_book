const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../dist/main');
const { settings, openAIEndpoint } = require('../dist/settings');
const { analyze } = require('../dist/analyze');
const { mediaBinary, sampleVideo } = require('../dist/media');

const dir = mkdtempSync(join(tmpdir(), 'lightframe-test-'));
const cwd = process.cwd();
const image = readFileSync(join(cwd, 'public/ideas.webp'));
const calls = [];
let app, base, upstream, movie, failure, downloadFailure;

const mock = createServer(async (req, res) => {
  const data = [];
  for await (const block of req) data.push(block);
  const raw = Buffer.concat(data);
  const body = raw.length && req.headers['content-type'] === 'application/json' ? JSON.parse(raw) : raw;
  calls.push({ url: req.url, headers: req.headers, body });
  const send = value => res.end(JSON.stringify(value));
  switch (req.url) {
    case '/v1/chat/completions':
    case '/chat/completions':
      return send({ choices: [{ finish_reason: 'stop', message: { content: '极光在雪山上空起伏。' } }] });
    case '/v1/responses':
    case '/responses':
      if (failure) {
        res.statusCode = 401;
        return send({ error: { message: 'Invalid key mock-analysis-secret' } });
      }
      return send({ output: [{ content: [{ type: 'output_text', text: '镜头向前移动，云层流动。' }] }] });
    case '/uploads?action=getPolicy&model=happywan':
      return send({ data: {
        upload_host: upstream + '/oss', upload_dir: 'dashscope-instant/test', signature: 'mock',
        oss_access_key_id: 'id', policy: 'policy', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true',
      } });
    case '/oss': return res.end();
    case '/services/aigc/video-generation/video-synthesis':
      return send({ output: { task_id: 'wan-1', task_status: 'PENDING' } });
    case '/tasks/wan-1': return send({ output: { task_status: 'SUCCEEDED', video_url: upstream + '/result' } });
    case '/videos': return send({ id: 'video-1', status: 'queued' });
    case '/videos/video-1': return send({ id: 'video-1', status: 'completed' });
    case '/v1/video/generations': return send({ task_id: 'newapi-1', status: 'queued' });
    case '/v1/video/generations/newapi-1':
      return send({ task_id: 'newapi-1', status: 'completed', url: upstream + '/result', format: 'mp4' });
    case '/videos/video-1/content':
    case '/result':
      if (downloadFailure) {
        res.statusCode = 403;
        return send({ message: '下载失败' });
      }
      return res.end(movie);
    default: res.writeHead(404); res.end();
  }
});

before(async () => {
  process.chdir(dir);
  execFileSync(mediaBinary('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24',
    '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', 'sample.mp4']);
  movie = readFileSync('sample.mp4');
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  upstream = 'http://127.0.0.1:' + mock.address().port;
  Object.assign(settings.analysis, { key: 'mock-analysis-secret', base: upstream });
  Object.assign(settings.video, { key: 'mock-video-secret', base: upstream, model: 'happywan' });
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});

beforeEach(() => {
  Object.assign(settings.analysis, { provider: 'openai', key: 'mock-analysis-secret', base: upstream, route: '/responses' });
  settings.video.format = 'happywan';
  calls.length = 0;
  failure = false;
  downloadFailure = false;
});
after(async () => {
  await app?.close();
  mock.close();
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

function create(form, headers) {
  return fetch(base + '/api/videos', { method: 'POST', body: form, headers });
}

async function finish(form) {
  const response = await create(form);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  return waitForJob(id);
}

async function waitForJob(id) {
  for (let i = 0; i < 150; i++) {
    const job = await (await fetch(base + '/api/videos/' + id)).json();
    if (job.status === 'failed') return job;
    if (job.status === 'completed') {
      const result = await fetch(base + job.videoUrl);
      assert.equal(result.headers.get('content-type'), 'video/mp4');
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), movie);
      return job;
    }
    await delay(100);
  }
  assert.fail('超时');
}

async function restart() {
  await app.close();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
}

test('拒绝空输入、伪造图片、无效参数、跨站请求和缺少密钥的请求', async () => {
  assert.equal((await create(new FormData())).status, 400);
  const bad = new FormData();
  bad.append('files', new Blob(['bad'], { type: 'image/png' }), 'bad.png');
  assert.equal((await create(bad)).status, 400);
  const form = new FormData();
  form.set('prompt', '白云');
  form.set('duration', '90');
  assert.equal((await create(form)).status, 400);
  form.delete('duration');
  assert.equal((await create(form, { Origin: 'https://example.org' })).status, 403);
  settings.video.key = '';
  try { assert.equal((await create(form)).status, 503); }
  finally { settings.video.key = 'mock-video-secret'; }
  assert.equal(calls.length, 0);
});

test('New API 文档地址不发送密钥，完整接口地址不重复拼接路径', async () => {
  const form = new FormData();
  form.set('prompt', '雪山');
  Object.assign(settings.analysis, openAIEndpoint('https://docs.newapi.pro/v1/responses'));
  assert.equal((await create(form)).status, 503);
  assert.equal(calls.length, 0);
  for (const suffix of ['', '/v1', '/v1/responses/']) {
    assert.deepEqual(openAIEndpoint(upstream + suffix), { base: upstream + '/v1', route: '/responses' });
  }
});

test('APIcodex 的 Chat Completions 发送图片和文本，不请求视频接口', async () => {
  Object.assign(settings.analysis, openAIEndpoint(upstream + '/v1/chat/completions/'), { model: 'gpt-5.4' });
  const result = await analyze({ prompt: '天空', ratio: '16:9', duration: 2, resolution: '480P' },
    [{ mimetype: 'image/webp', buffer: image }]);
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.headers.authorization, 'Bearer mock-analysis-secret');
  assert.equal(request.body.model, 'gpt-5.4');
  assert.equal(request.body.enable_thinking, undefined);
  assert.match(request.body.messages[1].content[0].text, /天空/);
  assert.match(request.body.messages[1].content.at(-1).image_url.url, /^data:image\/webp;/);
  assert.equal(result.prompt, '极光在雪山上空起伏。');
});

test('分析失败时遮盖密钥并停止成片调用', async () => {
  failure = true;
  const form = new FormData();
  form.set('prompt', '云');
  const job = await finish(form);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /401/);
  assert.doesNotMatch(job.error, /mock-analysis-secret/);
  assert.equal(calls.length, 1);
});

test('纯文本经 Responses 和 HappyWan 异步任务生成，下载不外传密钥', async () => {
  Object.assign(settings.analysis, openAIEndpoint(upstream + '/v1/responses'));
  const form = new FormData();
  form.set('prompt', '云海');
  form.set('ratio', '9:16');
  form.set('duration', '8');
  assert.equal((await finish(form)).status, 'completed');
  const [analysis, video, poll, download] = calls;
  assert.equal(analysis.url, '/v1/responses');
  assert.equal(analysis.headers['content-type'], 'application/json');
  assert.equal(analysis.headers.authorization, 'Bearer mock-analysis-secret');
  assert.match(analysis.body.input[0].content[0].text, /云海/);
  assert.equal(video.headers.authorization, 'Bearer mock-video-secret');
  assert.equal(video.headers['x-dashscope-async'], 'enable');
  assert.deepEqual(video.body.input, { prompt: '镜头向前移动，云层流动。' });
  assert.equal(video.body.parameters.reference_task_type, 'auto');
  assert.equal(video.body.parameters.ratio, '9:16');
  assert.equal(video.body.parameters.duration, 8);
  assert.equal(poll.url, '/tasks/wan-1');
  assert.equal(download.headers.authorization, undefined);
});

test('图片与视频混合输入，抽帧分析并通过临时上传传递原视频', async () => {
  const form = new FormData();
  form.append('files', new Blob([image], { type: 'image/webp' }), 'image.webp');
  form.append('files', new Blob([movie], { type: 'video/mp4' }), 'video.mp4');
  const job = await finish(form);
  assert.equal(job.status, 'completed', job.error);
  const [analysis, policy, oss, video] = calls;
  const frames = analysis.body.input[0].content.filter(part => part.type === 'input_image');
  assert.equal(frames.length, 5);
  assert.match(frames[1].image_url, /^data:image\/jpeg;base64,/);
  assert.match(policy.url, /getPolicy/);
  assert.ok(oss.body.includes(movie));
  assert.equal(oss.headers.authorization, undefined);
  assert.equal(video.headers['x-dashscope-ossresourceresolve'], 'enable');
  assert.equal(video.body.parameters.reference_task_type, 'reference');
  assert.equal(video.body.input.media[0].type, 'reference_image');
  assert.equal(video.body.input.media[1].type, 'reference_video');
  assert.match(video.body.input.media[1].url, /^oss:\/\/dashscope-instant\/test\/.*\.mp4$/);
});

test('OpenAI 兼容网关的 /videos 创建、查询与 /content 下载', async () => {
  settings.video.format = 'openai';
  const form = new FormData();
  form.append('files', new Blob([image], { type: 'image/webp' }), 'image.webp');
  form.set('duration', '2');
  assert.equal((await create(form)).status, 400);
  form.set('duration', '4');
  assert.equal((await finish(form)).status, 'completed');
  assert.equal(calls[1].body.size, '1280x720');
  assert.match(calls[1].body.input_reference.image_url, /^data:image\/webp;/);
  assert.equal(calls.at(-1).url, '/videos/video-1/content');
  assert.equal(calls.at(-1).headers.authorization, 'Bearer mock-video-secret');
});

test('New API 视频接口复用网关密钥创建、查询并下载成片', async () => {
  const saved = { ...settings.video };
  Object.assign(settings.video, {
    format: 'newapi', base: upstream + '/v1', key: settings.analysis.key, model: 'gateway-video',
  });
  try {
    const form = new FormData();
    form.append('files', new Blob([image], { type: 'image/webp' }), 'image.webp');
    form.set('duration', '4');
    const job = await finish(form);
    assert.equal(job.status, 'completed', job.error);
    const [analysis, video, poll, download] = calls;
    assert.equal(analysis.headers.authorization, 'Bearer mock-analysis-secret');
    assert.equal(video.url, '/v1/video/generations');
    assert.equal(video.headers.authorization, 'Bearer mock-analysis-secret');
    assert.equal(video.body.model, 'gateway-video');
    assert.equal(video.body.duration, 4);
    assert.equal(video.body.width, 1280);
    assert.equal(video.body.height, 720);
    assert.match(video.body.image, /^[A-Za-z0-9+/=]+$/);
    assert.equal(poll.url, '/v1/video/generations/newapi-1');
    assert.equal(download.url, '/result');
    assert.equal(download.headers.authorization, undefined);
  } finally {
    Object.assign(settings.video, saved);
  }
});

test('千问单密钥分析参考视频并生成 2 秒 480P 成片', async () => {
  Object.assign(settings.analysis, { provider: 'qianwen', key: settings.video.key, model: 'qwen3.5-flash', route: '/chat/completions' });
  const config = await (await fetch(base + '/api/videos/options')).json();
  assert.deepEqual(config, { analysisProvider: 'qianwen', analysisHost: '127.0.0.1', analysisModel: 'qwen3.5-flash', videoFormat: 'happywan' });
  const form = new FormData();
  form.set('prompt', '极光');
  form.set('duration', '2');
  form.set('resolution', '480P');
  form.append('files', new Blob([movie], { type: 'video/mp4' }), 'video.mp4');
  const job = await finish(form);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.providerTaskId, 'wan-1');
  const [analysis, , , video] = calls;
  assert.equal(analysis.url, '/chat/completions');
  assert.equal(analysis.headers.authorization, video.headers.authorization);
  assert.equal(analysis.body.enable_thinking, false);
  const frames = analysis.body.messages[1].content.filter(part => part.type === 'image_url');
  assert.equal(frames.length, 4);
  assert.match(frames[0].image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(video.body.input.prompt, '极光在雪山上空起伏。');
  assert.equal(video.body.parameters.duration, 2);
  assert.equal(video.body.parameters.resolution, '480P');
});

test('终端没有加载 PATH 时仍能用指定目录抽帧', async () => {
  const { dirname } = require('node:path');
  const original = { path: process.env.PATH, dir: process.env.FFMPEG_BIN_DIR };
  const found = mediaBinary('ffmpeg');
  const path = found === 'ffmpeg'
    ? execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['ffmpeg'], { encoding: 'utf8' }).split(/\r?\n/)[0]
    : found;
  try {
    process.env.FFMPEG_BIN_DIR = dirname(path);
    process.env.PATH = '';
    assert.equal((await sampleVideo(movie)).length, 4);
  } finally {
    process.env.PATH = original.path;
    if (original.dir === undefined) delete process.env.FFMPEG_BIN_DIR;
    else process.env.FFMPEG_BIN_DIR = original.dir;
  }
});

test('排队中重启只继续查询，成片重启后仍可列出、播放和下载', async () => {
  const form = new FormData();
  form.set('prompt', '重启测试');
  form.set('duration', '2');
  form.set('resolution', '480P');
  form.append('files', new Blob([movie], { type: 'video/mp4' }), 'video.mp4');
  const response = await create(form);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  for (let i = 0; i < 80; i++) {
    const job = await (await fetch(base + '/api/videos/' + id)).json();
    if (job.status === 'queued') break;
    await delay(50);
  }
  const db = new DatabaseSync(join('data', 'videos.sqlite'), { readOnly: true });
  const row = db.prepare('SELECT * FROM video_jobs WHERE id = ?').get(id);
  db.close();
  assert.equal(row.provider_task_id, 'wan-1');
  assert.equal(row.status, 'queued');
  assert.doesNotMatch(JSON.stringify(row), /mock-video-secret|mock-analysis-secret|base64|oss:\/\//);
  assert.equal(existsSync(join('.video-jobs', id + '.json')), false);
  await restart();
  const result = await waitForJob(id);
  assert.equal(result.status, 'completed');
  assert.equal(calls.filter(c => c.url.includes('video-synthesis')).length, 1);
  assert.equal(calls.filter(c => c.url === '/responses').length, 1);
  assert.equal(calls.filter(c => c.url === '/tasks/wan-1').length, 1);
  assert.ok(existsSync(join('outputs', id + '.mp4')));
  const oldId = randomUUID();
  writeFileSync(join('outputs', oldId + '.mp4'), movie);
  const count = calls.length;
  await restart();
  const records = await (await fetch(base + '/api/videos')).json();
  assert.equal(records.find(j => j.id === id).title, '重启测试');
  assert.equal(records.find(j => j.id === oldId).videoUrl, '/outputs/' + oldId + '.mp4');
  assert.equal(records.find(j => j.id === id).endpoint, undefined);
  assert.equal((await fetch(base + '/data/videos.sqlite')).status, 404);
  const partial = await fetch(base + result.videoUrl, { headers: { Range: 'bytes=0-511' } });
  assert.equal(partial.status, 206);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), movie.subarray(0, 512));
  assert.equal(calls.length, count);
});

test('下载中断可再次查询和保存，未获得任务编号时不重复提交', async () => {
  const recoverId = randomUUID();
  const uncertainId = randomUUID();
  mkdirSync('.video-jobs', { recursive: true });
  for (const [id, status] of [[recoverId, 'saving'], [uncertainId, 'submitting']]) {
    writeFileSync(join('.video-jobs', id + '.json'), JSON.stringify({
      id, time: Date.now(), status, title: '测试', format: 'happywan',
      endpoint: new URL(upstream).href, providerTaskId: status === 'saving' ? 'wan-1' : undefined,
    }));
  }
  downloadFailure = true;
  await restart();
  const interrupted = await waitForJob(recoverId);
  assert.match(interrupted.error, /403/);
  assert.equal(interrupted.canResume, true);
  const uncertain = await waitForJob(uncertainId);
  assert.equal(uncertain.status, 'failed');
  assert.match(uncertain.error, /避免重复付费/);
  downloadFailure = false;
  const resume = id => fetch(base + '/api/videos/' + id + '/resume', { method: 'POST' });
  assert.equal((await resume(uncertainId)).status, 409);
  assert.equal((await resume(recoverId)).status, 202);
  assert.equal((await waitForJob(recoverId)).status, 'completed');
  assert.equal((await resume(recoverId)).status, 409);
  assert.ok(calls.every(c => c.url === '/tasks/wan-1' || c.url === '/result'));
  const count = calls.length;
  await restart();
  assert.equal((await waitForJob(recoverId)).status, 'completed');
  assert.equal(calls.length, count);
});
