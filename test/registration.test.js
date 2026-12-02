import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../index.js';
import { academicYear, advancedCourse, registrationConfigured, registrationMessage, registrationCallback,
  registrationMaintenance, registrationInvite, registrationGreeting, registrationAccess, registrationKeyboard } from '../registration.js';

const schema = readFileSync(new URL('../registration.sql', import.meta.url), 'utf8');
function adapter(sql, snapshots = []) {
  const DB = { prepare(query) {
    return { bind(...values) {
      const statement = sql.prepare(query);
      return {
        first: async key => { const row = statement.get(...values); return row ? key ? row[key] : row : null; },
        all: async () => ({ results: statement.all(...values) }),
        run: async () => { const result = statement.run(...values); snapshots.push(true); return result; },
      };
    } };
  }, async batch(statements) {
    sql.exec('BEGIN');
    try { const result = []; for (const statement of statements) result.push(await statement.run()); sql.exec('COMMIT'); return result; }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
  } };
  return DB;
}
function fixture() {
  const privateSql = new DatabaseSync(':memory:'); privateSql.exec(schema);
  const gameSql = new DatabaseSync(':memory:');
  const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
  for (const migration of journal.entries) gameSql.exec(readFileSync(new URL('../drizzle/' + migration.tag + '.sql', import.meta.url), 'utf8'));
  const env = { DB: adapter(gameSql), REGISTRATION_DB: adapter(privateSql), REGISTRATION_STORAGE_VERIFIED: true,
    REGISTRATION_ENABLED: 'true', REGISTRATION_PROCESSING_CONFIRMED: 'v2', REGISTRATION_PRIVACY_NOTICE: 'Тестовый оператор; отзыв — в личку администратору.',
    REGISTRATION_RETENTION_DAYS: '365', REGISTRATION_SCREENSHOT_HOURS: '24', REGISTRATION_INFO_CHAT: '-10010',
    REGISTRATION_CHAT_URL: 'https://t.me/test_club', REGISTRATION_CHANNEL_URL: 'https://t.me/test_announcements',
    REGISTRATION_DISCORD_URL: 'https://discord.gg/test', ADMIN_IDS: '1,9', BOT_TOKEN: 'test', WEBHOOK_SECRET: 'test-secret' };
  let mid = 1;
  const message = (text, user = 2, extra = {}) => ({ message_id: mid++, chat: { id: user, type: 'private' },
    from: { id: user, username: 'test_' + user }, text, ...extra });
  const sent = [];
  const send = async (env, method, body) => {
    sent.push({ method, body });
    if (method === 'getChatMember') return { user: { id: body.user_id, username: 'test_' + body.user_id }, status: 'member' };
    return { message_id: 100 + sent.length };
  };
  const route = (m, sender = send) => {
    const [command, ...args] = (m.text || '').trim().split(/\s+/);
    return registrationMessage(env, m, command.startsWith('/') ? command : '', args.join(' '), sender);
  };
  const complete = async (user = 2, isu = '000002', visible = true, sender = send) => {
    for (const text of ['/register',isu,'Аня','ФИТИП','4','-']) await route(message(text, user), sender);
    if (!visible) privateSql.prepare('UPDATE registrations SET public_profile=0 WHERE user=?').run(user);
    return route(message('', user, { photo: [{ file_id: 'private-myitmo', file_unique_id: 'private-unique' }] }), sender);
  };
  const callback = row => ({ id: 'callback-id', data: 'reg_approve:' + row.id, from: { id: 1 },
    message: { message_id: row.admin_card, chat: { id: 1, type: 'private' } } });
  return { env, privateSql, gameSql, message, route, complete, send, sent, callback };
}

test('September boundary is Moscow midnight, skipped years and unknown course are stable', () => {
  const at = date => Date.parse(date) / 1000;
  assert.equal(academicYear(at('2027-08-31T20:59:59Z')), 2026);
  assert.equal(academicYear(at('2027-08-31T21:00:00Z')), 2027);
  assert.equal(advancedCourse('1', 2026, at('2029-09-01T00:00:00+03:00')), '4');
  assert.equal(advancedCourse('4', 2026, at('2027-09-01T00:00:00+03:00')), '?');
  assert.equal(advancedCourse('1', 2026, at('2031-09-01T00:00:00+03:00')), '?');
  assert.equal(advancedCourse('?', 2026, at('2031-09-01T00:00:00+03:00')), '?');
});

test('collection fails closed without each policy/storage prerequisite and does not touch game data', async () => {
  const f = fixture();
  for (const key of ['REGISTRATION_ENABLED','REGISTRATION_PROCESSING_CONFIRMED','REGISTRATION_PRIVACY_NOTICE',
    'REGISTRATION_RETENTION_DAYS','REGISTRATION_SCREENSHOT_HOURS','REGISTRATION_CHAT_URL','REGISTRATION_INFO_CHAT','ADMIN_IDS']) {
    const value = f.env[key]; f.env[key] = '';
    assert.equal(registrationConfigured(f.env), false, key);
    assert.match((await f.route(f.message('/register'))).text, /Не присылай/);
    f.env[key] = value;
  }
  f.env.REGISTRATION_STORAGE_VERIFIED = false;
  assert.match((await f.route(f.message('/register'))).text, /Не присылай/);
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 0);
  f.env.openRegistration = () => { throw new Error('Private error content'); };
  assert.match((await f.route(f.message('/register'))).text, /Не присылай/);
  assert.equal(await f.route(f.message('private screenshot')), null);
  assert.equal(f.gameSql.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE '%registration%'").get().n, 0);
});

test('six steps require consent, validate input, resume and reserve ISU without duplicates', async () => {
  const f = fixture();
  assert.match(await registrationInvite(f.env, 2), /register/);
  assert.equal(await registrationInvite(f.env, 2), '');
  await f.route(f.message('/register'));
  assert.equal(f.privateSql.prepare('SELECT consent_at FROM registrations').get().consent_at, null);
  for (const invalid of ['12345','1234567','１２３４５６','abcdef','123 45']) assert.match((await f.route(f.message(invalid))).text, /ровно 6 цифр/);
  await f.route(f.message('000002'));
  assert.match((await f.route(f.message('/register'))).text, /Как тебя зовут/);
  await f.route(f.message('Аня')); await f.route(f.message('ФИТИП'));
  assert.match((await f.route(f.message('5'))).text, /1, 2, 3 или 4/);
  await f.route(f.message('2'));
  assert.match((await f.route(f.message('1.5'))).text, /целым/);
  await f.route(f.message('1200'));
  const photo = f.message('', 2, { photo: [{ file_id: 'myitmo' }] });
  assert.match((await f.route(photo)).text, /Заявка сохранена/);
  await f.route(photo); await f.route(f.message('/register')); await f.route(f.message('/cancel'));
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 1);
  assert.equal(f.sent.filter(x => x.method === 'sendPhoto').length, 1);
  assert.equal(f.sent.filter(x => x.method === 'sendMessage').length, 0);
  assert.match(f.sent.find(x => x.method === 'sendPhoto').body.caption, /tg:\/\/user\?id=2/);
  assert.ok(f.sent.filter(x => ['sendPhoto','sendMessage'].includes(x.method)).every(x => x.body.chat_id === 1 && x.body.protect_content));
  for (const text of ['/register']) await f.route(f.message(text, 3));
  assert.match((await f.route(f.message('000002', 3))).text, /уже занят/);
  assert.throws(() => f.privateSql.prepare("INSERT INTO registrations(user,id,isu,last_message,created,updated) VALUES(3,'duplicate','000002',1,1,1)").run());
  assert.equal(f.gameSql.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='registrations'").get().n, 0);
  assert.ok(!JSON.stringify(f.gameSql.prepare('SELECT * FROM settings').all()).includes('000002'));
});

test('cancel frees only an unfinished application; old message replay cannot restart a completed application', async () => {
  const f = fixture();
  for (const text of ['/register','000002']) await f.route(f.message(text));
  await f.route(f.message('/cancel'));
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 0);
  await f.complete();
  const id = f.privateSql.prepare('SELECT id FROM registrations').get().id;
  await f.route({ ...f.message('/register'), message_id: 1 });
  assert.equal(f.privateSql.prepare('SELECT id FROM registrations').get().id, id);
});

test('admin callback is recipient-bound, idempotent and removes stored screenshot references', async () => {
  const f = fixture(); await f.complete();
  const row = f.privateSql.prepare('SELECT * FROM registrations').get();
  const callback = f.callback(row);
  assert.match((await registrationCallback(f.env, { ...callback, from: { id: 9 } }, f.send)).text, /Только администратор/);
  assert.match((await registrationCallback(f.env, { ...callback, message: { ...callback.message, message_id: 999 } }, f.send)).text, /устарела/);
  assert.match((await registrationCallback(f.env, callback, f.send)).text, /Добавлен/);
  assert.match((await registrationCallback(f.env, callback, f.send)).text, /Уже отмечено/);
  const approved = f.privateSql.prepare('SELECT * FROM registrations').get();
  assert.equal(approved.status, 'approved'); assert.equal(approved.approved_by, 1);
  assert.equal(approved.screenshot_file_id, null); assert.equal(approved.admin_photo, null);
  assert.equal(f.sent.filter(x => x.method === 'deleteMessage').length, 2);
  assert.deepEqual(f.sent.find(x => x.method === 'editMessageCaption').body.reply_markup.inline_keyboard, []);
});

test('unknown send outcome is never blindly retried and explicit admin recovery is protected', async () => {
  const f = fixture(); let attempts = 0;
  const failing = async (env, method, body) => { if (method === 'sendPhoto') { attempts++; throw new Error('Network failed after send'); } return f.send(env, method, body); };
  await f.complete(2, '000002', true, failing);
  await f.route(f.message('/register'), failing);
  await registrationMaintenance(f.env, failing);
  assert.equal(attempts, 1);
  const row = f.privateSql.prepare('SELECT * FROM registrations').get();
  assert.equal(row.photo_delivery, 'uncertain');
  assert.match((await f.route(f.message(`/registration_retry ${row.id} photo повторить`, 2))).text, /администратору/);
  await f.route(f.message(`/registration_retry ${row.id} photo повторить`, 1));
  assert.equal(f.privateSql.prepare('SELECT photo_delivery FROM registrations').get().photo_delivery, 'sent');
});

test('public info is opt-in, club-only and never contains ISU or screenshot; mutable usernames are reverified', async () => {
  const f = fixture(); await f.complete(); await f.complete(3, '000003', false);
  const group = args => f.message(args, 4, { chat: { id: -10010, type: 'supergroup' } });
  const publicCard = (await f.route(group('/info @test_2'))).text;
  for (const field of ['Аня','ФИТИП','Курс: 4','ELO: —']) assert.ok(publicCard.includes(field));
  for (const secret of ['000002','private-myitmo','tg://','ИСУ','consent']) assert.ok(!publicCard.includes(secret));
  assert.match((await f.route(group('/info @test_3'))).text, /не найдена/);
  assert.match((await f.route(f.message('/info @test_2'))).text, /общем чате/);
  assert.equal(await f.route({ ...group('/info @test_2'), chat: { id: -10011, type: 'supergroup' } }), null);
  assert.match((await f.route(group('/info @test_2'), async () => ({ user: { id: 2, username: 'new_handle' }, status: 'member' }))).text, /подтвердить/);
  f.privateSql.prepare('UPDATE registrations SET public_profile=0 WHERE user=2').run();
  assert.equal(await f.route(f.message('/info_off')),null);
  assert.match((await f.route(group('/info @test_2'))).text, /не найдена/);
  f.privateSql.prepare('UPDATE registrations SET public_profile=1 WHERE user=2').run();
  assert.match((await f.route(group('/info @test_2'))).text, /ФИТИП/);
});

test('maintenance advances courses once, expires abandoned drafts and purges photo refs even if Telegram refuses deletion', async () => {
  const f = fixture(); await f.complete();
  f.privateSql.exec("UPDATE registrations SET academic_year=2026,course='4',screenshot_at=1");
  const now = Date.parse('2029-09-01T00:00:00+03:00') / 1000;
  // Keep the application within its agreed retention for this time-travel check.
  f.privateSql.prepare('UPDATE registrations SET submitted_at=?').run(now);
  await registrationMaintenance(f.env, async () => { throw new Error('Telegram 48h limit'); }, now);
  await registrationMaintenance(f.env, f.send, now);
  let row = f.privateSql.prepare('SELECT * FROM registrations').get();
  assert.equal(row.course, '?'); assert.equal(row.academic_year, 2029);
  assert.equal(row.screenshot_file_id, null); assert.equal(row.cleanup_state, 'manual');
  await f.route(f.message('/register', 3));
  f.privateSql.exec("UPDATE registrations SET updated=1 WHERE user=3");
  await registrationMaintenance(f.env, f.send, now);
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations WHERE user=3').get().n, 0);
});

test('registration preserves round deep links and game pins; upload and registration sessions cannot overlap', async () => {
  const f = fixture();
  await f.route(f.message('/register'));
  assert.equal(await f.route(f.message('/start round_v2_1')), null);
  assert.equal(await f.route(f.message('', 2, { location: { latitude: 0, longitude: 0 } })), null);
  assert.match((await f.route(f.message('/add'))).text, /Сначала заверши/);
  await f.route(f.message('/cancel'));
  f.gameSql.exec("INSERT INTO location_upload_sessions(user,step,last_message) VALUES(2,'video',1)");
  assert.match((await f.route(f.message('/register'))).text, /done/);
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 0);
});

test('ordinary Worker stays collection-disabled by default and ignores commands for another bot', async () => {
  const f = fixture(); f.env.REGISTRATION_ENABLED = 'false';
  const request = message => new Request('https://bot.example/telegram', { method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' }, body: JSON.stringify({ update_id: message.message_id, message }) });
  const response = await worker.fetch(request(f.message('/register')), f.env, { waitUntil() {} });
  assert.match((await response.json()).text, /Не присылай/);
  assert.equal((await worker.fetch(request(f.message('/register@other_bot')), f.env, { waitUntil() {} })).status, 200);
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 0);
});

test('a broken private database cannot intercept map guesses, round links or other admin commands', async () => {
  const f = fixture();
  f.env.REGISTRATION_DB = { prepare() { throw new Error('Private database unavailable'); } };
  assert.equal(await f.route(f.message('/start round_v2_1')), null);
  assert.equal(await f.route(f.message('/moderation', 1)), null);
  assert.equal(await f.route(f.message('', 2, { location: { latitude: 0, longitude: 0 } })), null);
  assert.equal(await f.route(f.message('/add')), null);
  assert.match(await registrationInvite(f.env, 2), /Раунды доступны/);
});

test('a new Telegram owner of a formerly used username can register without inheriting the former profile', async () => {
  const f = fixture(); await f.complete();
  await f.route(f.message('/register', 3, { from: { id: 3, username: 'test_2' } }));
  const rows = f.privateSql.prepare('SELECT user,username FROM registrations ORDER BY user').all();
  assert.equal(rows[0].username, null);
  assert.equal(rows[1].username, 'test_2');
});

test('club join greets with linked identity and database fields once, with no private fields', async () => {
  const f = fixture(); await f.complete();
  const join = f.message('', 5, { chat: { id: -10010, type: 'supergroup' },
    new_chat_members: [{ id: 2, username: 'test_2', first_name: 'Аня', last_name: 'Иванова' }] });
  f.sent.length = 0;
  await registrationGreeting(f.env, join, f.send);
  await registrationGreeting(f.env, join, f.send);
  assert.equal(f.sent.length, 1);
  const post = f.sent[0].body;
  assert.equal(post.chat_id, -10010); assert.equal(post.parse_mode, 'HTML');
  for (const text of ['У нас пополнение!', '<a href="tg://user?id=2">Аня Иванова</a>', 'Имя: Аня', 'Факультет: ФИТИП', 'Курс: 4', 'Эло: —']) assert.ok(post.text.includes(text), text);
  for (const secret of ['000002','private-myitmo','ИСУ','@test_2']) assert.ok(!post.text.includes(secret));
  await registrationGreeting(f.env, { ...join, message_id: 999, chat: { id: -999, type: 'supergroup' } }, f.send);
  assert.equal(f.sent.length, 1);
});

test('hidden and unregistered members get a greeting without a card; HTML is escaped and unknown sends are not retried', async () => {
  const f = fixture(); await f.complete(2, '000002', false);
  f.sent.length = 0;
  const join = f.message('', 5, { chat: { id: -10010, type: 'supergroup' },
    new_chat_members: [{ id: 2, first_name: '<Test & Name>' }, { id: 3, first_name: 'Новый', username: 'test_3' }, { id: 4, is_bot: true }] });
  await registrationGreeting(f.env, join, f.send);
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[0].body.text, /&lt;Test &amp; Name&gt;/);
  assert.ok(!f.sent[0].body.text.includes('ФИТИП'));
  assert.equal(f.sent[1].body.text, 'У нас пополнение!\nПривет, <a href="tg://user?id=3">Новый</a>!');
  let attempts = 0;
  const failed = { ...join, message_id: 9999, new_chat_members: [{ id: 10, username: 'another' }] };
  const fail = async () => { attempts++; throw new Error('Unconfirmed Telegram send'); };
  await registrationGreeting(f.env, failed, fail); await registrationGreeting(f.env, failed, fail);
  assert.equal(attempts, 1);
});

test('group messages ignore private commands and never post registration notices', async () => {
  const f = fixture();
  f.env.REGISTRATION_REQUIRED = 'true';
  const call = async (text, user = 2, type = 'supergroup') => {
    const message = f.message(text, user, { chat: { id: -10010, type } });
    const response = await worker.fetch(new Request('https://bot.example/telegram', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' },
      body: JSON.stringify({ update_id: message.message_id, message }),
    }), f.env, { waitUntil() {} });
    assert.equal(response.status, 200);
    return response.text();
  };
  for (const type of ['group', 'supergroup']) {
    for (const user of [1, 2]) {
      for (const command of ['/start', '/start@itmoguessr_bot round_v2_1', '/register', '/register@itmoguessr_bot', '/add', '/privacy', 'Привет']) {
        assert.equal(await call(command, user, type), 'OK', command);
      }
    }
  }
  assert.equal(await call('/info @test_1'), 'OK');
  assert.match(JSON.parse(await call('/info @test_2', 1)).text, /не найдена/);
  f.env.REGISTRATION_ENABLED = 'false';
  assert.equal(await call('/info @test_2', 1), 'OK');
  assert.equal(f.privateSql.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 0);
});

test('non-ITMO applicants provide only dash, name and ELO and submit without a photo', async () => {
  const f = fixture();
  for (const user of [2,3]) {
    assert.match((await f.route(f.message('/register', user))).text, /не из ИТМО/);
    await f.route(f.message('-',user));
    const next = await f.route(f.message('Гость',user));
    assert.match(next.text, /Pro/); assert.ok(!next.text.includes('Факультет'));
    assert.match((await f.route(f.message('1400',user))).text, /автоматически/);
  }
  const rows = f.privateSql.prepare('SELECT * FROM registrations ORDER BY user').all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.isu === null && row.faculty === null && row.course === null && row.is_itmo === 0 && row.status === 'approved'));
  assert.equal(f.sent.filter(item => item.method === 'sendPhoto').length, 0);
  assert.equal(f.sent.filter(item => item.method === 'sendMessage').length, 2);
  assert.deepEqual(f.sent[0].body.reply_markup.inline_keyboard, []);assert.equal(await registrationAccess({...f.env,REGISTRATION_REQUIRED:'true'},2),true);
});

test('required registration blocks game commands and voting until approval, while preserving admin access and draft answers', async () => {
  const f = fixture(); f.env.REGISTRATION_REQUIRED = 'true';
  const request = message => new Request('https://bot.example/telegram', { method:'POST', headers:{'X-Telegram-Bot-Api-Secret-Token':'test-secret'}, body:JSON.stringify({update_id:message.message_id,message}) });
  const call = m => worker.fetch(request(m),f.env,{waitUntil(){}});
  for (const command of ['/start','/add','/start round_v2_1']) assert.match((await (await call(f.message(command))).json()).text,/нужна верификация/);
  assert.equal(await registrationAccess(f.env,1),true);
  assert.equal(await registrationAccess(f.env,9),true);
  await call(f.message('/register'));
  assert.match((await (await call(f.message('000002'))).json()).text,/Как тебя зовут/);
  assert.match((await (await call(f.message('Студент'))).json()).text,/КАПСОМ/);
  // Complete using the isolated Telegram sender rather than network access.
  for(const text of ['ФИТИП','2','1200'])await f.route(f.message(text));await f.route(f.message('',2,{photo:[{file_id:'test-photo'}]}));
  assert.equal(await registrationAccess(f.env,2),false);
  const voteRequest = new Request('https://bot.example/telegram',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':'test-secret'},body:JSON.stringify({update_id:500,callback_query:{id:'vote',from:{id:2},data:'panorama_vote:1:1'}})});
  assert.match((await (await worker.fetch(voteRequest,f.env,{waitUntil(){}})).json()).text,/Ожидайте подтверждения/);
  const row=f.privateSql.prepare('SELECT * FROM registrations WHERE user=2').get();
  await registrationCallback(f.env,f.callback(row),f.send);
  assert.equal(await registrationAccess(f.env,2),true);
  assert.match((await (await call(f.message('/start'))).json()).text,/Открой раунд/);
});

test('after-approval photo policy retains pending photos and withdrawal policy retains submitted profiles', async () => {
  const f = fixture(); f.env.REGISTRATION_SCREENSHOT_POLICY='after_approval';f.env.REGISTRATION_RETENTION_POLICY='until_withdrawal';
  await f.complete();
  f.privateSql.exec('UPDATE registrations SET screenshot_at=1,submitted_at=1');
  await registrationMaintenance(f.env,f.send);
  let row=f.privateSql.prepare('SELECT * FROM registrations').get();
  assert.equal(row.screenshot_file_id,'private-myitmo');
  await registrationCallback(f.env,f.callback(row),f.send);
  row=f.privateSql.prepare('SELECT * FROM registrations').get();
  assert.equal(row.screenshot_file_id,null);assert.equal(row.status,'approved');
});


test('faculty is uppercased and all six course buttons support masters progression', async () => {
  const f=fixture();
  for(const text of ['/register','000002','Аня']) await f.route(f.message(text));
  assert.match((await f.route(f.message('/register'))).text,/КАПСОМ/);
  const course=(await f.route(f.message('фитип'))).text;
  assert.deepEqual(registrationKeyboard(course,f.privateSql.prepare('SELECT id FROM registrations').get().id).inline_keyboard.flat().map(b=>b.text),['1','2','3','4','1 магистр','2 магистр']);
  await f.route(f.message('1 магистр'));
  let row=f.privateSql.prepare('SELECT * FROM registrations').get();
  assert.equal(row.faculty,'ФИТИП');assert.equal(row.course,'1 магистр');
  assert.equal(registrationKeyboard('ELO').remove_keyboard,true);
  const now=Date.parse('2029-09-01T00:00:00+03:00')/1000;
  assert.equal(advancedCourse('1 магистр',2028,now),'2 магистр');
  assert.equal(advancedCourse('2 магистр',2028,now),'?');
  assert.equal(advancedCourse('1 магистр',2026,now),'?');
  f.privateSql.prepare('UPDATE registrations SET academic_year=2028,updated=?').run(now);
  await registrationMaintenance(f.env,f.send,now);
  assert.equal(f.privateSql.prepare('SELECT course FROM registrations').get().course,'2 магистр');
});

test('approval notifies the applicant once with myITMO timing and avoids that promise for guests', async () => {
  const f=fixture();
  assert.match((await f.complete()).text,/Ожидайте верификации/);
  const row=f.privateSql.prepare('SELECT * FROM registrations WHERE user=2').get();
  await registrationCallback(f.env,f.callback(row),f.send);
  await registrationCallback(f.env,f.callback(row),f.send);
  const notifications=f.sent.filter(s=>s.method==='sendMessage'&&s.body.chat_id===2);
  assert.equal(notifications.length,1);
  assert.match(notifications[0].body.text,/успешно верифицированы/);
  assert.match(notifications[0].body.text,/myITMO.*0–3 дней/);
  for(const text of ['/register','-','Гость','-'])await f.route(f.message(text,3));
  const guest=f.privateSql.prepare('SELECT * FROM registrations WHERE user=3').get();
  assert.equal(guest.status,'approved');assert.equal(guest.verification_notice,'sent');
});

test('agreement uses HTML heading/quote, short links and no visible step counters or toggle commands',async()=>{
 const f=fixture();const reply=await f.route(f.message('/register'));
 assert.equal(reply.parse_mode,'HTML');assert.ok(reply.text.startsWith('<b>ПОЛЬЗОВАТЕЛЬСКОЕ СОГЛАШЕНИЕ</b>'));
 assert.match(reply.text,/<blockquote>[\s\S]+<\/blockquote>/);assert.ok(!reply.text.includes('/info_off'));
 assert.equal(await f.route(f.message('/info_off')),null);
 for(const text of ['000002','Аня','ФИТИП']){const r=await f.route(f.message(text));assert.ok(!/\b\d\/6/.test(r.text));}
 const row=f.privateSql.prepare('SELECT * FROM registrations').get();
 const course=await f.route(f.message('/register'));assert.equal(course.reply_markup.inline_keyboard.flat().length,6);
 const button=course.reply_markup.inline_keyboard[1][0];
 const cb={id:'course-button',data:button.callback_data,from:{id:2},message:{message_id:99,chat:{id:2,type:'private'}}};
 const wrong=await registrationCallback(f.env,{...cb,from:{id:3}},f.send);assert.match(wrong.text,/личном/);
 assert.equal(f.privateSql.prepare('SELECT step FROM registrations').get().step,'course');
 const next=await registrationCallback(f.env,cb,f.send);assert.match(next.text,/1 магистр/);
 assert.equal(f.privateSql.prepare('SELECT course FROM registrations').get().course,'1 магистр');
 assert.equal(f.privateSql.prepare('SELECT step FROM registrations').get().step,'elo');
 const n=f.sent.filter(x=>x.method==='sendMessage').length;await registrationCallback(f.env,cb,f.send);
 assert.equal(f.sent.filter(x=>x.method==='sendMessage').length,n);
});

test('new admin request is exactly one photo and caption, with no request number',async()=>{
 const f=fixture();const reply=await f.complete();
 assert.match(reply.text,/Канал:/);assert.match(reply.text,/Чат:/);assert.ok(!reply.text.includes('ТГ'));
 assert.equal(f.sent.length,1);const post=f.sent[0];assert.equal(post.method,'sendPhoto');
 assert.match(post.body.caption,/Имя: Аня/);assert.match(post.body.caption,/ИСУ: 000002/);
 const row=f.privateSql.prepare('SELECT * FROM registrations').get();
 assert.ok(!post.body.caption.includes(row.id));assert.ok(!post.body.caption.includes('Заявка:'));
 assert.equal(row.admin_photo,row.admin_card);assert.ok(post.body.caption.length<1024);
});


test('submitted applicants see a waiting status on start and round links without a register invitation',async()=>{
 const f=fixture();f.env.REGISTRATION_REQUIRED='true';await f.complete();
 const call=async message=>{const response=await worker.fetch(new Request('https://bot.example/telegram',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':'test-secret'},body:JSON.stringify({update_id:message.message_id,message})}),f.env,{waitUntil(){}});return response.json();};
 for(const text of ['/start','/start round_v2_1','/info @test_2']){
  const response=await call(f.message(text));
  assert.match(response.text,/ещё не прошли верификацию/);assert.match(response.text,/заявка уже отправлена/);assert.ok(!response.text.includes('/register'));
 }
 assert.equal(f.gameSql.prepare('SELECT COUNT(*) AS n FROM selected').get().n,0);
 const fresh=await call(f.message('/start',3));assert.match(fresh.text,/\/register/);
 await f.route(f.message('/register',3));
 const draft=await call(f.message('/start',3));assert.match(draft.text,/не завершили регистрацию/);
 const row=f.privateSql.prepare('SELECT * FROM registrations WHERE user=2').get();await registrationCallback(f.env,f.callback(row),f.send);
 const approved=await call(f.message('/start'));assert.match(approved.text,/Открой раунд/);
});
