const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DAY=86400000;
export function dashboardFilters(options={}){const mode=options.mode||'real',period=options.period||'all';return `<form id="dashboard-filter-form" class="dashboard-toolbar">${options.pilot?'<input type="hidden" name="mode" value="real">':`<label><span>Данные</span><select name="mode"><option value="real" ${mode==='real'?'selected':''}>Мои проверки</option><option value="demo" ${mode==='demo'?'selected':''}>Демонстрация</option></select></label>`}<fieldset class="period-filter"><legend>Период</legend><div class="period-buttons">${[['month','30 дней'],['quarter','90 дней'],['year','Год'],['all','Всё время'],['custom','Указать период']].map(([v,label])=>`<label class="period-button"><input type="radio" name="period" value="${v}" ${v===period?'checked':''}><span>${label}</span></label>`).join('')}</div></fieldset><div class="date-filter" data-custom-period ${period==='custom'?'':'hidden'}><label><span>С</span><input type="date" name="from" value="${esc(options.from||'')}"></label><label><span>По</span><input type="date" name="to" value="${esc(options.to||'')}"></label><button class="btn compact" type="submit">Применить</button></div></form>`;}
export function selectPeriod(items,options={},now=Date.now()){
 let start=-Infinity,end=Infinity;if(options.period==='month')start=now-30*DAY;if(options.period==='quarter')start=now-90*DAY;if(options.period==='year')start=now-365*DAY;
 if(options.period==='custom'){if(!/^\d{4}-\d{2}-\d{2}$/.test(options.from||'')||!/^\d{4}-\d{2}-\d{2}$/.test(options.to||''))return [];start=new Date(options.from+'T00:00:00').getTime();end=new Date(options.to+'T00:00:00').getTime()+DAY-1;if(start>end)return [];}
 return items.filter(x=>{const time=new Date(x.createdAt).getTime();return time>=start&&time<=end;});
}
export function demoActivity(now=Date.now()){
 // Explicit synthetic activity. These records never become real documents, runs or AI inputs.
 return Array.from({length:24},(_,i)=>({id:'illustration-'+i,createdAt:new Date(now-(i*4+1)*DAY).toISOString(),status:i<3?'running':i===3?'failed':'completed',confirmed:i<4?0:(i%4)+1,pending:i<4?0:i%3,rejected:i<4?0:i%2}));
}
const metric=(label,value,note='')=>`<article class="card metric-tile"><p>${esc(label)}</p><strong>${value}</strong>${note?`<small>${esc(note)}</small>`:''}</article>`;
function activityChart(items,{expert=false,conclusions=false}={}){let reference=Date.now();if(items.length)reference=Math.max(...items.map(x=>new Date(x.createdAt).getTime()));const bins=Array.from({length:8},(_,i)=>{const a=reference-(7-i)*7*DAY-7*DAY,b=a+7*DAY;return{date:new Date(b).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'}),value:items.filter(x=>new Date(x.createdAt).getTime()>a&&new Date(x.createdAt).getTime()<=b).length};}),max=Math.max(1,...bins.map(x=>x.value)),official=!expert&&!conclusions;return `<section class="card activity-card${official?' official-activity':''}"><h2>${conclusions?'Мои заключения по неделям':expert?'Запросы экспертизы':'Запуски проверок НПА'}</h2><p class="muted">По неделям · 8 недель до последнего события</p><p class="muted">${conclusions?'Количество подготовленных заключений, шт.':expert?'Количество запросов, шт.':'Количество запусков, шт. · повторная проверка считается отдельным запуском'}</p><svg viewBox="${official?'0 0 520 124':'0 0 520 210'}" role="img" aria-label="${esc(bins.map(x=>x.date+': '+x.value+(conclusions?' заключений':expert?' запросов':' запусков')).join('; '))}"><line x1="15" y1="${official?99:171}" x2="505" y2="${official?99:171}" stroke="#d9dde1"/>${bins.map((b,i)=>{const height=(official?72:125)*b.value/max,x=23+i*61,base=official?98:170;return `<rect x="${x}" y="${base-height}" width="32" height="${height}" rx="3" fill="#b84d16"><title>${b.date}: ${b.value} ${conclusions?'заключений':expert?'запросов экспертизы':'запусков проверок НПА'}</title></rect><text x="${x+16}" y="${base-12-height}" text-anchor="middle">${b.value}</text><text x="${x+16}" y="${official?118:196}" text-anchor="middle">${b.date}</text>`;}).join('')}${official&&items.length?`<polyline class="activity-trend" fill="none" stroke-width="1.8" points="${bins.map((b,i)=>[39+i*61,98-72*b.value/max].join(',')).join(' ')}"/>`:''}</svg></section>`;}
function explanation(demo){return demo?'<div class="demo-banner"><strong>Демонстрационные показатели</strong><p>Учебная активность для знакомства с дашбордом. Эти цифры не относятся к вашим документам или реальным пользователям. Переключите «Данные» на «Мои проверки», чтобы увидеть свои результаты.</p></div>':'';}
export function officialDashboard(db,cases,options={}){
 const demo = (options.mode || 'real') === 'demo';
 const realDocuments = db.documents.filter(d => !d.sample);
 const runs = selectPeriod(demo ? demoActivity() : realDocuments.flatMap(d => d.runs.filter(r => r.mode === 'api')), options);
 const docs = demo ? runs : selectPeriod(realDocuments, options);
 const officialCases = selectPeriod(cases.filter(c => !c.isDemo && c.role === 'official'), options);
 const running = runs.filter(r => r.status === 'running').length;
 const completed = runs.filter(r => r.status === 'completed').length;
 const forwarded = demo ? runs.filter(r => r.status === 'completed' && r.pending > 0).length
   : officialCases.filter(c => ['waiting', 'reviewing'].includes(c.status)).length;
 const conclusions = demo ? runs.filter(r => r.status === 'completed' && r.pending === 0).length
   : officialCases.filter(c => c.receivedConclusions?.length || c.status === 'confirmed').length;

 return `<div class="stack">${recentActions(db,cases)}${dashboardFilters(options)}${explanation(demo)}<div class="metric-grid">${metric('Загружено документов', docs.length)}${metric('ИИ: в работе / готово', running + ' / ' + completed, 'Запуски анализа')}${metric('Передано эксперту', forwarded, 'Дела в ожидании и в работе')}${metric('Подтверждено экспертом', conclusions, 'Заключения')}</div>${activityChart(runs)}</div>`;
}
export function expertDashboard(cases,options={}){
 const demo=(options.mode||'real')==='demo';
 const own=demo?demoActivity().map((r,i)=>({...r,status:i<4?'reviewing':i<6?'waiting':'confirmed',confirmedAt:i>=6?r.createdAt:null})):cases.filter(c=>!c.isDemo&&c.role==='expert');
 const rows=selectPeriod(own,options),done=rows.filter(r=>r.status==='confirmed').length;
 // Count one prepared conclusion per case, including a confirmed version followed by a new draft.
 const conclusions=selectPeriod(own.filter(c=>c.confirmedAt).map(c=>({...c,createdAt:c.confirmedAt})),options);
 return `<div class="stack">${dashboardFilters(options)}${explanation(demo)}<section class="card expert-conclusion-summary" aria-labelledby="my-conclusions-title"><div><h2 id="my-conclusions-title">Мои заключения</h2><p class="muted">Подготовлено за выбранный период · по дате подтверждения</p><p class="muted">Одна экспертиза — одно заключение, независимо от числа версий.</p></div><div class="conclusion-total"><svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 5h17l8 8v30H12z"/><path d="M29 5v9h8M18 22h13M18 28h13m-13 7 4 4 8-8"/></svg><strong>${conclusions.length}</strong><span>заключений</span></div></section><div class="metric-grid">${metric('Запросов экспертизы',rows.length)}${metric('На рассмотрении',rows.filter(r=>r.status==='reviewing').length)}${metric('Ожидают начала',rows.filter(r=>r.status==='waiting').length)}${metric('Дел с готовым заключением',done)}</div><div class="dashboard-charts">${activityChart(conclusions,{conclusions:true})}${activityChart(rows,{expert:true})}</div></div>`;
}


export function recentActions(db,cases=[]){
 const events=[],seen=new Set();
 const add=(at,label,d,href,identity=[d.id,href,label,at])=>{const time=Date.parse(at),key=JSON.stringify(identity);if(Number.isFinite(time)&&!seen.has(key)){seen.add(key);events.push({at,time,label,name:d.name,href});}};
 for(const d of db.documents||[]){
  if(d.sample)continue;
  const history='#history/'+encodeURIComponent(d.id);
  add(d.createdAt,'Документ загружен',d,history);
  for(const v of d.versions||[])if(v.number>1)add(v.createdAt,'Добавлена версия '+v.number,d,history);
  for(const r of d.runs||[]){
   const target='#results/'+encodeURIComponent(r.id);
   add(r.createdAt,'Проверка запущена',d,target);
   if(r.finishedAt)add(r.finishedAt,({completed:'Проверка завершена',failed:'Ошибка проверки',cancelled:'Проверка остановлена'})[r.status]||'Проверка обновлена',d,target);
   for(const f of r.findings||[])if(f.decision?.savedAt){
    const index=r.findings.findIndex(item=>item.id===f.id);
    const label='Сохранено решение специалиста · замечание № '+(index+1)+(f.point?' · п. '+f.point:'');
    add(f.decision.savedAt,label,d,'#run/'+encodeURIComponent(r.id)+'/'+index,[d.id,r.id,f.id,f.decision.revision,f.decision.savedAt]);
   }
  }
 }
 const seenConclusions=new Set();
 for(const c of cases){
  if(c.role!=='official')continue;
  const d=(db.documents||[]).find(d=>!d.sample&&(d.runs||[]).some(r=>r.id===c.runId));
  if(!d)continue;
  for(const v of c.receivedConclusions||[]){
   const key=JSON.stringify([c.id,v.number]);if(seenConclusions.has(key))continue;seenConclusions.add(key);
   add(v.confirmedAt,'Получено заключение эксперта',d,'#expert-case/'+encodeURIComponent(c.id)+'/conclusion-'+v.number);
  }
 }
 events.sort((a,b)=>b.time-a.time||a.href.localeCompare(b.href)||a.label.localeCompare(b.label));
 return `<section class="card recent-actions"><h2>Последние действия</h2>${events.length?`<ul class="recent-actions-list">${events.slice(0,2).map(e=>`<li><a href="${esc(e.href)}"><strong>${esc(e.name)}</strong><span>${esc(e.label)}</span><time datetime="${esc(e.at)}">${esc(new Date(e.time).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}))}</time></a></li>`).join('')}</ul>`:'<p class="muted">Здесь появятся последние действия с вашими документами.</p>'}</section>`;
}
