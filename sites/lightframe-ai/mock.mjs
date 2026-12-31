import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export function simulated() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('drizzle/0000_video_jobs.sql', 'utf8'));
  const objects = new Map();
  let mp4;
  const env = {
    DB: { prepare(sql) {
      const st = db.prepare(sql);
      return { bind(...args) {
        return {
          first: async () => st.get(...args),
          all: async () => ({ results:st.all(...args) }),
          run: async () => ({ meta:st.run(...args) })
        };
      }};
    }},
    BUCKET: {
      head: async key => objects.has(key) && {size:objects.get(key).length},
      put: async (key, stream) => objects.set(key, Buffer.from(await new Response(stream).arrayBuffer())),
      get: async (key,{range:{offset,length}}) => ({body:objects.get(key).subarray(offset,offset+length)})
    },
    CODEX_API_KEY:'local-test-analysis', QIANWEN_API_KEY:'local-test-video',
    OPENAI_MODEL:'test', QIANWEN_MODEL:'happywan',
  };
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor(expected) {
      let bytes = 0;
      super({
        transform(part, controller) { bytes += part.length; controller.enqueue(part); },
        flush() { if (bytes !== expected) throw new Error('Invalid upload length'); }
      });
    }
  };
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    const body = typeof init.body==='string' ? JSON.parse(init.body) : init.body;
    calls.push({pathname,body});
    if (pathname === '/api/v1/uploads') return Response.json({data:{
      upload_host:'https://mock.invalid/oss',upload_dir:'example/temp',signature:'example',
      oss_access_key_id:'example',policy:'mock'
    }});
    if (pathname === '/oss') {
      const data = await new Response(body,{headers:init.headers}).formData();
      calls.at(-1).size = data.get('file').size;
      return new Response('');
    }
    if (pathname === '/v1/chat/completions') return Response.json({choices:[{message:{content:'云层流动。'}}]});
    if (pathname.endsWith('video-synthesis')) return Response.json({output:{task_id:'test-task'}});
    if (pathname.endsWith('/tasks/test-task')) return Response.json({output:{task_status:'SUCCEEDED',video_url:'https://mock.invalid/sample'}});
    if (pathname === '/sample') {
      mp4 ??= execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=480x270:rate=24','-t','2',
        '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
      return new Response(mp4,{headers:{'Content-Type':'video/mp4'}});
    }
    return new Response(null,{status:404});
  };
  return {env,db,objects,calls};
}
