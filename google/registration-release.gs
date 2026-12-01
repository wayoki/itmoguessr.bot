// Owner-run release. Installs code with collection OFF; no credentials or private data in logs.
function releaseRegistration_(commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Pin a reviewed commit');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Bot is busy; retry');
  const properties = PropertiesService.getScriptProperties(), env = properties.getProperties();
  try {
    if (env.GOOGLE_BOT_ACTIVE !== 'true' || !env.DATA_FILE_ID || !env.CONTROLLER_FILE_ID) throw new Error('Existing live installation required');
    const root = 'https://raw.githubusercontent.com/wayoki/itmoguessr.bot/' + commit + '/google/dist/';
    const manifest = JSON.parse(UrlFetchApp.fetch(root + 'manifest.json').getContentText());
    const coreText = UrlFetchApp.fetch(root + 'core.js').getContentText();
    const rawController = UrlFetchApp.fetch(root + 'Code.gs').getContentText();
    const controllerText = rawController.replace('__SOURCE_COMMIT__', commit);
    if (sha256_(coreText) !== manifest['core.js'].sha256 || sha256_(rawController) !== manifest['Code.gs'].sha256) throw new Error('Release checksum mismatch');
    const SQL = eval(cachedCode_(env.SQLITE_FILE_ID, env.SOURCE_COMMIT) + '\nloadGoogleSqlite();');
    const core = eval(coreText + '\ncreateGoogleCore(googlePlatform());');
    const sqlite = new SQL.Database(Uint8Array.from(Utilities.base64Decode(driveRead_(env.DATA_FILE_ID).getContentText())));
    try {
      const before = Utilities.base64Encode(bytesSigned_(sqlite.export()));
      new core.GoogleDatabase(sqlite);
      if (before !== Utilities.base64Encode(bytesSigned_(sqlite.export()))) throw new Error('Game database migration is unexpected');
    } finally { sqlite.close(); }
    const coreId = driveCreate_('core-' + commit + '.js', env.DATA_FOLDER_ID, coreText);
    const controllerId = driveCreate_('controller-' + commit + '.js', env.DATA_FOLDER_ID, controllerText);
    properties.setProperties({ CORE_FILE_ID: coreId, CONTROLLER_FILE_ID: controllerId, SOURCE_COMMIT: commit, REGISTRATION_ENABLED: 'false' });
    // Keep an explicit rollback binding; never duplicate the mutable game or registration data.
    properties.setProperties({ REGISTRATION_PREVIOUS_CORE: env.CORE_FILE_ID,
      REGISTRATION_PREVIOUS_CONTROLLER: env.CONTROLLER_FILE_ID, REGISTRATION_PREVIOUS_SOURCE: env.SOURCE_COMMIT });
    console.log(JSON.stringify({ released: commit, collectionEnabled: false, gameDatabasePreserved: true }));
  } finally { lock.releaseLock(); }
}

// Run only after the owner has reviewed the policy and Script Project collaborators.
// This prepares empty, owner-only storage; enabling collection remains a separate explicit decision.
function prepareRegistrationStorage() {
  return withGoogleRuntime_(runtime => {
    const { env, core } = runtime, properties = PropertiesService.getScriptProperties();
    if (env.REGISTRATION_FILE_ID || env.REGISTRATION_FOLDER_ID) throw new Error('Registration storage already configured; preserved');
    if (!core.registrationConfigured({ ...env, REGISTRATION_ENABLED: 'true' })) throw new Error('Confirm processing policy, retention, admin and all links first');
    const folder = driveCreate_('ITMOGUESSR private registrations', null, undefined, 'application/vnd.google-apps.folder');
    assertPrivateRegistrationFile_(folder, true);
    const SQL = eval(cachedCode_(env.SQLITE_FILE_ID, env.SOURCE_COMMIT) + '\nloadGoogleSqlite();');
    const sqlite = new SQL.Database();
    let file;
    try { sqlite.run(core.registrationSchema); file = driveCreate_('registrations.sqlite.base64', folder, Utilities.base64Encode(bytesSigned_(sqlite.export()))); }
    finally { sqlite.close(); }
    assertPrivateRegistrationFile_(file, false, folder);
    properties.setProperties({ REGISTRATION_FOLDER_ID: folder, REGISTRATION_FILE_ID: file, REGISTRATION_ENABLED: 'false' });
    console.log('Private registration storage prepared. Collection remains disabled.');
  });
}

function inspectRegistrationConfiguration() {
  const env = PropertiesService.getScriptProperties().getProperties(), platform = googlePlatform();
  const admin = String(env.ADMIN_IDS || '').split(/[,\s]+/).find(Boolean);
  const club = platform.telegram(env, 'getChat', { chat_id: env.TELEGRAM_CHANNEL }, 'application/json', Error);
  const adminChat = admin ? platform.telegram(env, 'getChat', { chat_id: Number(admin) }, 'application/json', Error) : null;
  const chatUrl = club.username ? 'https://t.me/' + club.username : club.invite_link;
  // Derived club invite links remain private Script Properties, never repository or execution logs.
  const properties = PropertiesService.getScriptProperties();
  const defaults = {};
  if (chatUrl && !env.REGISTRATION_CHAT_URL) defaults.REGISTRATION_CHAT_URL = chatUrl;
  if (!env.REGISTRATION_INFO_CHAT) defaults.REGISTRATION_INFO_CHAT = String(club.id);
  if (!env.REGISTRATION_CHANNEL_URL) defaults.REGISTRATION_CHANNEL_URL = 'https://t.me/itmoguessr';
  if (!env.REGISTRATION_DISCORD_URL) defaults.REGISTRATION_DISCORD_URL = 'https://discord.gg/3GZCanyZep';
  if (Object.keys(defaults).length) properties.setProperties(defaults);
  console.log(JSON.stringify({ adminConfigured: Boolean(admin), adminPrivateChat: adminChat?.type === 'private',
    infoChatIsGroup: ['group','supergroup'].includes(club.type), clubChatLinkAvailable: Boolean(chatUrl),
    processingConfirmed: env.REGISTRATION_PROCESSING_CONFIRMED === 'v1', collectionEnabled: env.REGISTRATION_ENABLED === 'true' }));
}
