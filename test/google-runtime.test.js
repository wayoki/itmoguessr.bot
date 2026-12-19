import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { buildGoogle } from '../scripts/build-google.js';

const build = await buildGoogle();
const context = vm.createContext({ console: { log() {}, warn() {}, error() {} } });
vm.runInContext(build.sqlBundle + '\n' + build.bundle, context);
const SQL = context.loadGoogleSqlite();
const migrationSource = await readFile('google/migration.gs', 'utf8');

function fixture(membershipStatus = 'approved') {
  const sent = [];
  const core = context.createGoogleCore({
    Response: Object.assign(function(body, options) { this.body = body; this.status = options?.status ?? 200; }, { json: data => ({ data }) }),
    uuid: () => 'test-id',
    telegram(env, method, body) { sent.push({ method, body }); return { message_id: 100 + sent.length }; },
    driveFetch() { throw new Error('No Drive request expected'); },
    membershipRequest(env,user,requestId) { return membershipStatus === null ? null : {ok:true,user,request_id:requestId,status:membershipStatus,verified:membershipStatus==='approved'}; },
  });
  const sqlite = new SQL.Database();
  sqlite.run(build.schema);
  const snapshots = [];
  const env = { DB: new core.GoogleDatabase(sqlite, bytes => snapshots.push(Uint8Array.from(bytes))),
    BOT_TOKEN: 'test', WEBHOOK_SECRET: 'secret', ADMIN_IDS: '1', TELEGRAM_CHANNEL: '@club',
    SCHEDULE_ENABLED: 'true', PUBLIC_GUESS_SCORE_FROM_ROUND: '1' };
  const request = message => ({ headers: { get: () => 'secret' }, json: () => ({ update_id: message.message_id, message }) });
  const owner = (id, extra) => ({ message_id: id, chat: { id: 1, type: 'private' }, from: { id: 1 }, ...extra });
  return { core, env, sent, sqlite, snapshots, request, owner };
}

test('Google runtime refreshes an existing weekly post without including the club', () => {
  const { core, env, sent, sqlite } = fixture();
  sqlite.run("INSERT INTO rounds(id,slot,folder,latitude,longitude,chat,ends,status,updated,author_points,author_user) VALUES(1,'manual:weekly','weekly',0,0,'@club',10,'closed',10,5000,1)");
  sqlite.run("INSERT INTO guesses(round,user,name,latitude,longitude,announcement,submitted,points) VALUES(1,2,'Player',0,0,'@club',5,4000)");
  sqlite.run("INSERT INTO weekly_reports(week_start,text,status,updated,message_id,mentions) VALUES(1,'Old report','sent',100,777,'[]')");
  sqlite.run("INSERT INTO rounds(id,slot,folder,latitude,longitude,chat,ends,status,updated) VALUES(2,'manual:withdrawn','withdrawn',1,1,'@club',10,'failed',10)");
  sqlite.run("INSERT INTO guesses(round,user,name,latitude,longitude,announcement,submitted,points) VALUES(2,3,'WithdrawnPlayer',1,1,'@club',5,5000)");
  assert.equal(core.refreshWeeklyReport(env, 1).changed, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'editMessageText');
  assert.equal(sent[0].body.message_id, 777);
  assert.match(sent[0].body.text, /Player/);
  assert.doesNotMatch(sent[0].body.text, /ITMOGUESSR|WithdrawnPlayer/);
  assert.equal(core.refreshWeeklyReport(env, 1).changed, false);
  assert.equal(sent.length, 1);
  sqlite.close();
});

test('Google runtime checks Profile before creating upload sessions',()=>{
  for(const status of ['approved','submitted','unregistered',null]){
    const f=fixture(status);f.env.PROFILE_ACCESS_ENABLED='true';
    const reply=f.core.webhook(f.env,{waitUntil(){}},f.request({message_id:99,chat:{id:99,type:'private'},from:{id:99},text:'/add'}));
    assert.equal(f.env.DB.prepare('SELECT COUNT(*) AS n FROM location_upload_sessions').first('n'),status==='approved'?1:0);
    assert.match(reply.data.text,status==='approved'?/включён/:status==='submitted'?/Ожидай/:status===null?/Не удалось проверить/:/Пройди регистрацию/);
    f.sqlite.close();
  }
});

test('Google runtime retains location upload, a single guess, scoring and idempotent reveal', () => {
  const { core, env, sent, sqlite, request, owner, snapshots } = fixture();
  const ctx = { waitUntil: value => value };
  for (const message of [owner(1, { text: '/add' }), owner(2, { video: { file_id: 'video-token', file_unique_id: 'video-unique', file_size: 50000000 }, caption: 'https://www.google.com/maps/search/?api=1&query=55.75,37.61' }), owner(5, { text: '4500' }), owner(6, { text: '/done' })]) core.webhook(env, ctx, request(message));
  assert.equal(env.DB.prepare('SELECT COUNT(*) AS n FROM locations').first('n'), 1);
  core.webhook(env, ctx, request(owner(5, { text: '4500' })));
  assert.equal(env.DB.prepare('SELECT COUNT(*) AS n FROM locations').first('n'), 1);
  const end = Math.floor(Date.now() / 1000) + 300;
  core.publish(env, 'manual:test', end);
  assert.equal(sent.filter(x => x.method === 'sendVideo').length, 1);
  assert.equal(sent.find(x => x.method === 'sendVideo').body.video, 'video-token');
  core.publish(env, 'manual:test', end);
  assert.equal(sent.filter(x => x.method === 'sendVideo').length, 1);
  const player = (id, extra) => ({ message_id: id, chat: { id: 2, type: 'private' }, from: { id: 2, first_name: 'Test' }, ...extra });
  core.webhook(env, ctx, request(player(6, { text: '/start round_v2_1' })));
  core.webhook(env, ctx, request(player(70, { text: 'https://www.google.com/maps?q=55.75,37.61' })));
  assert.equal(env.DB.prepare('SELECT COUNT(*) AS n FROM guesses').first('n'), 0);
  const reply = core.webhook(env, ctx, request(player(7, { location: { latitude: 55.75, longitude: 37.61 } })));
  assert.match(reply.data.text, /5000/);
  core.webhook(env, ctx, request(player(8, { location: { latitude: 0, longitude: 0 } })));
  assert.equal(env.DB.prepare('SELECT COUNT(*) AS n FROM guesses').first('n'), 1);
  env.DB.prepare('UPDATE rounds SET ends=? WHERE id=1').bind(Math.floor(Date.now() / 1000) - 1).run();
  env.DB.prepare("INSERT INTO settings VALUES('paused','1')").run();
  core.tick(env, 'apps_script');
  const locations = sent.filter(x => x.method === 'sendLocation').length;
  assert.equal(locations, 1);
  core.tick(env, 'apps_script');
  assert.equal(sent.filter(x => x.method === 'sendLocation').length, locations);
  assert.equal(env.DB.prepare("SELECT status FROM rounds WHERE id=1").first('status'), 'closed');
  assert.ok(snapshots.length > 0);
  const restored = new SQL.Database(snapshots.at(-1));
  assert.equal(restored.exec('SELECT COUNT(*) FROM guesses')[0].values[0][0], 1);
  restored.close(); sqlite.close();
});

test('Telegram-only mode ignores legacy Drive credentials, including an empty queue after restore', () => {
  const { core, env, sent, sqlite, snapshots, request, owner } = fixture();
  env.MEDIA_SOURCE = 'telegram';
  env.DRIVE_SERVICE_ACCOUNT = '{invalid legacy configuration';
  const ctx = { waitUntil: value => value };
  for (const message of [owner(1, { text: '/add' }), owner(2, { video: { file_id: 'telegram-only-video', file_unique_id: 'telegram-only-unique' } }),
    owner(3, { location: { latitude: 55.75, longitude: 37.61 } }), owner(5, { text: '4500' }), owner(6, { text: '/done' })]) core.webhook(env, ctx, request(message));
  assert.match(core.inventory(env), /Готовы: 1/);
  assert.match(core.webhook(env, ctx, request(owner(7, { text: '/sync' }))).data.text, /Синхронизация с Drive не нужна/);
  const restored = new SQL.Database(snapshots.at(-1));
  env.DB = new core.GoogleDatabase(restored, () => {});
  core.publish(env, 'manual:telegram-only', Math.floor(Date.now() / 1000) + 300);
  assert.equal(sent.filter(x => x.method === 'sendVideo').at(-1).body.video, 'telegram-only-video');
  assert.match(core.inventory(env), /Готовы: 0/);
  core.publish(env, 'manual:empty-telegram', Math.floor(Date.now() / 1000) + 300);
  assert.equal(sent.filter(x => x.method === 'sendVideo').length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(core.scanLocations(env, {}, 12))), { locations: [], next: null, done: true });
  restored.close(); sqlite.close();
});

test('Google database rolls back a failed multi-statement operation without persisting it', () => {
  const { env, snapshots, sqlite } = fixture();
  assert.throws(() => env.DB.batch([
    env.DB.prepare("INSERT INTO settings VALUES('transaction','1')"),
    env.DB.prepare("INSERT INTO settings VALUES('transaction','2')"),
  ]));
  assert.equal(env.DB.prepare("SELECT value FROM settings WHERE key='transaction'").first(), null);
  assert.equal(snapshots.length, 0);
  sqlite.close();
});

test('Google transformed webhook accepts only authenticated updates', () => {
  const { core, env, request, owner, sqlite } = fixture();
  const response = core.webhook(env, { waitUntil() {} }, { headers: { get: () => 'wrong' }, json: () => { throw new Error('must not parse'); } });
  assert.equal(response.status, 403);
  const reply = core.webhook(env, { waitUntil() {} }, request({ ...owner(1, { text: '/add' }), from: { id: 99 } }));
  assert.match(reply.data.text, /включён/);
  sqlite.close();
});

test('migration preserves Telegram IDs and notifications without executing import triggers', () => {
  const source = fixture(), destination = fixture();
  const ctx = { waitUntil: value => value };
  for (const message of [source.owner(1, { text: '/add' }), source.owner(2, { video: { file_id: 'persistent-telegram-video', file_unique_id: 'persistent-unique' } }),
    source.owner(3, { text: '55.75, 37.61' }), source.owner(5, { text: '4500' })]) source.core.webhook(source.env, ctx, source.request(message));
  source.core.publish(source.env, 'manual:migration', Math.floor(Date.now() / 1000) + 300);
  const names = ['rounds','guesses','selected','settings','outbox','prepared_media','retired_locations','weekly_reports','monthly_reports','locations','location_upload_sessions'];
  const data = { version: 1, env: { BOT_TOKEN: 'private-test-token', WEBHOOK_SECRET: 'private-test-secret' },
    tables: Object.fromEntries(names.map(name => [name, source.env.DB.prepare('SELECT * FROM ' + name).all().results])) };
  const properties = {};
  let persisted = 0;
  const sandbox = vm.createContext({ console, Date, PropertiesService: { getScriptProperties: () => ({ getProperty: key => properties[key], setProperties: values => Object.assign(properties, values) }) },
    withGoogleRuntime_: action => action({ sqlite: destination.sqlite, env: { DATA_FOLDER_ID: 'private' }, persist() { persisted++; } }),
    driveCreate_() {}, Utilities: { base64Encode: () => 'private-test-backup' }, bytesSigned_: x => x,
  });
  vm.runInContext(migrationSource, sandbox);
  sandbox.migrateSource_ = () => data;
  const result = vm.runInContext('migrateImport_()', sandbox);
  assert.equal(result.counts.rounds, 1);
  assert.equal(destination.env.DB.prepare('SELECT file_id FROM locations').first('file_id'), 'persistent-telegram-video');
  assert.equal(destination.env.DB.prepare('SELECT COUNT(*) AS n FROM outbox').first('n'), data.tables.outbox.length);
  assert.equal(destination.env.DB.prepare("SELECT value FROM settings WHERE key='paused'").first('value'), '1');
  assert.equal(properties.BOT_TOKEN, 'private-test-token');
  assert.ok(!JSON.stringify(result).includes('private-test-token'));
  assert.equal(persisted, 1);
  data.tables.locations[0].unexpected_column = 'reject';
  assert.throws(() => vm.runInContext('migrateImport_()', sandbox), /UnexpectedColumn/);
  assert.equal(persisted, 1);
  assert.equal(destination.env.DB.prepare('SELECT file_id FROM locations').first('file_id'), 'persistent-telegram-video');
  properties.GOOGLE_BOT_ACTIVE = 'true';
  assert.throws(() => vm.runInContext('migrateImport_()', sandbox), /AlreadyActive/);
  source.sqlite.close(); destination.sqlite.close();
});

test('Telegram acknowledgement uses a direct HTML response rather than a content redirect', async () => {
  const sandbox = vm.createContext({ HtmlService: { createHtmlOutput: value => ({ http: 200, body: value }) } });
  vm.runInContext(await readFile('google/bootstrap.gs', 'utf8'), sandbox);
  const ack = vm.runInContext('telegramAck_()', sandbox);
  assert.equal(ack.http, 200);
  assert.equal(ack.body, 'OK');
});

test('an existing Apps Script database keeps Telegram media and drafts during the feature migration', () => {
  const { core, sqlite } = fixture();
  sqlite.close();
  const old = new SQL.Database();
  old.run(build.schema.split("ALTER TABLE locations ADD COLUMN media_type")[0]);
  old.run("INSERT INTO locations VALUES('unique','old-telegram-id',55,37,3400,1,123)");
  old.run("INSERT INTO location_upload_sessions VALUES(1,'points',234,'pending-id','pending-unique',12,14)");
  let persisted = 0;
  const db = new core.GoogleDatabase(old, () => persisted++);
  assert.equal(db.prepare("SELECT file_id FROM locations").first("file_id"), "old-telegram-id");
  assert.equal(db.prepare("SELECT media_type FROM locations").first("media_type"), "video");
  assert.equal(db.prepare("SELECT file_id FROM location_upload_sessions").first("file_id"), "pending-id");
  assert.equal(db.prepare("SELECT step FROM location_upload_sessions").first("step"), "points");
  new core.GoogleDatabase(old, () => persisted++);
  assert.equal(persisted, 1);
  old.close();
});

test('daily timer publishes only one round, reveals at 23:59 and opens next at midnight', () => {
  const {core,env,sent,sqlite} = fixture();
  const date = '2026-12-17';
  const base = Date.parse(date+'T00:00:00+03:00');
  const actualNow = vm.runInContext('Date.now', context);
  context.scheduledNow = base;
  vm.runInContext('Date.now = () => scheduledNow',context);
  try {
    env.MEDIA_SOURCE = 'telegram';
    for (let i=1;i<=2;i++) sqlite.run('INSERT INTO locations(file_unique_id,file_id,latitude,longitude,author_points,owner,created) VALUES(?,?,?,?,?,?,?)',['unique-'+i,'video-'+i,i,i,5000,1,base/1000]);
    context.scheduledNow = base+7*3600*1000+55*60*1000;
    core.tick(env,'apps_script');
    assert.equal(sent.filter(x=>x.method==='sendVideo').length,0);
    context.scheduledNow = base;
    core.tick(env,'apps_script'); core.tick(env,'apps_script');
    assert.equal(sent.filter(x=>x.method==='sendVideo').length,1);
    assert.match(sent.find(x=>x.method==='sendVideo').body.caption,/23:59 МСК/);
    context.scheduledNow = base+86339*1000;
    core.tick(env,'apps_script');
    assert.equal(sent.filter(x=>x.method==='sendLocation').length,0);
    context.scheduledNow = base+86340*1000;
    core.tick(env,'apps_script'); core.tick(env,'apps_script');
    assert.equal(sent.filter(x=>x.method==='sendLocation').length,1);
    assert.equal(sent.filter(x=>x.method==='sendVideo').length,1);
    context.scheduledNow = base+86400*1000;
    core.tick(env,'apps_script'); core.tick(env,'apps_script');
    assert.equal(sent.filter(x=>x.method==='sendVideo').length,2);
    assert.equal(env.DB.prepare("SELECT COUNT(*) AS n FROM rounds WHERE status='active'").first('n'),1);
  } finally { context.actualNow = actualNow; vm.runInContext('Date.now = actualNow',context); sqlite.close(); }
});


test('withdrawn panorama returns to the front of the queue, without deleting its round', () => {
  const {core,env,sent,sqlite} = fixture();
  const now = Math.floor(Date.now()/1000);
  env.MEDIA_SOURCE = 'telegram';
  for (let i=1;i<=3;i++) sqlite.run('INSERT INTO locations(file_unique_id,file_id,latitude,longitude,author_points,owner,created) VALUES(?,?,?,?,?,?,?)',['unique-'+i,'video-'+i,i,i,5000,1,now]);
  sqlite.run("INSERT INTO rounds(id,slot,folder,latitude,longitude,chat,ends,status,updated) VALUES(76,'morning:2026-12-17','telegram:unique-2',2,2,'@club',?,'failed',?)",[now+300,now]);
  sqlite.run("INSERT INTO settings VALUES('priority_location','telegram:unique-2')");
  core.publish(env,'daily:next',now+300);
  assert.equal(sent.find(x=>x.method==='sendVideo').body.video,'video-2');
  assert.equal(env.DB.prepare('SELECT status FROM rounds WHERE id=76').first('status'),'failed');
  core.publish(env,'daily:another',now+500);
  assert.notEqual(sent.filter(x=>x.method==='sendVideo').at(-1).body.video,'video-2');
  sqlite.close();
});


test('withdrawing an early round preserves guesses, suppresses results and requeues the panorama', () => {
  const {core,env,sent,sqlite} = fixture();
  const now = Math.floor(Date.now()/1000);
  env.MEDIA_SOURCE = 'telegram';
  sqlite.run("INSERT INTO locations(file_unique_id,file_id,latitude,longitude,author_points,owner,created) VALUES('withdrawn','video-withdrawn',2,2,5000,1,?)",[now]);
  sqlite.run("INSERT INTO rounds(id,slot,folder,latitude,longitude,chat,ends,status,updated,message_id) VALUES(76,'morning:2026-12-17','telegram:withdrawn',2,2,'@club',?,'active',?,3006)",[now+300,now]);
  sqlite.run("INSERT INTO guesses(round,user,name,latitude,longitude,announcement,submitted,points) VALUES(76,2,'Player',1,1,'@club',?,8)",[now]);
  const result = core.withdrawEarlyRound(env,76,3006);
  assert.equal(result.excludedGuesses,1);
  assert.equal(result.requeued,true);
  assert.equal(env.DB.prepare('SELECT status FROM rounds WHERE id=76').first('status'),'failed');
  assert.equal(env.DB.prepare('SELECT COUNT(*) AS n FROM guesses WHERE round=76').first('n'),1);
  core.tick(env,'apps_script');
  assert.equal(sent.length,0);
  core.publish(env,'daily:next',now+500);
  assert.equal(sent.find(x=>x.method==='sendVideo').body.video,'video-withdrawn');
  assert.equal(env.DB.prepare('SELECT id FROM rounds WHERE slot=?').bind('daily:next').first('id'),77);
  sqlite.close();
});

test('January Apps Script tick compares full December and November without a prior sent report', () => {
  const { core, env, sent, sqlite } = fixture();
  const midnight = date => Date.parse(date + 'T00:00:00+03:00') / 1000;
  env.LOCATION_OWNER_ID = '44';
  const rounds = [
    ['2026-11-01', 1000, 2000], ['2026-11-30', 4000, 2000],
    ['2026-12-01', 1000, 1000], ['2026-12-15', 2000, 4000], ['2026-12-31', 3000, 2500],
    ['2027-01-01', 5000, 5000], ['2026-12-20', 5000, 5000, 'failed'],
  ];
  for (const [i, [date, decline, growth, status = 'closed']] of rounds.entries()) {
    const at = midnight(date);
    sqlite.run("INSERT INTO rounds(id,slot,folder,latitude,longitude,chat,ends,status,updated) VALUES(?,?,?,0,0,'@club',?,?,?)",
      [i + 1, 'manual:' + i, 'folder' + i, at, status, at]);
    for (const [user, name, points] of [[42, 'Decline', decline], [43, 'Growth', growth], [44, 'Club', i < 2 ? 500 : 5000]]) {
      sqlite.run("INSERT INTO guesses(round,user,name,latitude,longitude,announcement,submitted,points) VALUES(?,?,?,0,0,'@club',?,?)",
        [i + 1, user, name, at, points]);
    }
  }
  sqlite.run("UPDATE outbox SET status='sent'");
  sqlite.run("INSERT INTO weekly_reports(week_start,text,status,updated,mentions) VALUES(1,'old','sent',?,?)",
    [midnight('2026-12-15'), JSON.stringify([{user:44,name:'Club'}, {user:45,name:'Flagged',club:true}, {user:43,name:'Growth'}])]);
  const actualNow = vm.runInContext('Date.now', context);
  vm.runInContext("Date.now = () => Date.parse('2027-01-01T09:30:00+03:00')", context);
  try {
    core.tick(env, 'apps_script');
    assert.equal(sent.length, 1);
    const { text } = sent[0].body;
    assert.doesNotMatch(text, /Club|Flagged|200%/);
    assert.match(text, /Decline.*2\s000 очков в среднем/);
    const progress = text.split('Самые прогрессирующие')[1].split('Самые отметившиеся')[0];
    assert.match(progress, /Growth.*на 25%/);
    assert.doesNotMatch(progress, /Decline/);
    assert.match(text, /Самые отметившиеся.*Growth/s);
  } finally {
    context.DateNow = actualNow;
    vm.runInContext('Date.now = DateNow', context);
    delete context.DateNow;
    sqlite.close();
  }
});
