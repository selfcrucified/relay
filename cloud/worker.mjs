// RELAY cloud bridge: authenticated request forwarding, no telemetry persistence.
const GET_PATHS = new Set(['/api/status','/api/processes','/api/apps','/api/events','/api/history']);
const MAX_REQUEST = 4096;
const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_PENDING = 24;
const ALLOWED_STATUS = new Set([200,400,401,404,415,503]);
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
export function json(status, data) {
  return new Response(JSON.stringify(data), {status, headers: {
    'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'
  }});
}
export function authorized(request, secret) {
  if(typeof secret !== 'string' || secret.length < 32) return false;
  const actual = request.headers.get('Authorization') || '';
  const expected = 'Bearer ' + secret;
  if(actual.length !== expected.length) return false;
  let diff=0;
  for(let i=0;i<expected.length;i++) diff |= actual.charCodeAt(i)^expected.charCodeAt(i);
  return diff===0;
}
export function permitted(method,path) {
  return (method==='GET' && GET_PATHS.has(path)) || (method==='POST' && path==='/api/action');
}
async function requestBody(request) {
  if(request.method!=='POST') return null;
  if((request.headers.get('content-type')||'').split(';')[0]!=='application/json') throw new Error('type');
  const length=request.headers.get('content-length');
  if(length!==null && (!/^\d+$/.test(length)||Number(length)>MAX_REQUEST))throw new Error('size');
  // Stream to enforce the bound even with chunked requests.
  if(!request.body)throw new Error('body');
  const reader=request.body.getReader(), chunks=[];let total=0;
  try {
    while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX_REQUEST){await reader.cancel();throw new Error('size')}chunks.push(value)}
  } finally {reader.releaseLock()}
  const bytes=new Uint8Array(total);let pos=0;for(const c of chunks){bytes.set(c,pos);pos+=c.byteLength}
  const parsed=JSON.parse(new TextDecoder().decode(bytes));
  if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')throw new Error('body');
  return parsed;
}
function securityHeaders(response) {
  const h=new Headers(response.headers);
  h.set('Content-Security-Policy',CSP);
  h.set('X-Content-Type-Options','nosniff');
  h.set('Referrer-Policy','no-referrer');
  h.set('X-Frame-Options','DENY');
  h.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers:h});
}
export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(url.pathname==='/bridge') {
      if(!authorized(request,env.RELAY_AGENT_KEY))return json(401,{error:'Unauthorized'});
      if(request.method!=='GET'||request.headers.get('Upgrade')?.toLowerCase()!=='websocket')return json(426,{error:'WebSocket required'});
      return env.RELAY_BROKER.get(env.RELAY_BROKER.idFromName('primary')).fetch(request);
    }
    if(url.pathname.startsWith('/api/')) {
      if(!authorized(request,env.RELAY_UI_KEY))return json(401,{error:'Неверный ключ удалённого доступа.'});
      if(!permitted(request.method,url.pathname)||url.search) return json(404,{error:'Маршрут недоступен.'});
      // Reject browser requests sent by another website; ordinary same-origin requests are permitted.
      const origin=request.headers.get('Origin');
      if(origin!==null&&origin!==url.origin)return json(403,{error:'Запрос из другого источника запрещён.'});
      let body;
      try{body=await requestBody(request)}catch(e){return json(400,{error:'Некорректный запрос.'})}
      const internal=new Request('https://relay.internal/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method:request.method,path:url.pathname,body})});
      return env.RELAY_BROKER.get(env.RELAY_BROKER.idFromName('primary')).fetch(internal);
    }
    if(request.method!=='GET'&&request.method!=='HEAD')return json(405,{error:'Method not allowed'});
    if(!['/','/index.html','/app.js','/style.css','/manifest.webmanifest','/sw.js','/icon-192.png','/icon-512.png','/inter.woff2'].includes(url.pathname))return json(404,{error:'Not found'});
    return securityHeaders(await env.ASSETS.fetch(request));
  }
};
// WebSocket hibernation API: inactive agent sockets do not require a continuously active isolate.
// Outstanding browser requests and responses are kept only in the DO's volatile memory.
export class RelayBroker {
  constructor(ctx, env) {this.ctx=ctx;this.env=env;this.pending=new Map()}
  async fetch(request) {
    const url=new URL(request.url);
    if(url.pathname==='/bridge') {
      if(!authorized(request,this.env.RELAY_AGENT_KEY))return json(401,{error:'Unauthorized'});
      if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket')return json(426,{error:'WebSocket required'});
      // A reconnect replaces only the previously authenticated agent.
      for(const old of this.ctx.getWebSockets('agent')) {
        this.failSocket(old,'Агент переподключается.');
        try{old.close(1000,'Replaced')}catch{}
      }
      const [client,server]=Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server,['agent']);
      return new Response(null,{status:101,webSocket:client});
    }
    if(url.pathname!=='/request'||request.method!=='POST')return json(404,{error:'Not found'});
    const message=await request.json();
    if(!permitted(message.method,message.path))return json(404,{error:'Not found'});
    const socket=this.ctx.getWebSockets('agent').find(s=>s.readyState===1);
    if(!socket)return json(503,{error:'Dude не подключён к удалённому мосту.'});
    if(this.pending.size>=MAX_PENDING)return json(503,{error:'Агент занят. Повторите позже.'});
    const id=crypto.randomUUID();
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.pending.delete(id);resolve(json(503,{error:'Ответ агента не получен. Не повторяйте опасную команду автоматически.'}))},12000);
      this.pending.set(id,{socket,resolve,timer});
      try{socket.send(JSON.stringify({id,method:message.method,path:message.path,body:message.body}))}
      catch{clearTimeout(timer);this.pending.delete(id);resolve(json(503,{error:'Связь с агентом потеряна.'}))}
    });
  }
  failSocket(socket,error) {
    for(const [id,p] of this.pending) {
      if(p.socket!==socket)continue;
      clearTimeout(p.timer);this.pending.delete(id);p.resolve(json(503,{error}));
    }
  }
  async webSocketMessage(socket,message) {
    if(typeof message!=='string'||message.length>MAX_RESPONSE)return;
    let payload;
    try{payload=JSON.parse(message)}catch{return}
    if(!payload||typeof payload.id!=='string'||!ALLOWED_STATUS.has(payload.status)||payload.data===undefined)return;
    const pending=this.pending.get(payload.id);
    // Never let an old/replaced socket satisfy another agent's requests.
    if(!pending||pending.socket!==socket)return;
    clearTimeout(pending.timer);this.pending.delete(payload.id);
    pending.resolve(json(payload.status,payload.data));
  }
  async webSocketClose(socket){this.failSocket(socket,'Агент отключился.')}
  async webSocketError(socket){this.failSocket(socket,'Ошибка связи с агентом.')}
}
