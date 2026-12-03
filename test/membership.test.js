import test from 'node:test';
import assert from 'node:assert/strict';
import {membershipGuard} from '../membership.js';
import worker from '../index.js';
const env={PROFILE_ACCESS_ENABLED:'true',PROFILE_ACCESS_ENDPOINT:'https://script.google.com/macros/s/test/exec',PROFILE_ACCESS_KEY:'test-key',WEBHOOK_SECRET:'webhook-test'};
const update=text=>({update_id:100,message:{message_id:100,from:{id:123},chat:{id:123,type:'private'},text}});
test('approved Profile status grants game access; other statuses give the right next step',async()=>{
 const original=globalThis.fetch;try{
  for(const status of ['approved','submitted','draft','unregistered']){
   let sent;globalThis.fetch=async(url,options)=>{sent=JSON.parse(options.body);return Response.json({ok:true,user:sent.user,request_id:sent.request_id,verified:status==='approved',status});};
   const result=await membershipGuard(env,update('/add'));
   if(status==='approved')assert.equal(result,null);else assert.match(result.text,status==='submitted'?/Ожидай/:/Пройди регистрацию/);
   assert.equal(sent.action,'membership');assert.equal(sent.user,123);
  }
 }finally{globalThis.fetch=original;}
});
test('failed or mismatched verification never enters the game database',async()=>{
 const original=globalThis.fetch;try{
  const privateEnv={...env};Object.defineProperty(privateEnv,'DB',{get(){throw new Error('Unverified game access');}});
  for(const reply of [null,{ok:true,user:999,verified:true,status:'approved',request_id:'wrong'}]){
   globalThis.fetch=async()=>{if(!reply)throw new Error('unavailable');return Response.json(reply);};
   for(const text of ['/add','/start round_99','59.93, 30.31','5000','test@example.org']){
    const response=await worker.fetch(new Request('https://game.test/telegram',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':'webhook-test'},body:JSON.stringify(update(text))}),privateEnv,{waitUntil(){}});
    assert.match((await response.json()).text,/Не удалось проверить/);
   }
  }
 }finally{globalThis.fetch=original;}
});
test('cleanup, group messages and existing administrator access do not query Profile',async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>{throw new Error('No API call expected');};try{
  for(const text of ['/cancel','/done','/top'])assert.equal(await membershipGuard(env,update(text)),null);
  assert.equal(await membershipGuard({...env,ADMIN_IDS:'123'},update('/add')),null);
  const m=update('/add');m.message.chat.type='supergroup';assert.equal(await membershipGuard(env,m),null);
 }finally{globalThis.fetch=original;}
});
