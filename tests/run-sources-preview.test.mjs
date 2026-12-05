import test from 'node:test';
import assert from 'node:assert/strict';
import { includedSources, sourceSetKey } from '../shared/run-sources.mjs';
import { newRun, version } from '../server/store.mjs';
import { resumeRun } from '../server/run-stages.mjs';
const source = {id:'law',title:'Норма',active:true,verified:true,text:'Текст нормы',revision:'Редакция 1'};
test('Preview and new runs include only enabled verified texts with a revision',()=>{
 const sources=[source,{...source,id:'disabled',active:false},{...source,id:'unverified',verified:false},{...source,id:'link',text:''},{...source,id:'blank',revision:'  '}];
 const v=version('Документ'),doc={id:'doc',runs:[]};
 const run=newRun(doc,v,'api',sources,[],'model');
 assert.deepEqual(run.sources,includedSources(sources));assert.equal(run.sources.length,1);
 sources[0].text='Новая норма';assert.equal(run.sources[0].text,'Текст нормы');
 assert.notEqual(sourceSetKey(sources),sourceSetKey(run.sources));
});
test('Continuation keeps original source texts and revisions',()=>{
 const v=version('Документ'),doc={id:'doc',runs:[]};
 const previous=newRun(doc,v,'api',[source],[],'model');previous.status='failed';doc.runs.push(previous);
 const next=resumeRun(doc,previous,v);assert.deepEqual(next.sources,previous.sources);
 next.sources[0].revision='Другая редакция';assert.equal(previous.sources[0].revision,'Редакция 1');
});
