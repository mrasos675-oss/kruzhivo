import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';
import { CATALOG } from '../server/catalog.mjs';
const dir=await mkdtemp(join(tmpdir(),'kruzhivo-million-browser-'));
let providerCalls=0;
const fetcher=async (_url,opts)=>{
 providerCalls++;const payload=JSON.parse(JSON.parse(opts.body).messages.at(-1).content);
 const content=payload.task?{summary:'Обзор части документа.'}:{findings:[],coverage:CATALOG.factors.map(f=>({factorId:f.id,status:'none',note:'Тестовая проверка'})),limitations:[]};
 return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]}));
};
const app=await createApp({dataDir:dir,initialKey:'local-test-key',fetcher});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
try{
 let page=await browser.newPage();const errors=[];
 for(const length of [1000001,80001,1000000]){
  await page.close();page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/gov/new');await page.waitForSelector('[data-action=upload-switch][data-paste=true]');
  await page.click('[data-action=upload-switch][data-paste=true]');await page.waitForSelector('textarea[name=text]');
  assert.equal(await page.$eval('textarea[name=text]',e=>e.hasAttribute('maxlength')),false);
  await page.$eval('textarea[name=text]',(e,n)=>{e.value=('Я'.repeat(999)+'\n').repeat(Math.ceil(n/1000)).slice(0,n);e.dispatchEvent(new Event('input',{bubbles:true}));},length);
  assert.equal(await page.$eval('textarea[name=text]',e=>e.value.length),length);
  await page.$eval('[name=name]',e=>{e.value='Объём документа';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.select('[name=kind]','Постановление');await page.select('[name=source]','draft');
  await page.click('#upload-form button[type=submit]');
  if(length>1000000){await page.waitForFunction(()=>document.body.textContent.includes('Текст не обрезан'));assert.equal(await page.$eval('textarea[name=text]',e=>e.value.length),length);console.log('PASS browser: 1 000 001 rejected, full text retained');continue;}
  await page.waitForFunction(()=>location.pathname.endsWith('/prepare'));
  const d=(await app.store.read()).documents.find(d=>d.name==='Объём документа');assert.equal(d.versions[0].text.length,length);
  console.log('PASS browser → API → saved text: '+length);
  if(length===1000000){
   const r=await fetch(base+`/api/documents/${d.id}/runs`,{method:'POST',headers:{Origin:base,'content-type':'application/json','x-kruzhivo-client':'1'},body:JSON.stringify({versionId:d.versions[0].id,mode:'api'})});assert.equal(r.status,202);const {id}=await r.json();
   for(let i=0;i<100;i++){const run=(await app.store.read()).documents.find(x=>x.id===d.id).runs.find(x=>x.id===id);if(run.status!=='running'){assert.equal(run.status,'completed',run.error);assert.equal(run.documentProgress.processedCharacters,1000000);break;}await new Promise(r=>setTimeout(r,100));if(i===99)throw Error('Analysis did not finish');}
   const resultPage=await browser.newPage();resultPage.on('pageerror',e=>errors.push(e.message));await resultPage.goto(base+'/gov/checks/'+id);await resultPage.waitForFunction(()=>document.body.textContent.includes('Все части проанализированы'));await resultPage.screenshot({path:'/tmp/kruzhivo-million-browser.png',fullPage:false});await resultPage.close();
   assert.equal(providerCalls,64);console.log('PASS local model: 64 requests, all 1 000 000 characters, completeness visible');
  }
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();await app.close();await rm(dir,{recursive:true,force:true});}
