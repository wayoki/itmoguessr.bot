// Run in the existing game Apps Script project. No token or application data is logged.
function splitDrive_(method,path,body,mime){
 const options={method,muteHttpExceptions:true,headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()}};
 if(body!==undefined){options.payload=mime==='application/json'?JSON.stringify(body):body;options.contentType=mime||'text/plain';}
 const result=UrlFetchApp.fetch('https://www.googleapis.com/'+path,options);
 if(result.getResponseCode()<200||result.getResponseCode()>=300)throw new Error('Private storage HTTP '+result.getResponseCode());return result;
}
function splitRead_(id){return splitDrive_('get','drive/v3/files/'+encodeURIComponent(id)+'?alt=media').getContentText();}
function splitCreate_(name,parent,text){const meta={name,mimeType:'text/plain',parents:[parent]};const file=JSON.parse(splitDrive_('post','drive/v3/files',meta,'application/json').getContentText());splitDrive_('patch','upload/drive/v3/files/'+file.id+'?uploadType=media',text);return file.id;}
function splitHash_(text){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,text,Utilities.Charset.UTF_8).map(x=>(x&255).toString(16).padStart(2,'0')).join('');}
function splitRegistrationSnapshot_(snapshot,sqlSource){
 const SQL=eval(sqlSource+'\nloadGoogleSqlite();'),source=new SQL.Database(Uint8Array.from(Utilities.base64Decode(snapshot))),destination=new SQL.Database();
 try{
  const allowed=['registrations','registration_starts','registration_welcomes'];
  const tables=source.exec("SELECT name,sql FROM sqlite_master WHERE type='table'")[0]?.values||[];
  if(!tables.some(row=>row[0]==='registrations'))throw new Error('Registration table is missing');
  for(const name of allowed){
   const table=tables.find(row=>row[0]===name);if(!table)continue;
   destination.run(table[1]);
   const result=source.exec('SELECT * FROM '+name)[0];if(!result)continue;
   const columns=result.columns.map(x=>'"'+x.replace(/"/g,'""')+'"').join(',');
   for(const values of result.values)destination.run('INSERT INTO '+name+' ('+columns+') VALUES ('+values.map(()=>'?').join(',')+')',values);
  }
  return Utilities.base64Encode(Array.from(destination.export(),x=>x>127?x-256:x));
 }finally{source.close();destination.close();}
}
function transferProfileToNewBot(){
 const p=PropertiesService.getScriptProperties(),env=p.getProperties(),target=env.PROFILE_ENDPOINT,key=env.PROFILE_TRANSFER_KEY;
 if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(target||'')||!key)throw new Error('Set PROFILE_ENDPOINT and PROFILE_TRANSFER_KEY');
 if(p.getProperty('PROFILE_TRANSFER_COMPLETE')==='true')throw new Error('Transfer already confirmed');
 const lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw new Error('Bot busy; retry');
 try{
  if(!env.REGISTRATION_FILE_ID||!env.REGISTRATION_FOLDER_ID||env.REGISTRATION_FILE_ID===env.DATA_FILE_ID)throw new Error('Expected separate registration storage');
  const config={};for(const [name,value]of Object.entries(env))if(name==='ADMIN_IDS'||/^REGISTRATION_(CHAT_URL|INFO_CHAT|CHANNEL_URL|DISCORD_URL|PRIVACY_NOTICE|RETENTION_POLICY|SCREENSHOT_POLICY|RETENTION_DAYS|SCREENSHOT_HOURS|PROCESSING_CONFIRMED|ENABLED)$/.test(name))config[name]=value;
  if(config.REGISTRATION_ENABLED!=='true')throw new Error('Expected existing active registration configuration');
  const originalSnapshot=splitRead_(env.REGISTRATION_FILE_ID);
  splitCreate_('profile-before-split-'+Date.now()+'.base64',env.REGISTRATION_FOLDER_ID,originalSnapshot);
  const snapshot=splitRegistrationSnapshot_(originalSnapshot,splitRead_(env.SQLITE_FILE_ID));
  p.setProperty('REGISTRATION_ENABLED','false');
  let response;
  try{
   const r=UrlFetchApp.fetch(target,{method:'post',contentType:'application/json',payload:JSON.stringify({action:'import-profile',key,snapshot,config}),muteHttpExceptions:true});
   response=JSON.parse(r.getContentText());if(!response.ok||!Number.isSafeInteger(response.registrations)||typeof response.access_key!=='string'||response.access_key.length<40)throw new Error('Transfer unconfirmed');
  }catch(_){p.setProperty('PROFILE_TRANSFER_UNCONFIRMED','true');throw new Error('Transfer outcome unconfirmed; verify Profile before retrying or restoring registration');}
  p.setProperties({PROFILE_TRANSFER_COMPLETE:'true',PROFILE_MIGRATED_COUNT:String(response.registrations),PROFILE_ACCESS_ENDPOINT:target,PROFILE_ACCESS_KEY:response.access_key,PROFILE_ACCESS_ENABLED:'true'});p.deleteProperty('PROFILE_TRANSFER_KEY');
  console.log(JSON.stringify({profileTransferred:true,registrations:response.registrations,oldRegistrationDisabled:true,gameDataUnchanged:true}));
 }finally{lock.releaseLock();}
}
function restoreGameOnly(){
 const p=PropertiesService.getScriptProperties(),env=p.getProperties();
 if(env.PROFILE_TRANSFER_COMPLETE!=='true')throw new Error('Transfer and verify Profile first');
 const health=JSON.parse(UrlFetchApp.fetch(env.PROFILE_ENDPOINT).getContentText());if(health.service!=='itmoguessr-profile'||!health.active)throw new Error('Activate Profile before switching game');
 const commit=env.SPLIT_GAME_COMMIT;if(!/^[a-f0-9]{40}$/.test(commit||''))throw new Error('Set SPLIT_GAME_COMMIT to the reviewed game release');
 const root='https://raw.githubusercontent.com/wayoki/itmoguessr.bot/'+commit+'/google/dist/';
 const manifest=JSON.parse(UrlFetchApp.fetch(root+'manifest.json').getContentText()),coreText=UrlFetchApp.fetch(root+'core.js').getContentText();
 if(splitHash_(coreText)!==manifest['core.js'].sha256)throw new Error('Game core integrity check failed');
 const controller=UrlFetchApp.fetch(root+'Code.gs').getContentText().replace('__SOURCE_COMMIT__',commit);
 if(coreText.includes('registrationAccess')||controller.includes('openRegistration')||!coreText.includes('membershipGuard'))throw new Error('Expected game-only code with Profile verification');
 const lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw new Error('Bot busy; retry');let sqlite;
 try{
  const snapshot=splitRead_(env.DATA_FILE_ID),SQL=eval(splitRead_(env.SQLITE_FILE_ID)+'\nloadGoogleSqlite();');
  sqlite=new SQL.Database(Uint8Array.from(Utilities.base64Decode(snapshot)));
  const count=table=>sqlite.exec('SELECT COUNT(*) FROM '+table)[0].values[0][0];
  const counts=Object.fromEntries(['rounds','guesses','locations','outbox','panorama_votes'].map(t=>[t,count(t)]));
  const platform={};const core=eval(coreText+'\ncreateGoogleCore(platform);');new core.GoogleDatabase(sqlite);
  if(Object.keys(counts).some(t=>count(t)!==counts[t]))throw new Error('Game data changed during validation');
  splitCreate_('game-before-split-'+Date.now()+'.base64',env.DATA_FOLDER_ID,snapshot);
  const coreId=splitCreate_('game-core-'+commit+'.js',env.DATA_FOLDER_ID,coreText),controllerId=splitCreate_('game-controller-'+commit+'.js',env.DATA_FOLDER_ID,controller);
  if(!env.BOT_SPLIT_PREVIOUS_BINDINGS)p.setProperty('BOT_SPLIT_PREVIOUS_BINDINGS',JSON.stringify({CORE_FILE_ID:env.CORE_FILE_ID,CONTROLLER_FILE_ID:env.CONTROLLER_FILE_ID,SOURCE_COMMIT:env.SOURCE_COMMIT}));
  p.setProperties({CORE_FILE_ID:coreId,CONTROLLER_FILE_ID:controllerId,SOURCE_COMMIT:commit,REGISTRATION_ENABLED:'false',REGISTRATION_REQUIRED:'false',BOT_ROLE:'game'});
  console.log(JSON.stringify({gameOnly:true,sourceCommit:commit,counts,profileIndependent:true}));
 }finally{if(sqlite)sqlite.close();lock.releaseLock();}
}
