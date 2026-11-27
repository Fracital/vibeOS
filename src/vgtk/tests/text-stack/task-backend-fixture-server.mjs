// Test-only caller-scoped proc overlay, using the Task Manager owner's
// recorded-data helper. All other assets are served by the normal protected
// production HTTP server. Never modify the on-disk immutable stage.
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fixtureKernelSource} from '../../../xfce/taskmanager/taskmanager-proc-fixture.mjs';
const [fixturePath,rawPath,sitePath,portArg,upstreamArg]=process.argv.slice(2);
const port=Number(portArg),upstream=Number(upstreamArg);
assert([4690,4691,4692].includes(port)&&[4690,4691,4692].includes(upstream)&&port!==upstream);
const hash=b=>createHash('sha256').update(b).digest('hex');
const fixture=readFileSync(fixturePath),raw=readFileSync(rawPath);
assert.equal(hash(fixture),'4f997c9313bf3c53d7dd01c2af15166f5e64997874f5ae1d38d1a4c03c0c603e');
const {base}=JSON.parse(readFileSync(resolve(sitePath,'native/session.json'),'utf8'));
assert.equal(base,'/native/v/6c273dc74655011a/');
const path=base+'kernel-proc.mjs',body=Buffer.from(fixtureKernelSource(raw.toString('utf8'),JSON.parse(fixture)));
assert.equal(hash(raw),'b29bee4d843ae45d8606f072d71a46c1d9bba3b0433d841169d2cdf5bce5f48b');
console.log(JSON.stringify({fixtureSha256:hash(fixture),rawSha256:hash(raw),overlaySha256:hash(body),path,port,upstream,protectedAssetSha256:hash(readFileSync(resolve(sitePath,'.'+path)))}));
const server=createServer((req,res)=>{
 if(new URL(req.url,'http://localhost').pathname===path){
  res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Content-Length':body.length,'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'});res.end(body);return;
 }
 const proxied=request({hostname:'127.0.0.1',port:upstream,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
 proxied.on('error',e=>{if(!res.headersSent)res.writeHead(502);res.end(String(e));});req.pipe(proxied);
});
server.listen(port,'127.0.0.1');
