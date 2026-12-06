import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
function fixture(){
 const run={id:'current',status:'running',stages:{analyst:'running'}},state={account:{id:'official'},busy:false,dirty:false};
 let page='results',tick,requests=0,paints=0,fail=false,complete=false;
 const events={};
 const context={state,Date,nextAnalysisPoll:0,document:{hidden:false,getElementById:()=>({}),querySelector:()=>({}),addEventListener:(name,fn)=>events[name]=fn},window:{addEventListener:(name,fn)=>events[name]=fn},$:()=>({open:false}),route:()=>[page,'current'],currentToken:()=>page+'/current',locate:()=>({r:run}),setInterval:(fn,ms)=>{if(ms===30000)tick=fn;else assert.equal(ms,1000);},api:async path=>{assert.equal(path,'runs/current/status');requests++;if(fail)throw Error('offline');return {run:{...run,status:complete?'completed':'running',findings:complete?[{id:'saved'}]:[]}};},renderAnalysis:()=>paints++,resultsPage:()=>'<section>Results</section>'};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('let pollingAnalysis=false;'),source.indexOf('\nfunction isAccessLink()')),context);
 return {state,run,context,events,tick:()=>tick(),page:value=>page=value,fail:value=>fail=value,complete:()=>complete=true,requests:()=>requests,paints:()=>paints};
}
test('Visible analysis polls at 30 seconds and consumes saved completion without another launch',async()=>{
 const f=fixture();f.page('documents');await f.tick();assert.equal(f.requests(),0);f.page('results');f.context.document.hidden=true;await f.tick();assert.equal(f.requests(),0);f.context.document.hidden=false;f.state.dirty=true;await f.tick();assert.equal(f.requests(),0);f.state.dirty=false;f.complete();await f.tick();assert.equal(f.run.status,'completed');assert.equal(f.run.findings[0].id,'saved');assert.ok(f.state.analysisSync.current.at);await f.tick();assert.equal(f.requests(),1);
});
test('Unchanged running status updates receipt time; failure preserves it and retry clears error',async()=>{
 const f=fixture();await f.tick();const at=f.state.analysisSync.current.at;assert.ok(at);f.fail(true);await f.tick();assert.equal(f.state.analysisSync.current.at,at);assert.equal(f.state.analysisSync.current.error,true);assert.equal(f.run.status,'running');f.fail(false);await f.context.updateAnalysisStatus();assert.equal(f.state.analysisSync.current.error,false);assert.equal(f.paints(),3);
});
test('Returning to a visible screen and regaining connection request current status',async()=>{
 const f=fixture();f.context.document.hidden=true;f.events.visibilitychange();assert.equal(f.requests(),0);f.context.document.hidden=false;f.events.visibilitychange();await new Promise(r=>setImmediate(r));assert.equal(f.requests(),1);f.events.focus();await new Promise(r=>setImmediate(r));assert.equal(f.requests(),2);f.events.online();await new Promise(r=>setImmediate(r));assert.equal(f.requests(),3);
});
test('Late response after navigation never changes the run or paints a different screen',async()=>{
 const f=fixture();let resolve;f.context.api=()=>new Promise(r=>resolve=r);const pending=f.tick();f.page('documents');resolve({run:{status:'completed'}});await pending;assert.equal(f.run.status,'running');assert.equal(f.paints(),0);
});
test('Failure notice retains successful time and exposes a manual status action',()=>{
 const context={state:{analysisSync:{r:{at:Date.now(),error:true}}},Date,esc:String,B:(action,label)=>`<button data-action="${action}">${label}</button>`};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('let nextAnalysisPoll'),source.indexOf('let pollingAnalysis=false;')),context);
 const html=context.analysisSyncNotice('r');assert.match(html,/Статус успешно получен:/);assert.match(html,/пока неизвестно/);assert.match(html,/data-action="refresh-status"/);
 // Manual status updates bypass perform(), which holds state.busy during mutations.
 assert.match(source,/\['refresh-status','sidebar-toggle'/);
});

test('Visible checks start a queued agent with a separate request',async()=>{
 const f=fixture(),requests=[];
 f.context.api=async(path,data)=>{
  requests.push([path,data]);
  return path.endsWith('/status')?{status:'running',pendingStep:'next-agent'}:{id:'current'};
 };
 await f.tick();
 assert.deepEqual(requests.map(([path,data])=>[path,data?.dispatchId]),[
  ['runs/current/status',undefined],['runs/current/advance','next-agent'],
 ]);
 assert.equal(f.paints(),1);
});

test('Historical part counts stay out of the check screens',()=>{
 const context={};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function documentProgress(r)'),source.indexOf("\ndocument.addEventListener('change',event=>{if(event.target.id==='document-status')")),context);
 const previous={status:'failed',documentProgress:{phase:'summary',completedParts:4,totalParts:5,processedCharacters:128000,totalCharacters:156587}};
 assert.equal(context.documentProgress(previous),'<p role="status">Подготовка документа к анализу.</p>');
 assert.match(context.documentProgress({analysisMode:'whole'}),/одним запросом/);
 assert.match(context.documentProgress({analysisMode:'halves',documentProgress:{phase:'analysis',completedParts:1}}),/Первая половина сохранена/);
});
