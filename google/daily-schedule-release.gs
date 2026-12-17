// Run from the existing game Apps Script project, with the reviewed commit pinned.
function installDailyScheduleFromCommit(commit, withdrawnRoundId) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Pin the reviewed release commit');
  const properties = PropertiesService.getScriptProperties();
  const controllerId = properties.getProperty('CONTROLLER_FILE_ID');
  if (!controllerId) throw new Error('Existing game controller required');
  const controller = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(controllerId) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
  }).getContentText();
  const tools = eval('(function(){' + controller + '\nreturn {withGoogleRuntime_,driveRead_,driveWrite_,driveCreate_,sha256_,googlePlatform};})()');
  const root = 'https://raw.githubusercontent.com/wayoki/itmoguessr.bot/' + commit + '/google/dist/';
  const manifest = JSON.parse(UrlFetchApp.fetch(root + 'manifest.json').getContentText());
  const source = UrlFetchApp.fetch(root + 'core.js').getContentText();
  const controllerText = UrlFetchApp.fetch(root + 'Code.gs').getContentText().replace('__SOURCE_COMMIT__',commit);
  if (tools.sha256_(source) !== manifest['core.js'].sha256) throw new Error('Core checksum mismatch');
  if (!controllerText.includes('fields[0] === 23 && fields[1] === 59')) throw new Error('Unexpected controller schedule');
  const result = tools.withGoogleRuntime_(runtime => {
    const env = runtime.env;
    if (env.GOOGLE_BOT_ACTIVE !== 'true' || env.SCHEDULE_ENABLED !== 'true') throw new Error('Expected active game bot');
    const platform = tools.googlePlatform();
    const core = eval(source + '\ncreateGoogleCore(platform);');
    const now = Math.floor(Date.now()/1000);
    const date = Utilities.formatDate(new Date(), 'Europe/Moscow', 'yyyy-MM-dd');
    const midnight = Date.parse(date + 'T00:00:00+03:00')/1000;
    const deadline = midnight + 86340;
    const check = core.activeSlots(midnight);
    if (check.length !== 1 || check[0].end !== deadline || core.activeSlots(deadline).length !== 0 ||
        core.activeSlots(midnight+86400)[0].start !== midnight+86400) throw new Error('Schedule verification failed');
    const tables = ['rounds','guesses','locations','outbox','panorama_votes'];
    const counts = () => Object.fromEntries(tables.map(table => [table,env.DB.prepare('SELECT COUNT(*) AS n FROM '+table).first('n')]));
    const before = counts();
    if (env.SOURCE_COMMIT === commit) return {source:commit,counts:before,alreadyInstalled:true};
    const beforeSnapshot = tools.driveRead_(env.DATA_FILE_ID).getContentText();
    const backupId = tools.driveCreate_('before-daily-schedule-'+Date.now()+'.sqlite.base64',env.DATA_FOLDER_ID,beforeSnapshot);
    properties.setProperty('DAILY_SCHEDULE_BACKUP',JSON.stringify({database:backupId,core:env.CORE_FILE_ID,controller:controllerId,source:env.SOURCE_COMMIT}));
    const newCoreId = tools.driveCreate_('core-'+commit+'.js',env.DATA_FOLDER_ID,source);
    const newControllerId = tools.driveCreate_('controller-'+commit+'.js',env.DATA_FOLDER_ID,controllerText);
    const old = now < deadline ? env.DB.prepare("SELECT * FROM rounds WHERE status='active' AND ends>? AND (slot LIKE 'morning:%' OR slot LIKE 'evening:%') ORDER BY id DESC").bind(now).all().results : [];
    if(old.length > 1 || old.some(r=>!Number.isSafeInteger(r.message_id))) throw new Error('Check current round manually first');
    let captionEdited = false;
    let requeuedRound = null;
    try {
      // Continue today's existing round, if present; never publish an extra round during cutover.
      const current = old[0];
      if(current && current.id === withdrawnRoundId && !env.DB.prepare('SELECT COUNT(*) AS n FROM guesses WHERE round=?').bind(current.id).first('n')) {
        // The owner already removed the early post. Preserve the row and allow this panorama to be republished first.
        env.DB.prepare("UPDATE rounds SET status='failed',updated=? WHERE id=? AND status='active'").bind(now,current.id).run();
        env.DB.prepare("INSERT INTO settings VALUES('priority_location',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(current.folder).run();
        requeuedRound = current.id;
      } else if(current && current.ends !== deadline) {
        const updated = {...current,ends:deadline};
        if(current.id !== withdrawnRoundId) {
          platform.telegram(env,'editMessageCaption',{...core.roundPost(updated),message_id:current.message_id},'application/json',Error);
          captionEdited = true;
        }
        env.DB.prepare('UPDATE rounds SET ends=? WHERE id=? AND status=\'active\'').bind(deadline,current.id).run();
      }
      env.DB.prepare("INSERT INTO settings VALUES('daily_schedule_start',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(midnight+86400)).run();
      if(JSON.stringify(counts())!==JSON.stringify(before)) throw new Error('Game row counts changed');
      properties.setProperties({CORE_FILE_ID:newCoreId,CONTROLLER_FILE_ID:newControllerId,SOURCE_COMMIT:commit});
      return {source:commit,counts:before,firstNewRoundMsk:Utilities.formatDate(new Date((midnight+86400)*1000),"Europe/Moscow","yyyy-MM-dd HH:mm"),extendedRound:requeuedRound?null:current?.id||null,requeuedRound,deadlineMsk:date+' 23:59'};
    } catch (error) {
      properties.setProperties({CORE_FILE_ID:env.CORE_FILE_ID,CONTROLLER_FILE_ID:controllerId,SOURCE_COMMIT:env.SOURCE_COMMIT});
      tools.driveWrite_(env.DATA_FILE_ID,beforeSnapshot);
      if(captionEdited) {
        try {platform.telegram(env,'editMessageCaption',{...core.roundPost(old[0]),message_id:old[0].message_id},'application/json',Error);} catch(_) {}
      }
      throw error;
    }
  });
  // Install one primary trigger. The old deployed webhook remains unchanged.
  if (!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='dailyScheduleCheck')) {
    ScriptApp.newTrigger('dailyScheduleCheck').timeBased().everyMinutes(1).create();
  }
  for(const trigger of ScriptApp.getProjectTriggers()) {
    if(trigger.getHandlerFunction()==='scheduledCheck') ScriptApp.deleteTrigger(trigger);
  }
  // Resume only after the new timer and verified controller are installed. No immediate publish is invoked.
  tools.withGoogleRuntime_(runtime => {
    if(runtime.env.SOURCE_COMMIT !== commit) throw new Error('Release binding verification failed');
    runtime.env.DB.prepare("INSERT INTO settings VALUES('paused','0') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  });
  console.log(JSON.stringify(result));
  return result;
}
function dailyScheduleCheck() {
  const [hour,minute] = Utilities.formatDate(new Date(),'Europe/Moscow','H:m').split(':').map(Number);
  if ((hour===23 && minute===59) || (hour===0 && minute<10) || minute%5===0) return runGoogleBot_('scheduledCheck');
}
