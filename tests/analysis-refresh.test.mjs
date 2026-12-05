import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
test('Only the visible running analysis polls every 30 seconds; completion stops polling without refreshing navigation',async()=>{
 const run={id:'current',status:'running',stages:{analyst:'running'}},state={statusChecks:new Map(),account:{id:'official'},busy:false,dirty:false};let page='documents',tick,requests=0,paints=0;
 const context={Date,esc:String,state,document:{hidden:false,getElementById:()=>({}),querySelector:()=>({})},$:()=>({open:false}),route:()=>[page,'current'],currentToken:()=>page+'/current',locate:()=>({r:run}),setInterval:(fn,ms)=>{assert.equal(ms,1000);tick=fn;},api:async path=>{assert.equal(path,'runs/current/status');requests++;return {id:'current',status:'completed',stages:{analyst:'completed',reviewer:'skipped',editor:'skipped'},run:{...run,status:'completed'}};},renderAnalysis:()=>paints++,resultsPage:()=>'<section>Results</section>'};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('function analysisCheck(id)'),source.indexOf('\nfunction isAccessLink()')),context);
 await tick();assert.equal(requests,0);page='results';context.document.hidden=true;await tick();assert.equal(requests,0);context.document.hidden=false;state.dirty=true;await tick();assert.equal(requests,0);state.dirty=false;await tick();assert.equal(requests,1);assert.equal(paints,1);assert.equal(run.status,'completed');await tick();assert.equal(requests,1);
 assert.equal((source.match(/setInterval\(/g)||[]).length,1);assert.ok(!source.includes("B('refresh-status'"));
});

test('Slow replies, unchanged status, failed requests and recovery remain visible',async()=>{
 let now=100000,tick,resolve,reject;
 const run={id:'current',status:'running',stages:{analyst:'running'}},node={innerHTML:''};
 const state={statusChecks:new Map(),account:{id:'official'}};
 class Clock extends Date{static now(){return now;}}
 const context={Date:Clock,esc:String,state,document:{hidden:false,querySelector:selector=>selector==='[data-analysis-connection]'?node:{},getElementById:()=>({})},$:()=>({open:false}),route:()=>['results','current'],currentToken:()=> 'results/current',locate:()=>({r:run}),setInterval:fn=>{tick=fn;},api:()=>new Promise((yes,no)=>{resolve=yes;reject=no;}),renderAnalysis:()=>assert.fail('Unchanged status should not repaint the page'),resultsPage:()=>''};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('function analysisCheck(id)'),source.indexOf('\nfunction isAccessLink()')),context);
 let request=tick();assert.match(node.innerHTML,/Ожидаем ответ сервера/);
 resolve({...run});await request;assert.match(node.innerHTML,/Последнее успешное обновление:/);assert.match(node.innerHTML,/До следующего обновления: 30 с/);
 now+=30000;request=tick();reject(new Error('offline'));await request;
 assert.match(node.innerHTML,/Последний статус устарел/);assert.equal(state.statusChecks.get('current').lastSuccess,100000);
 now+=30000;request=tick();resolve({...run});await request;
 assert.doesNotMatch(node.innerHTML,/устарел/);assert.equal(state.statusChecks.get('current').lastSuccess,160000);
 now+=46000;context.document.hidden=true;await tick();context.document.hidden=false;
 assert.match(context.analysisConnection('current'),/устарел/);
});
