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
 await page.goto(base+'/gov/new');await page.waitForSelector('#docx-input');await (await page.$('#docx-input')).uploadFile(path);
 await page.waitForFunction(()=>document.querySelector('#file-status')?.textContent.includes('Файл загружен'));
 assert.equal(await page.$$eval('[name=transferMode]',items=>items.length),0);
 await page.$eval('[name=name]',e=>{e.value='Проверка передачи';e.dispatchEvent(new Event('input',{bubbles:true}));});
 await page.select('[name=kind]','Постановление');await page.select('[name=source]','draft');
 await page.click('#upload-form button[type=submit]');await page.waitForSelector('#run-form');
 await page.click('#run-form button[type=submit]');await page.waitForSelector('#send-run-form');
 await page.click('[name=permission]');await page.click('#send-run-form button[type=submit]');
 await page.waitForFunction(()=>document.querySelector('.check-results-details'));
 const text=await page.$eval('.check-results-details',e=>e.textContent);assert(text.includes('Извлечь текст перед проверкой'));
 assert.equal(typeof sent.at(-1).input,'string');
 await page.setViewport({width:390,height:844});await page.goto(base+'/gov/new');await page.waitForSelector('#docx-input');await (await page.$('#docx-input')).uploadFile(path);
 await page.waitForFunction(()=>document.querySelector('#file-status')?.textContent.includes('Файл загружен'));
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.screenshot({path:'/tmp/kruzhivo-document-transfer-mobile.png',fullPage:true});
 assert.deepEqual(errors,[]);console.log('PASS mobile: automatic text transfer, no horizontal overflow or browser errors');
}finally{await browser.close();await app.close();await rm(dir,{recursive:true,force:true});}
