import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
test('Document status filter combines search with the displayed run and expert status',()=>{
 const state={expertCases:[],historySelection:{}},context={state,labels:{queued:'В очереди',running:'Выполняется',cancelled:'Остановлена'}};
 vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function documentRunState('),source.indexOf('function runErrorText('))+source.slice(source.indexOf('function selectedDocumentRun('),source.indexOf('function historyPage(')),context);
 const doc={id:'d',name:'Закон о бюджете',versions:[{id:'v'}],runs:[]};
 const match=(q,status)=>context.documentMatchesFilters(doc,q,status);
 assert.equal(match('бюджете','Не запущена'),true);
 assert.equal(match('другое','Не запущена'),false);
 assert.equal(match('','Передано эксперту'),false);
 for(const [status,label] of [['queued','В очереди'],['running','Выполняется'],['failed','Ошибка проверки'],['cancelled','Остановлена'],['completed','Анализ ИИ завершён']]){
  doc.runs=[{id:'r',versionId:'v',status,findings:[]}];assert.equal(match('закон',label),true);
 }
 doc.runs[0].findings=[{}];assert.equal(match('','Есть замечания'),true);
 state.expertCases=[{runId:'r',status:'requested'}];assert.equal(match('','Передано эксперту'),true);
 state.expertCases[0].status='confirmed';assert.equal(match('','Получено заключение эксперта'),true);
 assert.equal(match('','Есть замечания'),false);assert.equal(match('',''),true);
 doc.versions.push({id:'new'});assert.equal(match('','Не запущена'),true);
 state.historySelection.d={versionId:'v',runId:'r'};assert.equal(match('','Получено заключение эксперта'),true);
});
