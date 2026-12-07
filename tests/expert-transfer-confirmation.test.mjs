import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');

function client({postError, reads, result}) {
 const run={id:'run-1',status:'completed',findings:[]};
 const state={account:{id:'official-1'},expertCases:[]};
 const calls=[], states=[];
 const context=vm.createContext({
   state, run, pendingExpertTransfers:new Map(),
   locate:()=>({r:run}), currentToken:()=>`results/${run.id}`,
   $:()=>null, closeModal:()=>{}, render:()=>states.push(context.expertRequestAction(run)),
   go:token=>calls.push(token), showExpertInvitation:invitation=>calls.push(invitation.token),
   setTimeout:callback=>callback(),
   A:(href,label)=>`${label} ${href}`, B:(action,label)=>`${action} ${label}`,
   api:async(path,payload)=>{
     calls.push([path,payload.runId]);
     if(postError)throw postError;
     return result;
   },
   refreshExpertCases:async()=>{
     calls.push('list');
     const next=reads.shift();
     if(next instanceof Error)throw next;
     state.expertCases=next;
   }
 });
 vm.runInContext(source.slice(source.indexOf('function confirmExpertTransfer('),source.indexOf('async function refreshExpertCases(')),context);
 vm.runInContext(source.slice(source.indexOf('function expertRequestAction('),source.indexOf('function expertVersionNotice(')),context);
 return {context, calls, states, run};
}

test('A lost transfer response opens the saved case without another POST',async()=>{
 const {context,calls,states,run}=client({postError:new Error('timeout'),reads:[
   [{runId:'other-run',id:'other-case',role:'official'}],
   new Error('Temporary read failure'),
   [{runId:'run-1',id:'case-1',role:'official'}]
 ]});
 await context.submitExpertTransfer({runId:run.id});
 assert.deepEqual(calls,[['expert-cases',run.id],'list','list','list','expert-case/case-1']);
 assert.equal(run.expertCaseId,'case-1');
 assert.match(context.expertRequestAction(run),/Открыть дело/);
 assert.match(states[0],/Проверяем, появилось ли дело у эксперта/);
});

test('An unknown transfer keeps the status check available until the case appears',async()=>{
 const {context,calls,run}=client({postError:new Error('connection lost'),reads:[[],[],[],
   [{runId:'run-1',id:'case-1',role:'official'}]
 ]});
 await context.submitExpertTransfer({runId:run.id});
 assert.equal(run.expertCaseId,undefined);
 assert.match(context.expertRequestAction(run),/Передача пока не подтверждена.*Проверить статус передачи/);
 await context.checkExpertTransfer(run.id);
 assert.deepEqual(calls,[['expert-cases',run.id],'list','list','list','list','expert-case/case-1']);
 assert.equal(context.pendingExpertTransfers.has(run.id),false);
});

test('An explicit refusal is shown and an invitation response retains its token', async()=>{
 const refusal=Object.assign(new Error('Решения не сохранены'),{status:409});
 const refused=client({postError:refusal,reads:[]});
 await assert.rejects(refused.context.submitExpertTransfer({runId:refused.run.id}),error=>error===refusal);
 assert.deepEqual(refused.calls,[['expert-cases',refused.run.id]]);

 const invited=client({result:{id:'case-1',token:'invitation-link-token'},reads:[[]]});
 await invited.context.submitExpertTransfer({runId:invited.run.id});
 assert.deepEqual(invited.calls,[['expert-cases',invited.run.id],'list','invitation-link-token']);
});
