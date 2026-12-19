// Run from the existing Apps Script editor with the reviewed release commit pinned.
function installNoDifficultyFromCommit(commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Pin the reviewed release commit');
  const properties = PropertiesService.getScriptProperties();
  const controllerId = properties.getProperty('CONTROLLER_FILE_ID');
  if (!controllerId) throw new Error('Existing game controller required');
  const controller = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(controllerId) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
  }).getContentText();
  const tools = eval('(function(){' + controller + '\nreturn {withGoogleRuntime_,driveRead_,driveCreate_,sha256_,googlePlatform};})()');
  const root = 'https://raw.githubusercontent.com/wayoki/itmoguessr.bot/' + commit + '/google/dist/';
  const manifest = JSON.parse(UrlFetchApp.fetch(root + 'manifest.json').getContentText());
  const source = UrlFetchApp.fetch(root + 'core.js').getContentText();
  if (tools.sha256_(source) !== manifest['core.js'].sha256) throw new Error('Core checksum mismatch');
  return tools.withGoogleRuntime_(runtime => {
    const env = runtime.env;
    if (env.GOOGLE_BOT_ACTIVE !== 'true') throw new Error('Expected active game bot');
    // Validate the new module using the existing database without writing to it.
    const before = tools.sha256_(tools.driveRead_(env.DATA_FILE_ID).getContentText());
    const core = eval(source + '\ncreateGoogleCore(tools.googlePlatform());');
    const caption = core.roundPost({id:1,chat:'@club',ends:Math.floor(Date.now()/1000)+3600,difficulty:5}).caption;
    if (caption.includes('Сложность') || source.includes('Укажи сложность числом')) throw new Error('Difficulty remains visible');
    const db = new core.GoogleDatabase(runtime.sqlite, () => { throw new Error('Unexpected database change'); });
    const tables = ['rounds','guesses','locations','outbox','panorama_votes','location_upload_sessions'];
    const counts = Object.fromEntries(tables.map(table => [table,db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n')]));
    if (tools.sha256_(tools.driveRead_(env.DATA_FILE_ID).getContentText()) !== before) throw new Error('Database unexpectedly changed');
    if (env.SOURCE_COMMIT !== commit) {
      const current = tools.driveRead_(env.CORE_FILE_ID).getContentText();
      if (tools.sha256_(current) !== '7a141e1e0cd899c177192f18aba109d2b6e54a37fdefa21338c03d8cce8bb734') throw new Error('Unexpected current core version: ' + env.SOURCE_COMMIT);
      const coreId = tools.driveCreate_('core-' + commit + '.js', env.DATA_FOLDER_ID, source);
      if (tools.sha256_(tools.driveRead_(coreId).getContentText()) !== manifest['core.js'].sha256) throw new Error('Stored core checksum mismatch');
      properties.setProperty('NO_DIFFICULTY_BACKUP',JSON.stringify({core:env.CORE_FILE_ID,source:env.SOURCE_COMMIT}));
      properties.setProperties({CORE_FILE_ID:coreId,SOURCE_COMMIT:commit});
    }
    const result = {source:commit,counts,previous:env.SOURCE_COMMIT,difficulty:false};
    console.log(JSON.stringify(result));
    return result;
  });
}
