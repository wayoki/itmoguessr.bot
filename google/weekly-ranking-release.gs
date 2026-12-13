const WEEKLY_RANKING_RELEASE = '__WEEKLY_FIX_COMMIT__';

function previewWeeklyRankingFix() { return runWeeklyRankingFix_(false); }
function installWeeklyRankingFix() { return runWeeklyRankingFix_(true); }

function runWeeklyRankingFix_(apply) {
  if (!/^[a-f0-9]{40}$/.test(WEEKLY_RANKING_RELEASE)) throw new Error('Pin the reviewed release commit');
  const properties = PropertiesService.getScriptProperties();
  const controllerId = properties.getProperty('CONTROLLER_FILE_ID');
  if (!controllerId) throw new Error('Existing game controller is required');
  const controller = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(controllerId) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
  }).getContentText();
  const tools = eval('(function(){' + controller + '\nreturn {withGoogleRuntime_,driveRead_,driveCreate_,sha256_,googlePlatform};})()');
  const root = 'https://raw.githubusercontent.com/wayoki/itmoguessr.bot/' + WEEKLY_RANKING_RELEASE + '/google/dist/';
  const manifest = JSON.parse(UrlFetchApp.fetch(root + 'manifest.json').getContentText());
  const source = UrlFetchApp.fetch(root + 'core.js').getContentText();
  if (tools.sha256_(source) !== manifest['core.js'].sha256) throw new Error('Core checksum mismatch');
  return tools.withGoogleRuntime_(runtime => {
    const env = runtime.env;
    if (env.GOOGLE_BOT_ACTIVE !== 'true') throw new Error('The game bot must be active');
    const weekStart = Math.floor(Date.parse('2026-12-06T00:00:00+03:00') / 1000);
    const report = env.DB.prepare("SELECT * FROM weekly_reports WHERE week_start=? AND status='sent'").bind(weekStart).first();
    if (!report || !Number.isSafeInteger(report.message_id)) throw new Error('Expected published weekly report not found');
    const tables = ['rounds', 'guesses', 'locations', 'outbox'];
    const counts = () => Object.fromEntries(tables.map(table => [table,
      env.DB.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n')]));
    const before = counts();
    const platform = tools.googlePlatform();
    let previewText;
    if (!apply) platform.telegram = (_env, method, payload) => {
      if (method !== 'editMessageText' || payload.message_id !== report.message_id) throw new Error('Unexpected preview operation');
      previewText = payload.text;
      return { message_id: report.message_id };
    };
    const core = eval(source + '\ncreateGoogleCore(platform);');
    const check = core.weeklySummary([
      {user:1,name:'Club',club:1,points:5000,submitted:2},
      {user:2,name:'Player',club:0,points:4000,submitted:2}
    ], 1, false);
    if (check.mentions.some(entry => entry.user === 1) || !check.mentions.some(entry => entry.user === 2)) {
      throw new Error('Club exclusion verification failed');
    }
    let coreId = env.CORE_FILE_ID;
    if (apply && env.SOURCE_COMMIT !== WEEKLY_RANKING_RELEASE) {
      const backupKey = 'WEEKLY_RANKING_BACKUP_' + weekStart;
      if (!properties.getProperty(backupKey)) {
        const backupId = tools.driveCreate_('before-weekly-ranking-fix-' + weekStart + '.sqlite.base64',
          env.DATA_FOLDER_ID, tools.driveRead_(env.DATA_FILE_ID).getContentText());
        properties.setProperty(backupKey, JSON.stringify({database:backupId,core:env.CORE_FILE_ID,source:env.SOURCE_COMMIT}));
      }
      coreId = tools.driveCreate_('core-' + WEEKLY_RANKING_RELEASE + '.js', env.DATA_FOLDER_ID, source);
    }
    const database = new core.GoogleDatabase(runtime.sqlite, apply ? runtime.persist : () => {});
    const result = core.refreshWeeklyReport(Object.assign({}, env, {DB:database}), weekStart);
    if (JSON.stringify(before) !== JSON.stringify(counts())) throw new Error('Game row counts changed');
    const updated = database.prepare('SELECT text,mentions FROM weekly_reports WHERE week_start=?').bind(weekStart).first();
    if (JSON.parse(updated.mentions).some(entry => entry.club || String(entry.user) === String(env.LOCATION_OWNER_ID))) {
      throw new Error('The club remains in weekly mentions');
    }
    if (apply) properties.setProperties({CORE_FILE_ID:coreId,SOURCE_COMMIT:WEEKLY_RANKING_RELEASE});
    console.log(JSON.stringify({applied:apply,changed:result.changed,messageId:result.messageId,weekStart,
      text:previewText || updated.text,counts:before,source:apply ? WEEKLY_RANKING_RELEASE : env.SOURCE_COMMIT}));
    return result;
  });
}
