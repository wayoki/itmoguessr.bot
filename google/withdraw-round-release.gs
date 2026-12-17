// Run only after the organizer has deleted the early round post and requested cancellation.
function withdrawRoundFromCommit(commit, roundId, expectedMessageId) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Pin a reviewed commit');
  const properties = PropertiesService.getScriptProperties();
  const controllerId = properties.getProperty('CONTROLLER_FILE_ID');
  if (!controllerId) throw new Error('Expected existing game runtime');
  const controller = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(controllerId) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
  }).getContentText();
  const tools = eval('(function(){' + controller + '\nreturn {withGoogleRuntime_,driveRead_,driveWrite_,driveCreate_,sha256_,googlePlatform};})()');
  const root = 'https://raw.githubusercontent.com/wayoki/itmoguessr.bot/' + commit + '/google/dist/';
  const manifest = JSON.parse(UrlFetchApp.fetch(root + 'manifest.json').getContentText());
  const source = UrlFetchApp.fetch(root + 'core.js').getContentText();
  if (tools.sha256_(source) !== manifest['core.js'].sha256) throw new Error('Core checksum mismatch');
  const result = tools.withGoogleRuntime_(runtime => {
    const env = runtime.env;
    if (env.GOOGLE_BOT_ACTIVE !== 'true' || env.SCHEDULE_ENABLED !== 'true') throw new Error('Expected enabled game');
    const start = env.DB.prepare("SELECT value FROM settings WHERE key='daily_schedule_start'").first('value');
    if (!start) throw new Error('Daily schedule not installed');
    const before = tools.driveRead_(env.DATA_FILE_ID).getContentText();
    const counts = () => Object.fromEntries(['rounds','guesses','locations','outbox','panorama_votes'].map(table=>[table,env.DB.prepare('SELECT COUNT(*) AS n FROM '+table).first('n')]));
    const beforeCounts = counts();
    const backupId = tools.driveCreate_('before-withdraw-round-'+roundId+'-'+Date.now()+'.sqlite.base64',env.DATA_FOLDER_ID,before);
    properties.setProperty('WITHDRAW_ROUND_BACKUP_'+roundId, JSON.stringify({database:backupId,core:env.CORE_FILE_ID,source:env.SOURCE_COMMIT}));
    const newCoreId = tools.driveCreate_('core-'+commit+'.js',env.DATA_FOLDER_ID,source);
    const platform = tools.googlePlatform();
    const core = eval(source + '\ncreateGoogleCore(platform);');
    try {
      const withdrawn = core.withdrawEarlyRound(env, roundId, expectedMessageId);
      if (JSON.stringify(counts()) !== JSON.stringify(beforeCounts)) throw new Error('Game row counts changed');
      if (env.DB.prepare("SELECT value FROM settings WHERE key='daily_schedule_start'").first('value') !== start) throw new Error('Schedule changed');
      properties.setProperties({CORE_FILE_ID:newCoreId,SOURCE_COMMIT:commit});
      let editedNotices=0;
      for (const message of withdrawn.messages) {
        try {
          platform.telegram(env,'editMessageText',{chat_id:message.chat,message_id:message.message_id,text:'Раунд #'+roundId+' отменён. Результат не учитывается.'},'application/json',Error);
          editedNotices++;
        } catch (_) {} // The organizer may already have removed the notice.
      }
      return {round:withdrawn.round,excludedGuesses:withdrawn.excludedGuesses,requeued:withdrawn.requeued,editedNotices,notices:withdrawn.messages.length,counts:beforeCounts,source:commit,nextPublicationMsk:Utilities.formatDate(new Date(Number(start)*1000),'Europe/Moscow','yyyy-MM-dd HH:mm')};
    } catch (error) {
      properties.setProperties({CORE_FILE_ID:env.CORE_FILE_ID,SOURCE_COMMIT:env.SOURCE_COMMIT});
      tools.driveWrite_(env.DATA_FILE_ID,before);
      throw error;
    }
  });
  console.log(JSON.stringify(result));
  return result;
}
