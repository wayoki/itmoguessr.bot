function previewWeeklyRankingFix() { return weeklyRankingFix_('previewWeeklyRankingFix'); }
function installWeeklyRankingFix() { return weeklyRankingFix_('installWeeklyRankingFix'); }
function weeklyRankingFix_(name) {
  const commit = '4c848cdd2a4e4df7a16e5360aa37a85bbf3c6d7a';
  const source = UrlFetchApp.fetch('https://raw.githubusercontent.com/wayoki/itmoguessr.bot/' + commit + '/google/weekly-ranking-release.gs').getContentText().replace('__WEEKLY_FIX_COMMIT__',commit);
  const handlers = eval('(function(){' + source + String.fromCharCode(10) + 'return {previewWeeklyRankingFix,installWeeklyRankingFix};})()');
  return handlers[name]();
}
