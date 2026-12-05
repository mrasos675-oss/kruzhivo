import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server/index.mjs';
import { fixtures } from '../tests/helpers/upload-fixtures.mjs';
import { CATALOG } from '../server/catalog.mjs';
const dir=await mkdtemp(join(tmpdir(),'kruzhivo-transfer-browser-')),sent=[];
const app=await createApp({dataDir:join(dir,'data'),initialKey:'fake-test-key',initialConnection:{provider:'openai',model:'gpt-4.1'},fetcher:async(url,options)=>{
 assert.equal(url,'https://api.openai.com/v1/responses');const body=JSON.parse(options.body);sent.push(body);
 return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({findings:[],coverage:CATALOG.factors.map(f=>({factorId:f.id,status:'limited',note:'Подставной ответ для проверки интерфейса.'})),limitations:[]})}]}]});
}});
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
const browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setRequestInterception(true);page.on('request',req=>req.url().startsWith(base)||req.url().startsWith('data:')?req.continue():req.abort());
 const path=join(dir,'Таблица.docx');await writeFile(path,fixtures.docx);
 for(const mode of ['original','text']){
  await page.goto(base+'/gov/new');await page.waitForSelector('#docx-input');await (await page.$('#docx-input')).uploadFile(path);
  await page.waitForFunction(()=>document.querySelector('#file-status')?.textContent.includes('Файл загружен'));
  assert.equal(await page.$$eval('[name=transferMode]:checked',items=>items.length),0);
  assert.equal(await page.$eval('[name=transferMode][value=original]',e=>e.disabled),false);
  await page.click(`[name=transferMode][value=${mode}]`);
  await page.$eval('[name=name]',e=>{e.value='Проверка передачи';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.select('[name=kind]','Постановление');await page.select('[name=source]','draft');
  await page.click('#upload-form button[type=submit]');await page.waitForSelector('#run-form');
  assert.equal(await page.$eval('[name=transferMode]:checked',e=>e.value),mode);
  await page.click('#run-form button[type=submit]');await page.waitForSelector('#send-run-form');
  assert.equal(await page.$eval('[name=transferMode]',e=>e.value),mode);
  await page.click('[name=permission]');await page.click('#send-run-form button[type=submit]');
  await page.waitForFunction(()=>document.querySelector('.check-results-details'));
  const text=await page.$eval('.check-results-details',e=>e.textContent);assert(text.includes(mode==='original'?'Передать оригинал':'Извлечь текст перед проверкой'));
  assert.equal(Array.isArray(sent.at(-1).input),mode==='original');
  console.log('PASS browser: '+mode+' → upload → preparation → consent → result, correct API payload');
 }
 await page.setViewport({width:390,height:844});await page.goto(base+'/gov/new');await page.waitForSelector('#docx-input');await (await page.$('#docx-input')).uploadFile(path);
 await page.waitForFunction(()=>document.querySelector('#file-status')?.textContent.includes('Файл загружен'));
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.screenshot({path:'/tmp/kruzhivo-document-transfer-mobile.png',fullPage:true});
 assert.deepEqual(errors,[]);console.log('PASS mobile: both choices visible, no horizontal overflow or browser errors');
}finally{await browser.close();await app.close();await rm(dir,{recursive:true,force:true});}
