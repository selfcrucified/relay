'use strict';
const $=id=>document.getElementById(id);
let token=localStorage.getItem('relay-token')||'', connected=false, snapshot=null, processes=[], apps=[], events=[], view='overview', pending=null, running=false, toastTimer, lastKey=token;
const text=(id,value)=>{$(id).textContent=value};
const gb=n=>Number.isFinite(n)?(n/1024**3).toFixed(1)+' ГБ':'—';
const pct=n=>Number.isFinite(n)?Math.round(n):null;
const bytes=n=>n==null?'—':n>=1024**2?(n/1024**2).toFixed(1)+' МБ/с':(n/1024).toFixed(1)+' КБ/с';
const uptime=n=>n==null?'—':Math.floor(n/86400)+' д '+Math.floor(n%86400/3600)+' ч '+Math.floor(n%3600/60)+' мин';
function switchView(name){
 view=name;document.querySelectorAll('.view').forEach(el=>el.classList.toggle('active',el.id===name));
 document.querySelectorAll('.nav button').forEach(el=>{el.classList.toggle('selected',el.dataset.view===name);el.setAttribute('aria-current',el.dataset.view===name?'page':'false')});
 window.scrollTo(0,0);
 if(name==='processes') renderProcesses();if(name==='control')renderControl();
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
 renderProcesses();renderControl();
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
  const data=await api('status');if(key!==token)return;
  snapshot=data;connected=true;render();
  const results=await Promise.allSettled([api('processes'),api('apps'),api('events')]);if(key!==token)return;
  processes=results[0].status==='fulfilled'?results[0].value:[];apps=results[1].status==='fulfilled'?results[1].value:[];events=results[2].status==='fulfilled'?results[2].value:[];
  render();if(manual)toast('Данные обновлены');
 }catch(e){if(key===token){connected=false;snapshot=null;processes=[];apps=[];events=[];render();if(manual)toast(e.message==='Failed to fetch'?'Агент недоступен':e.message)}}
 finally{running=false;if(key!==token&&token)refresh()}
}
$('token').value=token;
$('connect').addEventListener('click',()=>{token=$('token').value.trim();if(!token){toast('Введите ключ');return}if($('remember').checked)localStorage.setItem('relay-token',token);else localStorage.removeItem('relay-token');connected=false;render();refresh(true)});
$('disconnect').addEventListener('click',()=>{token='';$('token').value='';localStorage.removeItem('relay-token');connected=false;snapshot=null;processes=[];apps=[];events=[];render();toast('Ключ удалён')});
function confirmAction(title,message,body){if(!connected)return;pending=body;text('confirm-title',title);text('confirm-message',message);$('confirm-dialog').showModal()}
$('cancel-confirm').addEventListener('click',()=>{$('confirm-dialog').close();pending=null});
$('confirm-dialog').addEventListener('cancel',()=>pending=null);
$('accept-confirm').addEventListener('click',()=>{const body=pending;pending=null;$('confirm-dialog').close();if(body)execute(body)});
document.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>{const a=b.dataset.action;if(a==='cancel_power'){execute({action:a});return}const labels={lock:'Заблокировать экран?',restart:'Перезагрузить Dude?',shutdown:'Выключить Dude?'};confirmAction(labels[a],a==='lock'?'Экран ПК будет заблокирован.':'Команда выполнится через 30 секунд. Сохраните открытые файлы.',{action:a,confirm:true})}));
async function execute(body){if(!connected){toast('Нет подключения');return}try{const result=await api('action',body);toast(result.message);await refresh()}catch(e){toast(e.message)}}
text('secure-info',window.isSecureContext?'Защищённый контекст доступен.':'Для полноценной установки нужен доверенный HTTPS.');
if('serviceWorker'in navigator&&window.isSecureContext)navigator.serviceWorker.register('/sw.js').catch(()=>text('secure-info','Не удалось зарегистрировать офлайн-режим.'));
render();refresh();setInterval(()=>{if(!document.hidden)refresh()},3000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
