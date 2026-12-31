import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './dist/server/index.js';
import { simulated } from './mock.mjs';
const origin = 'https://test.invalid';
const {env,db,calls,objects} = simulated();
const pending = [];
const ctx = {waitUntil(p) {pending.push(p);}};

async function send(path, data, user='owner', extra={}, method) {
  let body = data;
  const headers = new Headers({origin,'x-lightframe':'1'});
  if (user) headers.set('oai-authenticated-user-id',user);
  if (data && !Buffer.isBuffer(data)) {
    body = JSON.stringify(data);
    headers.set('Content-Type','application/json');
  }
  if (body) headers.set('content-length',Buffer.byteLength(body));
  for (const [key,value] of Object.entries(extra)) headers.set(key,value);
  return worker.fetch(new Request(origin + path, {method:method || (body?'POST':'GET'),headers,body}),env,ctx);
}
const route = '/api/videos';
const input = {prompt:'云',resolution:'480P',ratio:'16:9',duration:2,files:[]};

test('入口、静态资源、私有身份与跨站拒绝',async()=>{
  assert.match(await (await send('/')).text(), /一键成片/);
  for(const asset of ['app.js','style.css','logo.svg','sky.webp','ideas.webp']) assert.equal((await send('/'+asset)).status,200);
  assert.equal((await send(route,null,null)).status,401);
  assert.equal((await send(route,input,'owner',{origin:'https://other.invalid'})).status,403);
  assert.equal((await send(route,{...input,prompt:''})).status,400);
  assert.equal((await send('/.env.local')).status,404);
  assert.equal(calls.length,0);
});
test('原片流式上传、抽帧分析、去重、按用户归档、分段播放及下载', async()=>{
  const refMovie = Buffer.from(await (await fetch('https://mock.invalid/sample')).arrayBuffer());
  const upload = await send('/api/materials',refMovie,'owner',{'content-type':'video/mp4'});
  assert.equal(upload.status,200);
  assert.equal(calls.at(-1).size,refMovie.length);
  const {ref} = await upload.json();
  const frames = Array(4).fill('data:image/jpeg;base64,/9j/2Q==');
  const res = await send(route,{...input,files:[{type:'video',ref,frames}]});
  assert.equal(res.status,202);
  const job = await res.json();
  assert.equal(job.status,'queued',job.error);
  assert.equal(calls.at(-2).body.messages[1].content.filter(p=>p.type==='image_url').length,4);
  assert.equal(calls.at(-1).body.input.media[0].url,ref);
  assert.equal((await send(route,input)).status,409);
  assert.deepEqual(await (await send(route,null,'someone')).json(),[]);
  const record=db.prepare('SELECT * FROM video_jobs').get();
  assert.equal(record.provider_task_id,'test-task');
  assert.doesNotMatch(JSON.stringify(record), /base64|oss:|local-test/);
  await Promise.all([send(route),send(route)]);
  await Promise.all(pending);
  const [done] = await (await send(route)).json();
  assert.equal(done.status,'completed',done.error);
  assert.equal(objects.size,1);
  assert.equal((await send(done.videoUrl,null,'someone')).status,404);
  assert.equal((await send(route+'/'+job.id,null,'someone')).status,404);
  const download = await send(done.videoUrl+'?download=1');
  assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),refMovie);
  const range = await send(done.videoUrl,null,'owner',{range:'bytes=0-511'});
  assert.equal(range.status,206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()),refMovie.subarray(0,512));
  assert.equal((await send(done.videoUrl,null,'owner',{range:'bytes=99999999-'})).status,416);
  assert.equal(calls.filter(c=>c.pathname.endsWith('video-synthesis')).length,1);
  assert.equal(calls.filter(c=>c.pathname.endsWith('tasks/test-task')).length,1);
});
test('重新查询不会重新提交付费任务',async()=>{
  const job = await (await send(route,input)).json();
  db.prepare("UPDATE video_jobs SET status='failed',can_resume=1 WHERE id=?").run(job.id);
  const count = calls.length;
  const retry = route+'/'+job.id+'/resume';
  assert.equal((await send(retry,{},'someone')).status,404);
  assert.equal((await send(retry,{})).status,202);
  assert.equal((await send(retry,{})).status,409);
  await send(route);
  await Promise.all(pending);
  assert.equal((await (await send(route+'/'+job.id)).json()).status,'completed');
  assert.deepEqual(calls.slice(count).map(c=>c.pathname),['/api/v1/tasks/test-task','/sample']);
});
