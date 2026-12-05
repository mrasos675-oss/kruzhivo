import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
test('Expert conclusion status requires a confirmed expert case, never AI completion alone',()=>{
 const state={expertCases:[]},context={state,esc:s=>s,labels:{}};
 vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function documentRunStatus('),source.indexOf('function runErrorText(')),context);
 const run={id:'r',status:'completed',findings:[]};
 assert.match(context.documentRunStatus(run),/Анализ ИИ завершён/);
 assert.doesNotMatch(context.documentRunStatus(run),/Получено заключение/);
 state.expertCases=[{runId:'other',status:'confirmed'}];
 assert.doesNotMatch(context.documentRunStatus(run),/Получено заключение/);
 state.expertCases=[{runId:'r',status:'reviewing'}];
 assert.match(context.documentRunStatus(run),/Передано эксперту/);
 state.expertCases[0].status='confirmed';
 assert.match(context.documentRunStatus(run),/Получено заключение эксперта/);
});
