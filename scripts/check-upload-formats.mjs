import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server/index.mjs';
import { fixtures } from '../tests/helpers/upload-fixtures.mjs';
const dir=await mkdtemp(join(tmpdir(),'kruzhivo-formats-browser-'));
const app=await createApp({dataDir:join(dir,'data'),initialKey:''});
await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 for(const [format,bytes] of Object.entries(fixtures)){
  const path=join(dir,'Документ.'+format);await writeFile(path,bytes);
  await page.goto(base+'/gov/new');await page.waitForSelector('#docx-input');
  await (await page.$('#docx-input')).uploadFile(path);
  await page.waitForFunction(()=>document.querySelector('#file-status')?.textContent.includes('Файл загружен'),{timeout:30000});
  await page.$eval('[name=name]',e=>{e.value='Проверка формата';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.select('[name=kind]','Постановление');
  if(await page.$('[name=source]'))await page.select('[name=source]','draft');
  assert.equal(await page.$$eval('[name=transferMode]:checked',items=>items.length),0);
  await page.click('[name=transferMode][value=text]');
  await page.click('#upload-form button[type=submit]');
  await page.waitForFunction(()=>location.pathname.endsWith('/prepare'),{timeout:15000});
  assert.match(await page.$eval('main',e=>e.textContent),/Проверка формата/);
  console.log('PASS browser: '+format+' selected → uploaded → saved → preview');
 }
 assert.deepEqual(errors,[]);
 await page.setViewport({width:390,height:844});await page.goto(base+'/gov/new');await page.waitForSelector('#docx-input');
 assert.equal(await page.$eval('#docx-input',e=>e.accept),'.pdf,.doc,.docx,.rtf,.odt');
 assert(!(await page.$eval('main',e=>e.textContent)).includes('3 МБ'));
 console.log('PASS mobile upload form: all formats, no size label');
}finally{await browser.close();await app.close();await rm(dir,{recursive:true,force:true});}
