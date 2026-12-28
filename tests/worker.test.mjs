import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{RelayBroker,authorized,permitted} from '../cloud/worker.mjs';
const ui='u'.repeat(43),agent='a'.repeat(43);
const request=(path,token=ui,body)=>new Request('https://relay.example.workers.dev'+path,{
  method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})
});
function environment() {
  let calls=0, forwarded;
  return {RELAY_UI_KEY:ui,RELAY_AGENT_KEY:agent,ASSETS:{fetch:async()=>new Response('shell')},
    RELAY_BROKER:{idFromName:name=>name,get:()=>({fetch:async req=>{calls++;forwarded=await req.json();return new Response('{"ok":true}',{status:200})}})},
    calls:()=>calls,forwarded:()=>forwarded};
}
test('roles fail closed and remain separate',async()=>{
 const env=environment();
 for(const token of ['',agent,'wrong'])assert.equal((await worker.fetch(request('/api/status',token),env)).status,401);
 assert.equal((await worker.fetch(request('/bridge',ui),env)).status,401);
 assert.equal((await worker.fetch(request('/bridge',agent),env)).status,426);
 assert.equal((await worker.fetch(request('/api/status'),{...env,RELAY_UI_KEY:undefined})).status,401);
 assert.equal(env.calls(),0);
});
test('allowlisted API only',async()=>{
 const env=environment();
 assert.equal((await worker.fetch(request('/api/status'),env)).status,200);
 assert.deepEqual(env.forwarded(),{method:'GET',path:'/api/status',body:null});
 assert.equal((await worker.fetch(request('/api/config'),env)).status,404);
 assert.equal((await worker.fetch(request('/api/status?url=evil'),env)).status,404);
 assert.equal((await worker.fetch(request('/api/status',ui,{a:1}),env)).status,404);
 const p=new Request('https://relay.example.workers.dev/api/action',{method:'POST',headers:{Authorization:'Bearer '+ui,'Content-Type':'application/json',Origin:'https://evil.test'},body:'{}'});
 assert.equal((await worker.fetch(p,env)).status,403);
 assert.equal((await worker.fetch(request('/api/action',ui,{action:'lock',confirm:true}),env)).status,200);
 assert.equal(env.forwarded().path,'/api/action');
 assert.equal((await worker.fetch(request('/api/action',ui,{x:'x'.repeat(5000)}),env)).status,400);
});
test('history is authenticated and read-only',async()=>{
 const env=environment();
 assert.equal((await worker.fetch(request('/api/history',''),env)).status,401);
 assert.equal((await worker.fetch(request('/api/history',agent),env)).status,401);
 assert.equal((await worker.fetch(request('/api/history'),env)).status,200);
 assert.deepEqual(env.forwarded(),{method:'GET',path:'/api/history',body:null});
 assert.equal((await worker.fetch(request('/api/history?window=100'),env)).status,404);
 assert.equal((await worker.fetch(request('/api/history',ui,{}),env)).status,404);
});
test('static shell protected by CSP, no config leak',async()=>{
 const env=environment();
 const shell=await worker.fetch(request('/',''),env);
 assert.equal(shell.status,200);assert.ok(shell.headers.get('Content-Security-Policy').includes("frame-ancestors 'none'"));
 assert.equal((await worker.fetch(request('/config.json',''),env)).status,404);
 assert.equal((await worker.fetch(request('/inter.woff2',''),env)).status,200);
});
test('broker returns offline, forwards one request, discards foreign socket response',async()=>{
 let sockets=[];
 let send;
 const socket={readyState:1,send:raw=>{send=JSON.parse(raw)}};
 const broker=new RelayBroker({getWebSockets:()=>sockets},{RELAY_AGENT_KEY:agent});
 const call=()=>new Request('https://relay.internal/request',{method:'POST',body:JSON.stringify({method:'GET',path:'/api/status',body:null})});
 assert.equal((await broker.fetch(call())).status,503);
 sockets=[socket];
 const promise=broker.fetch(call());await new Promise(r=>setTimeout(r,0));
 assert.ok(send.id);
 await broker.webSocketMessage({},JSON.stringify({id:send.id,status:200,data:{wrong:true}}));
 assert.equal(broker.pending.size,1);
 await broker.webSocketMessage(socket,JSON.stringify({id:send.id,status:200,data:{ok:true}}));
 const response=await promise;assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.equal(broker.pending.size,0);
});
test('disconnect fails pending requests; no command is queued',async()=>{
 let sent;const socket={readyState:1,send:raw=>{sent=JSON.parse(raw)}};
 const broker=new RelayBroker({getWebSockets:()=>[socket]},{});
 const call=new Request('https://relay.internal/request',{method:'POST',body:JSON.stringify({method:'POST',path:'/api/action',body:{action:'shutdown',confirm:true}})});
 const promise=broker.fetch(call);await new Promise(r=>setTimeout(r,0));
 assert.ok(sent.id);await broker.webSocketClose(socket);
 assert.equal((await promise).status,503);assert.equal(broker.pending.size,0);
});
