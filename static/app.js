'use strict';
const $=id=>document.getElementById(id);
let token=localStorage.getItem('relay-token')||'', connected=false, snapshot=null, processes=[], apps=[], events=[], view='overview', pending=null, running=false, toastTimer, lastKey=token;
let telemetryHistory=[], historyFetchedAt=0, historyError=false, lastConnectedAt=null, responseTime=null;
const text=(id,value)=>{$(id).textContent=value};
const gb=n=>Number.isFinite(n)?(n/1024**3).toFixed(1)+' ГБ':'—';
const pct=n=>Number.isFinite(n)?Math.round(n):null;
const bytes=n=>n==null?'—':n>=1024**2?(n/1024**2).toFixed(1)+' МБ/с':(n/1024).toFixed(1)+' КБ/с';
const uptime=n=>n==null?'—':Math.floor(n/86400)+' д '+Math.floor(n%86400/3600)+' ч '+Math.floor(n%3600/60)+' мин';
const historyMetrics={cpu:'CPU',ram:'RAM',gpu:'GPU',vram:'VRAM',temperature:'GPU · температура',down:'Входящий трафик',up:'Исходящий трафик'};
const clock=t=>new Date(t*1000).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
const isNetwork=k=>k==='down'||k==='up';
const formatHistory=(k,v)=>!Number.isFinite(v)?'—':isNetwork(k)?bytes(v):k==='temperature'?Math.round(v)+' °C':Math.round(v)+'%';
function renderConnection(){
 const status=connected&&Number.isFinite(responseTime)?'Ответ агента: '+Math.round(responseTime)+' мс':lastConnectedAt?'Последняя связь: '+new Date(lastConnectedAt).toLocaleTimeString('ru-RU'):'Нет связи с агентом';
 text('connection-detail',status);
}
function clearHistory(){
 telemetryHistory=[];historyFetchedAt=0;historyError=false;lastConnectedAt=null;responseTime=null;
}
function renderHistory(){
 const key=$('history-metric').value, duration=Number($('history-range').value);
 const end=Number(snapshot?.at), start=end-duration;
 const windowPoints=connected&&Number.isFinite(end)?telemetryHistory.filter(p=>p.at>=start&&p.at<=end):[];
 const points=windowPoints.filter(p=>Number.isFinite(p[key])&&p[key]>=0);
 const available=points.length>0;
 $('history-values').hidden=!available;$('history-plot').hidden=!available;$('history-empty').hidden=available;
 text('history-status',!connected?'Нет связи':historyError?'Не удалось обновить':points.length+' отсч.');
 if(!available){
  text('history-empty',!connected?'История появится после подключения':historyError?'Не удалось получить историю. Повторим автоматически.':telemetryHistory.length?'Нет данных по этому показателю за выбранный период':'Ждём первых отсчётов от агента…');
  $('history-line').setAttribute('d','');return;
 }
 const values=points.map(p=>p[key]), max=Math.max(...values), avg=values.reduce((a,b)=>a+b,0)/values.length;
 const ceiling=isNetwork(key)?Math.max(1024,Math.ceil(max/1024)*1024):key==='temperature'?Math.max(100,Math.ceil(max/20)*20):100;
 const label=v=>formatHistory(key,v);
 text('history-last',label(values[values.length-1]));text('history-avg',label(avg));text('history-max',label(max));
 text('history-high',label(ceiling));text('history-mid',label(ceiling/2));text('history-low',label(0));
 text('history-start',clock(start));text('history-end',clock(end));
 let d='',previous=null;
 for(const p of windowPoints){
  const v=p[key];
  if(!Number.isFinite(v)||v<0){previous=null;continue}
  const x=Math.max(0,Math.min(300,(p.at-start)/duration*300)), y=118-Math.max(0,Math.min(1,v/ceiling))*116;
  const join=previous!==null&&p.at>previous&&p.at-previous<=30;
  d+=(join?'L':'M')+x.toFixed(2)+' '+y.toFixed(2)+' ';
  if(!join)d+='l0.05 0 ';
  previous=p.at;
 }
 $('history-line').setAttribute('d',d);
 $('history-chart').setAttribute('aria-label',historyMetrics[key]+': '+points.length+' отсчётов. Максимум '+label(max)+', среднее '+label(avg));
}
$('history-metric').addEventListener('change',renderHistory);
$('history-range').addEventListener('change',renderHistory);
function refreshHistoryOnReturn(){if(Date.now()-historyFetchedAt>=15000)refresh()}
function switchView(name){
 view=name;document.querySelectorAll('.view').forEach(el=>el.classList.toggle('active',el.id===name));
 document.querySelectorAll('.nav button').forEach(el=>{el.classList.toggle('selected',el.dataset.view===name);el.setAttribute('aria-current',el.dataset.view===name?'page':'false')});
 window.scrollTo(0,0);
 if(name==='running-apps') renderRunningApps();if(name==='processes') renderProcesses();if(name==='control')renderControl();if(name==='overview'){renderHistory();refreshHistoryOnReturn()}
}
document.querySelectorAll('.nav button').forEach(b=>b.addEventListener('click',()=>switchView(b.dataset.view)));
$('go-settings').addEventListener('click',()=>switchView('settings'));
$('refresh').addEventListener('click',()=>refresh(true));
function toast(message){$('toast').hidden=false;text('toast',message);clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3600)}
async function api(path,body){
 if(!token)throw Error('Введите ключ подключения.');
 const ctl=new AbortController();const timeout=setTimeout(()=>ctl.abort(),15000);
 try{
  const headers={'Authorization':'Bearer '+token}; if(body)headers['Content-Type']='application/json';
  const r=await fetch('/api/'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,signal:ctl.signal,cache:'no-store'});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Ошибка агента');return data;
 }finally{clearTimeout(timeout)}
}
function metric(key,value,meta){const num=pct(value);const node=$(key);node.textContent=num==null?'—':num;const small=document.createElement('small');small.textContent='%';node.append(small);$(key+'-bar').style.width=num==null?'0%':Math.min(100,Math.max(0,num))+'%';text(key+'-meta',meta)}
function element(tag,klass,value){const el=document.createElement(tag);if(klass)el.className=klass;if(value!==undefined)el.textContent=value;return el}
function empty(container,msg){container.replaceChildren(element('div','empty',msg))}
function lineIcon(name){
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
 svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');use.setAttribute('href','#i-'+name);svg.append(use);return svg
}
function processIcon(name){const box=element('div','proc-icon');box.append(lineIcon(name));return box}
function osLabel(value){if(!value)return 'Windows · нет связи';return value.replace(/^Windows-(\d+)-([\d.]+)(?:-SP\d+)?$/,'Windows $1 · $2')}
function render(){
 const s=connected?snapshot:null;
 $('status-chip').classList.toggle('online',!!s);text('status-text',s?'Онлайн':'Офлайн');$('notice').hidden=!!s;
 $('notice').querySelector('strong').textContent=token?'Нет соединения с агентом':'Подключение не настроено';
 text('notice-copy',token?'Проверьте доступность ПК и ключ.':'Введите ключ для связи с ПК.');
 text('device-name',s?.device||'Dude');text('device-os',osLabel(s?.os));
 text('updated',s?new Date(s.at*1000).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'Нет данных');
 metric('cpu',s?.cpu.percent,s?.cpu.cores?s.cpu.cores+' потоков':'Процессор');
 metric('ram',s?.ram.percent,s?gb(s.ram.used)+' / '+gb(s.ram.total):'Оперативная память');
 metric('gpu',s?.gpu?.percent,s?.gpu?s.gpu.temperature+' °C · '+s.gpu.name:'Нет данных');
 const gpu=s?.gpu;metric('vram',gpu?gpu.memory_used/gpu.memory_total*100:null,gpu?gb(gpu.memory_used)+' / '+gb(gpu.memory_total):'Видеопамять');
 text('vpn-status',s?(s.network.vpn_interfaces.length?'VPN: интерфейс найден':'VPN: не обнаружен'):'VPN: неизвестно');
 text('down',bytes(s?.network?.download));text('up',bytes(s?.network?.upload));text('uptime','Аптайм: '+uptime(s?.uptime));
 const disks=$('disks');disks.className='card';if(!s?.disks?.length)empty(disks,s?'Нет доступных дисков':'Данные появятся после подключения');else{disks.replaceChildren();s.disks.forEach(d=>{const row=element('div','disk'),head=element('div','disk-head'),track=element('div','track'),bar=element('div');head.append(element('strong','',d.name),element('span','',gb(d.used)+' / '+gb(d.total)));bar.style.width=Math.max(0,Math.min(100,d.percent))+'%';track.append(bar);row.append(head,track);disks.append(row)})}
 renderConnection();renderHistory();renderProcesses();renderRunningApps();renderControl();
}
function renderProcesses(){
 const container=$('process-list'); if(!connected){text('process-count','Нет данных');empty(container,'Подключите агент');return}
 const q=$('process-search').value.toLowerCase(),sort=$('sort').value;
 const list=processes.filter(p=>p.name.toLowerCase().includes(q)||String(p.pid).includes(q)).sort((a,b)=>sort==='name'?a.name.localeCompare(b.name):b[sort]-a[sort]);
 text('process-count',list.length+' из '+processes.length+' процессов');container.replaceChildren();
 if(!list.length){empty(container,'Ничего не найдено');return}
 for(const p of list.slice(0,200)){const row=element('div','list-row'),main=element('div','list-main'),numbers=element('div','list-numbers',p.cpu.toFixed(1)+'%');main.append(element('strong','',p.name),element('div','','PID '+p.pid));numbers.append(element('small','',Math.round(p.ram/1024**2)+' МБ'));row.append(processIcon('cpu'),main,numbers);
 if(p.stoppable){const button=element('button','mini','Стоп');button.addEventListener('click',()=>confirmAction('Завершить '+p.name+'?', 'Несохранённые данные могут быть потеряны.',{action:'stop',pid:p.pid,started:p.started,confirm:true}));row.append(button)}
 container.append(row)}
}
$('process-search').addEventListener('input',renderProcesses);$('sort').addEventListener('change',renderProcesses);
function renderRunningApps(){
 const container=$('running-list'), list=connected?snapshot?.running_apps:null;
 if(!Array.isArray(list)){text('running-count','Нет данных');empty(container,connected?'Список окон недоступен':'Ожидание подключения');return}
 const q=$('running-search').value.toLowerCase();
 const filtered=list.filter(a=>[a.name,...a.windows].some(v=>v.toLowerCase().includes(q)));
 text('running-count',filtered.length+' из '+list.length+' приложений');container.replaceChildren();
 if(!filtered.length){empty(container,q?'Ничего не найдено':'Нет открытых окон');return}
 for(const a of filtered){
  const row=element('div','list-row'),main=element('div','list-main'),numbers=element('div','list-numbers',a.cpu.toFixed(1)+'%');
  main.append(element('strong','',a.name),element('div','app-window-title',a.windows.join(' · ')));
  numbers.append(element('small','',Math.round(a.ram/1024**2)+' МБ'));
  const button=element('button','mini','Закрыть');button.addEventListener('click',()=>confirmAction('Закрыть '+a.name+'?','Windows предложит сохранить изменения, если приложение это поддерживает.',{action:'close_app',pid:a.pid,started:a.started,confirm:true}));
  row.append(processIcon('app'),main,numbers);if(snapshot?.close_apps_enabled)row.append(button);container.append(row);
 }
}
$('running-search').addEventListener('input',renderRunningApps);
function renderControl(){
 const enabled=connected&&snapshot?.power_enabled;document.querySelectorAll('[data-action]').forEach(b=>b.disabled=!enabled);
 text('power-hint',!connected?'Команды недоступны без подключения.':enabled?'Выключение и перезагрузка выполняются с задержкой 30 секунд.':'Управление питанием выключено в настройках агента.');
 const appList=$('app-list');appList.replaceChildren();
 if(!connected||!apps.length)empty(appList,connected?'Нет разрешённых приложений':'Нет подключения');else for(const a of apps){const row=element('div','list-row'),main=element('div','list-main'),button=element('button','mini','Запуск');main.append(element('strong','',a.name));button.addEventListener('click',()=>execute({action:'launch',id:a.id}));row.append(processIcon('app'),main,button);appList.append(row)}
 const eventList=$('event-list');eventList.replaceChildren();if(!connected||!events.length)empty(eventList,connected?'Пока пусто':'Нет подключения');else for(const e of events){const row=element('div','list-row'),main=element('div','list-main');main.append(element('strong','',e.result),element('div','',new Date(e.at*1000).toLocaleString('ru-RU')));row.append(main);eventList.append(row)}
}
async function refresh(manual=false){
 if(running)return;if(!token){connected=false;render();if(manual)toast('Ключ подключения не задан');return}
 running=true;const key=token;
 try{
  const started=performance.now();const data=await api('status');if(key!==token)return;
  responseTime=performance.now()-started;lastConnectedAt=Date.now();
  snapshot=data;connected=true;render();
  const fetchHistory=view==='overview'&&Date.now()-historyFetchedAt>=15000;
  const results=await Promise.allSettled([api('processes'),api('apps'),api('events'),...(fetchHistory?[api('history')]:[])]);if(key!==token)return;
  if(fetchHistory){
   historyFetchedAt=Date.now();
   historyError=results[3].status!=='fulfilled'||!Array.isArray(results[3].value?.points);
   if(!historyError)telemetryHistory=results[3].value.points.filter(p=>p&&Number.isFinite(p.at)).sort((a,b)=>a.at-b.at).slice(-361);
  }
  processes=results[0].status==='fulfilled'?results[0].value:[];apps=results[1].status==='fulfilled'?results[1].value:[];events=results[2].status==='fulfilled'?results[2].value:[];
  render();if(manual)toast('Данные обновлены');
 }catch(e){if(key===token){connected=false;snapshot=null;historyFetchedAt=0;telemetryHistory=[];processes=[];apps=[];events=[];render();if(manual)toast(e.message==='Failed to fetch'?'Агент недоступен':e.message)}}
 finally{running=false;if(key!==token&&token)refresh()}
}
$('token').value=token;
$('connect').addEventListener('click',()=>{const newKey=$('token').value.trim();if(!newKey){toast('Введите ключ');return}if(newKey!==token)clearHistory();token=newKey;if($('remember').checked)localStorage.setItem('relay-token',token);else localStorage.removeItem('relay-token');connected=false;render();refresh(true)});
$('disconnect').addEventListener('click',()=>{token='';$('token').value='';localStorage.removeItem('relay-token');clearHistory();connected=false;snapshot=null;processes=[];apps=[];events=[];render();toast('Ключ удалён')});
function confirmAction(title,message,body){if(!connected)return;pending=body;text('confirm-title',title);text('confirm-message',message);$('confirm-dialog').showModal()}
$('cancel-confirm').addEventListener('click',()=>{$('confirm-dialog').close();pending=null});
$('confirm-dialog').addEventListener('cancel',()=>pending=null);
$('accept-confirm').addEventListener('click',()=>{const body=pending;pending=null;$('confirm-dialog').close();if(body)execute(body)});
document.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>{const a=b.dataset.action;if(a==='cancel_power'){execute({action:a});return}const labels={lock:'Заблокировать экран?',restart:'Перезагрузить Dude?',shutdown:'Выключить Dude?'};confirmAction(labels[a],a==='lock'?'Экран ПК будет заблокирован.':'Команда выполнится через 30 секунд. Сохраните открытые файлы.',{action:a,confirm:true})}));
async function execute(body){if(!connected){toast('Нет подключения');return}try{const result=await api('action',body);toast(result.message);await refresh()}catch(e){toast(e.message)}}
text('secure-info',window.isSecureContext?'Защищённый контекст доступен.':'Для полноценной установки нужен доверенный HTTPS.');
if('serviceWorker'in navigator&&window.isSecureContext)navigator.serviceWorker.register('/sw.js').catch(()=>text('secure-info','Не удалось зарегистрировать офлайн-режим.'));
render();refresh();setInterval(()=>{if(!document.hidden)refresh()},3000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
