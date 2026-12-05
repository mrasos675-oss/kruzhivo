import test from 'node:test';
import assert from 'node:assert/strict';
import {recentActions} from '../public/dashboard.js';
const finding=(id,point)=>({id,point,decision:{revision:1,savedAt:'2026-12-05T12:00:00Z'}});
const db=findings=>({documents:[{id:'d',name:'Test_Kruzhivo',createdAt:'2026-12-01T12:00:00Z',runs:[{id:'r',createdAt:'2026-12-02T12:00:00Z',findings}]}]});
test('Different decisions saved together have distinct labels and exact finding routes',()=>{
 const html=recentActions(db([finding('a','1'),finding('b','1')]));
 assert.match(html,/замечание № 1 · п. 1/);
 assert.match(html,/замечание № 2 · п. 1/);
 assert.match(html,/href="#run\/r\/0"/);
 assert.match(html,/href="#run\/r\/1"/);
});
test('Repeated delivery of one decision leaves room for the other decision',()=>{
 const a=finding('a','<1>'),input=db([a,structuredClone(a),finding('b','2')]);
 const before=JSON.stringify(input),html=recentActions(input);
 assert.equal((html.match(/href="#run\/r\/0"/g)||[]).length,1);
 assert.match(html,/href="#run\/r\/2"/);
 assert.match(html,/п. &lt;1&gt;/);
 assert.equal(JSON.stringify(input),before);
 assert.equal(recentActions(input),html);
});
