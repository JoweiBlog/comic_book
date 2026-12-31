import { createServer } from 'node:http';
import { simulated } from './mock.mjs';
import worker from './dist/server/index.js';
const {env} = simulated();
const ctx = { waitUntil(p) { p.catch(console.error); } };
const server = createServer(async (req,res) => {
  const chunks=[];
  for await (const part of req) chunks.push(part);
  const request = new Request('http://127.0.0.1:3198' + req.url, {
    method:req.method, headers:{...req.headers,'oai-authenticated-user-id':'test-local'},
    body:chunks.length ? Buffer.concat(chunks) : undefined
  });
  const result = await worker.fetch(request,env,ctx);
  res.writeHead(result.status, Object.fromEntries(result.headers));
  res.end(Buffer.from(await result.arrayBuffer()));
});
server.listen(3198,'127.0.0.1',()=>console.log('Local http://127.0.0.1:3198/ (mock)'));
