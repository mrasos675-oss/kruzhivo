import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../server/index.mjs';
import { zipFiles } from '../server/files.mjs';
import { extractDocument, documentTypes } from '../server/document-upload.mjs';
import { createCloudStore } from '../server/cloud-store.mjs';
import { createGithubStorage } from '../server/github-store.mjs';
import { fakeGithub } from './helpers/github.mjs';
import { roleAllowed } from '../server/account-auth.mjs';

import {fixtures,pdf} from './helpers/upload-fixtures.mjs';
const {docx}=fixtures;

for(const [format,bytes] of Object.entries({...fixtures,large:zipFiles({'word/document.xml':'<w:p>Постановление '+ 'А'.repeat(100000)+'</w:p>','padding.bin':Buffer.alloc(5*1024*1024)})}))test(format+' uploads, previews, saves and downloads unchanged',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'kruzhivo-formats-')),app=await createApp({dataDir:dir});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
 const call=async(path,b)=>{const r=await fetch(base+'/api/'+path,{method:'POST',headers:{Origin:base,'x-kruzhivo-client':'1','Content-Type':'application/json'},body:JSON.stringify(b)});const body=await r.json();assert(r.ok,JSON.stringify(body));return body;};
 try{
 const extension=format==='large'?'docx':format;
 const start=await call('uploads',{fileName:'Документ.'+extension.toUpperCase(),size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
 for(let o=0,i=0;o<bytes.length;o+=start.partBytes,i++)await call(`uploads/${start.id}/parts`,{index:i,base64:bytes.subarray(o,o+start.partBytes).toString('base64')});
 const prepared=await call(`uploads/${start.id}/finish`,{}),preview=await call(`uploads/${prepared.uploadId}/text`,{offset:0});assert.match(preview.text,format==='pdf'?/Document text/:/Постановление/);
 const created=await call('documents',{name:'Проверка формата',uploadId:prepared.uploadId});
 if(format==='large'){const db=await (await fetch(base+'/api/bootstrap')).json(),v=db.documents.find(d=>d.id===created.id).versions[0];const saved=await fetch(`${base}/api/documents/${created.id}/versions/${v.id}/original`);assert.equal(saved.status,200);assert.deepEqual(Buffer.from(await saved.arrayBuffer()),bytes);return;}
 const again=await call('extract',{fileName:'Версия.'+extension,base64:bytes.toString('base64')});const version=await call(`documents/${created.id}/versions`,{uploadId:again.uploadId});
 const saved=await fetch(`${base}/api/documents/${created.id}/versions/${version.id}/original`);assert.equal(saved.status,200);assert.equal(saved.headers.get('content-type'),documentTypes[extension]);assert.deepEqual(Buffer.from(await saved.arrayBuffer()),bytes);
 }finally{await app.close();await rm(dir,{recursive:true,force:true});}
});

test('GitHub storage preserves each original format without any alternate storage',async()=>{
 const api=fakeGithub(),storage=createGithubStorage({token:'test',master:'test-master'.repeat(5),request:api.request,writeIntervalMs:0});
 const store=createCloudStore('format-test','test-master'.repeat(5),storage);
 for(const [format,bytes] of Object.entries(fixtures)){const p=await store.originals.prepare('original.'+format,bytes.toString('base64')),v={text:p.text};await store.originals.attach(p.uploadId,v);assert.equal(v.original.extension,format);assert.deepEqual(await store.originals.read(v),bytes);await store.originals.discard(v);}
 assert(api.calls.every(c=>!c.path.includes('blob.vercel')));
});

test('large DOCX file bytes and extracted character limit are independent',async()=>{
 const content='А'.repeat(1000000),bytes=zipFiles({'word/document.xml':'<w:p>'+content+'</w:p>','padding.bin':Buffer.alloc(4*1024*1024)});
 assert(bytes.length>5*1024*1024);assert.equal((await extractDocument(bytes,'large.docx')).length,content.length);
});
test('unsupported, renamed, damaged, empty and unreadable PDFs report errors',async()=>{
 await assert.rejects(extractDocument(docx,'test.exe'),/Неподдерживаемый тип/);
 for(const format of Object.keys(fixtures))await assert.rejects(extractDocument(Buffer.from('invalid'),'broken.'+format),/прочитать|DOCX/);
 await assert.rejects(extractDocument(pdf(['']),'scan.pdf'),/распознавание/);
 await assert.rejects(extractDocument(pdf(['Text','']),'mixed.pdf'),/распознавание/);
});
test('upload endpoints remain unavailable to expert and admin',()=>{
 for(const role of ['expert','admin'])for(const path of ['/api/uploads','/api/uploads/123/parts','/api/uploads/123/finish','/api/extract'])assert.equal(roleAllowed({role},'POST',path),false);
});

test('GitHub upload parts survive cold requests, reject missing/corrupt parts and keep prepared text',async()=>{
 const api=fakeGithub(),storage=createGithubStorage({token:'test',master:'test-master'.repeat(5),request:api.request,writeIntervalMs:0});
 const cold=()=>createCloudStore('parts-test','test-master'.repeat(5),storage).originals;
 const bytes=fixtures.rtf,sha256=createHash('sha256').update(bytes).digest('hex');
 const start=await cold().parts.start({fileName:'Test.rtf',size:bytes.length,sha256});
 await assert.rejects(cold().parts.finish(start.id),/не полностью/);
 await assert.rejects(cold().parts.part(start.id,2,bytes.toString('base64')),/часть/);
 await cold().parts.part(start.id,0,bytes.toString('base64'));
 const prepared=await cold().parts.finish(start.id);
 assert.match((await cold().prepared(prepared.uploadId)).text,/Постановление/);
 assert.deepEqual(await storage.list('workspaces/parts-test/upload-parts/'),[]);
 const bad=await cold().parts.start({fileName:'Test.rtf',size:bytes.length,sha256:'0'.repeat(64)});
 await cold().parts.part(bad.id,0,bytes.toString('base64'));
 await assert.rejects(cold().parts.finish(bad.id),/целостности/);
});
