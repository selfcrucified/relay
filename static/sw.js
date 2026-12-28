const CACHE='relay-shell-0.3.1';
const SHELL=['/','/index.html','/app.js','/style.css','/app.js?v=0.3.1','/style.css?v=0.3.1','/manifest.webmanifest','/icon-192.png','/icon-512.png','/inter.woff2'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('relay-shell-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/'))return;
  if(e.request.mode==='navigate'){e.respondWith(fetch(e.request).catch(()=>caches.match('/')));return;}
  if(SHELL.includes(u.pathname))e.respondWith(caches.match(e.request).then(c=>c||fetch(e.request)));
});
