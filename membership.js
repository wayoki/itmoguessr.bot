export async function membershipRequest(env, user, requestId) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(env.PROFILE_ACCESS_ENDPOINT || '') || !env.PROFILE_ACCESS_KEY) return null;
  try {
    const response = await fetch(env.PROFILE_ACCESS_ENDPOINT, {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'membership',key:env.PROFILE_ACCESS_KEY,user,request_id:requestId}),signal:AbortSignal.timeout(8000)});
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}
export async function membershipGuard(env, update) {
  if (env.PROFILE_ACCESS_ENABLED !== 'true') return null;
  const message=update.message,callback=update.callback_query,user=callback?.from?.id??message?.from?.id;
  if (!Number.isSafeInteger(user)) return null;
  if (String(env.ADMIN_IDS||'').split(/[,\s]+/).includes(String(user)) || String(env.LOCATION_OWNER_ID||'')===String(user)) return null;
  const raw=(message?.text||'').trim().split(/\s+/)[0]||'',command=raw.startsWith('/')?raw.split('@')[0].toLowerCase():'';
  if (command && raw.includes('@') && raw.split('@')[1].toLowerCase()!=='itmoguessr_bot') return null;
  const privateMessage=message?.chat?.type==='private';
  const requires=(callback&&String(callback.data||'').startsWith('panorama_vote:')) ||
    (privateMessage && (['/add','/start'].includes(command) || (!command && (message.location||message.photo||message.video||message.text))));
  if (!requires) return null;
  const requestId=crypto.randomUUID();let result;
  try { result=await membershipRequest(env,user,requestId); } catch { result=null; }
  const valid=result?.ok===true && result.user===user && result.request_id===requestId;
  if (valid && result.verified===true && result.status==='approved') return null;
  const text=!valid ? 'Не удалось проверить верификацию. Попробуй ещё раз чуть позже. Анкета: https://t.me/itmoguessr_profile_bot' :
    result.status==='submitted' ? 'Заявка уже отправлена. Ожидай верификации администратором. Статус: https://t.me/itmoguessr_profile_bot' :
    'Для игры и /add нужна верификация. Пройди регистрацию в Profile: https://t.me/itmoguessr_profile_bot?start=register';
  return callback ? {method:'answerCallbackQuery',callback_query_id:callback.id,text:text.slice(0,200),show_alert:true} :
    {method:'sendMessage',chat_id:message.chat.id,text};
}
