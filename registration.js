// Registration PII lives ONLY in REGISTRATION_DB, never DB, settings, logs or exports.
const rq = (env, sql, ...args) => env.REGISTRATION_DB.prepare(sql).bind(...args);
const regNow = () => Math.floor(Date.now() / 1000);
const regChanges = result => Number(result.meta?.changes ?? result.changes ?? 0);
const regUsername = value => /^[a-z0-9_]{1,32}$/i.test(value || '') ? value.toLowerCase() : null;
const regAdmin = env => String(env.ADMIN_IDS || '').split(/[,\s]+/).find(Boolean) || '';
const regSafe = value => String(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
const regHtml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export const registrationUnavailable = 'Регистрация пока недоступна: администратор должен подтвердить защищённое хранение и порядок обработки данных. Не присылай ИСУ или скриншот. Раунды и /add доступны.';

export function registrationConfigured(env) {
  return env.REGISTRATION_ENABLED === 'true' && env.REGISTRATION_PROCESSING_CONFIRMED === 'v2' &&
    Boolean(env.REGISTRATION_PRIVACY_NOTICE?.trim()) && /^\d{1,15}$/.test(regAdmin(env)) && Number(regAdmin(env)) > 0 &&
    /^[1-9]\d{0,3}$/.test(String(env.REGISTRATION_RETENTION_DAYS || '')) &&
    Number(env.REGISTRATION_RETENTION_DAYS) <= 3650 &&
    /^(?:[1-9]|[1-3]\d|4[0-8])$/.test(String(env.REGISTRATION_SCREENSHOT_HOURS || '')) &&
    /^https:\/\/t\.me\/[a-zA-Z0-9_+/-]+$/.test(env.REGISTRATION_CHAT_URL || '') &&
    /^https:\/\/t\.me\/[a-zA-Z0-9_]+$/.test(env.REGISTRATION_CHANNEL_URL || '') &&
    /^https:\/\/discord\.gg\/[a-zA-Z0-9-]+$/.test(env.REGISTRATION_DISCORD_URL || '') &&
    Boolean(env.REGISTRATION_INFO_CHAT);
}

export async function registrationReady(env) {
  if (!registrationConfigured(env)) return false;
  try {
    if (env.openRegistration) env.REGISTRATION_DB = await env.openRegistration();
    return Boolean(env.REGISTRATION_DB && env.REGISTRATION_STORAGE_VERIFIED === true);
  } catch { return false; } // A registration storage outage must not take down rounds.
}

export function academicYear(now = regNow()) {
  const date = new Date((now + 3 * 3600) * 1000); // Moscow is UTC+3; independent of executor timezone.
  return date.getUTCFullYear() - (date.getUTCMonth() < 8 ? 1 : 0);
}
export function advancedCourse(course, fromYear, now = regNow()) {
  if (course === '?' || !/^[1-4]$/.test(String(course))) return '?';
  const value = Number(course) + Math.max(0, academicYear(now) - fromYear);
  return value > 4 ? '?' : String(value);
}
export async function advanceCourses(env, now = regNow()) {
  const year = academicYear(now);
  if (!await rq(env, 'SELECT 1 FROM registrations WHERE course IS NOT NULL AND academic_year<? LIMIT 1', year).first()) return;
  await rq(env, `UPDATE registrations SET course=CASE
    WHEN course='?' OR CAST(course AS INTEGER)+(?-academic_year)>4 THEN '?'
    ELSE CAST(CAST(course AS INTEGER)+(?-academic_year) AS TEXT) END, academic_year=?
    WHERE course IS NOT NULL AND academic_year<?`, year, year, year, year).run();
}

const regPrompts = {
  isu: '1/6. Введи ИСУ: ровно 6 цифр. /cancel — отменить анкету.',
  name: '2/6. Как тебя зовут? Укажи короткое имя, не полное ФИО. Это имя будет видно в /info и приветствии в чате клуба. Скрыть карточку — /info_off.',
  faculty: '3/6. Напиши факультет.',
  course: '4/6. Укажи текущий курс: 1, 2, 3 или 4.',
  elo: '5/6. Если играешь в GeoGuessr с Pro, напиши ELO целым числом. Если нет Pro — пришли прочерк «-».',
  screenshot: '6/6. Пришли одно фото скриншота из myITMO, где видны ФИО и ИСУ. Обрежь оценки, документы, контакты и остальные лишние данные. Файл не скачивается ботом; фото передаётся только администратору в личку. /cancel — отменить.',
};
function regNotice(env) {
  return `Данные нужны для проверки принадлежности к ИТМО и ручного внесения в ИСУ клуба ITMOGUESSR*. ИСУ, имя, факультет, курс, ELO и скриншот получит администратор клуба в личной переписке Telegram. Анкета хранится отдельно в закрытом Drive владельца бота; в GitHub, логи, артефакты и публичные таблицы она не отправляется.\n\nИмя (короткое, не ФИО), факультет, курс и ELO будут видны в чате клуба по /info @username и в приветствии при входе в чат. ИСУ и скриншот остаются приватными. Скрыть публичную карточку и данные в приветствии можно через /info_off.\n\n${env.REGISTRATION_PRIVACY_NOTICE}\n\nНезавершённая анкета удаляется через 24 часа бездействия; срок остальных анкет — ${env.REGISTRATION_RETENTION_DAYS} дней после отправки. Ссылка на скриншот удаляется после отметки администратора или через ${env.REGISTRATION_SCREENSHOT_HOURS} ч. Бот попробует удалить сообщения с фото, но полное удаление из Telegram и его копий не гарантируется.\n\nОтправляя ИСУ в ответ на это уведомление, ты подтверждаешь согласие с описанной обработкой. Отдельная кнопка подтверждения не нужна. /cancel — отменить незавершённую анкету.\n\n${regPrompts.isu}`;
}
const regLinks = env => `Ссылки клуба:\nТГ чат: ${env.REGISTRATION_CHAT_URL}\nТГ канал: ${env.REGISTRATION_CHANNEL_URL}\nDiscord: ${env.REGISTRATION_DISCORD_URL}`;
const regStatus = row => row.status === 'approved' ? '✅ Добавлен в ИСУ.' : 'Заявка сохранена и ожидает отметки администратора. Повторная заявка не создаётся.';
function registrationClubChat(env, chat) {
  const target = String(env.REGISTRATION_INFO_CHAT);
  return ['group','supergroup'].includes(chat.type) &&
    (String(chat.id) === target || (target.startsWith('@') && regUsername(chat.username) === target.slice(1).toLowerCase()));
}

export async function registrationGreeting(env, message, send) {
  if (!message.new_chat_members?.length || !Number.isSafeInteger(message.message_id) ||
      !registrationClubChat(env, message.chat) || !await registrationReady(env)) return;
  try {
    await advanceCourses(env);
    for (const member of message.new_chat_members) {
      if (member.is_bot || !Number.isSafeInteger(member.id)) continue;
      await syncRegistrationUsername(env, member);
      const saved = await rq(env, `INSERT OR IGNORE INTO registration_welcomes(chat,message,user,created,status)
        VALUES(?,?,?,?,'sending')`, message.chat.id, message.message_id, member.id, regNow()).run();
      if (!regChanges(saved)) continue;
      const row = await rq(env, `SELECT name,faculty,course,elo FROM registrations
        WHERE user=? AND public_profile=1 AND status IN ('submitted','approved')`, member.id).first();
      const label = member.username ? '@' + member.username : member.first_name || 'новый участник';
      const info = row ? `Информация:\nИмя: ${regHtml(row.name)}\nФакультет: ${regHtml(row.faculty)}\nКурс: ${regHtml(row.course)}\nЭло: ${row.elo ?? '—'}`
        : 'Публичная информация пока недоступна. Регистрация — /register в личке бота.';
      let state = 'sent';
      try {
        await send(env, 'sendMessage', { chat_id: message.chat.id, parse_mode: 'HTML',
          text: `У нас пополнение!\nПривет, <a href="tg://user?id=${member.id}">${regHtml(label)}</a>!\n\n${info}` });
      } catch { state = 'uncertain'; }
      await rq(env, 'UPDATE registration_welcomes SET status=? WHERE chat=? AND message=? AND user=?', state, message.chat.id, message.message_id, member.id).run();
    }
  } catch { /* Do not log personal data or interrupt game updates on greeting failure. */ }
}

async function syncRegistrationUsername(env, from) {
  const username = regUsername(from.username);
  const current = await rq(env, 'SELECT username FROM registrations WHERE user=?', from.id).first();
  if (current && current.username === username) return;
  if (!current) {
    if (username) await rq(env, 'UPDATE registrations SET username=NULL WHERE username=? AND user<>?', username, from.id).run();
    return;
  }
  await env.REGISTRATION_DB.batch([
    rq(env, 'UPDATE registrations SET username=NULL WHERE username=? AND user<>?', username, from.id),
    rq(env, 'UPDATE registrations SET username=? WHERE user=?', username, from.id),
  ]);
}

export async function registrationInvite(env, user) {
  if (!await registrationReady(env)) return '\n\nДля вступления в клуб — /register. Пока регистрация готовится, не присылай персональные данные.';
  try {
    const row = await rq(env, 'SELECT status FROM registrations WHERE user=?', user).first();
    if (row && row.status !== 'draft') return '';
    const saved = await rq(env, 'INSERT OR IGNORE INTO registration_starts VALUES(?)', user).run();
    return regChanges(saved) ? '\n\nДля регистрации в клубе напиши /register.' : '';
  } catch { return '\n\nРегистрация временно недоступна. Раунды доступны.'; }
}

async function registrationInfo(env, message, args, send) {
  const inClub = registrationClubChat(env, message.chat);
  if (!inClub) return { text: 'Команда /info доступна в общем чате клуба.' };
  const match = /^@([a-z0-9_]{1,32})$/i.exec(args);
  if (!match) return { text: 'Использование: /info @username' };
  await syncRegistrationUsername(env, message.from);
  // Select public columns explicitly. ISU, screenshot, consent and moderation data never enter a group response.
  const row = await rq(env, `SELECT user,username,name,faculty,course,elo FROM registrations
    WHERE username=? AND public_profile=1 AND status IN ('submitted','approved')`, match[1].toLowerCase()).first();
  if (!row) return { text: 'Публичная карточка не найдена. Участник может включить её через /info_on в личке бота.' };
  try {
    // Usernames can change owners. Verify the current Telegram identity, fail closed on errors.
    const member = await send(env, 'getChatMember', { chat_id: message.chat.id, user_id: row.user });
    if (!member?.user || member.user.id !== row.user || regUsername(member.user.username) !== row.username ||
        !['creator','administrator','member','restricted'].includes(member.status) || (member.status === 'restricted' && !member.is_member)) {
      return { text: 'Не удалось подтвердить актуальный профиль. Участнику нужно написать боту в личку.' };
    }
  } catch { return { text: 'Не удалось подтвердить профиль в Telegram. Попробуй позже.' }; }
  return { text: `@${row.username}\nИмя: ${row.name}\nФакультет: ${row.faculty}\nКурс: ${row.course}\nELO: ${row.elo ?? '—'}` };
}

export async function registrationMessage(env, message, command, args, send) {
  const explicit = ['/register','/privacy','/info','/info_on','/info_off','/registration_retry'].includes(command);
  if (message.location || (command && !explicit && !['/add','/done','/cancel'].includes(command))) return null;
  if (message.chat.type !== 'private' && command !== '/info') return null;
  if (!await registrationReady(env)) return explicit ? { text: registrationUnavailable } : null;
  try {
    await advanceCourses(env);
    if (command === '/info') return registrationInfo(env, message, args, send);
    if (message.chat.type !== 'private') return null;
    if (message.chat.id !== message.from.id) return null;
    await syncRegistrationUsername(env, message.from);
    const user = message.from.id, mid = message.message_id, now = regNow();
    let row = await rq(env, 'SELECT * FROM registrations WHERE user=?', user).first();
    if (command === '/privacy') return { text: regNotice(env) };
    if (command === '/info_off' || command === '/info_on') {
      if (!row) return { text: 'Сначала начни /register.' };
      await rq(env, 'UPDATE registrations SET public_profile=?,public_consent_at=? WHERE user=?', command === '/info_on' ? 1 : 0, now, user).run();
      return { text: command === '/info_on' ? 'Разрешён показ имени, факультета, курса и ELO в чате клуба по /info @username. Скрыть — /info_off.' : 'Публичная карточка скрыта.' };
    }
    if (command === '/registration_retry') return retryRegistration(env, user, args, send);
    if (command === '/register') {
      if (row?.status === 'draft' && now - row.updated >= 86400) {
        await rq(env, "DELETE FROM registrations WHERE user=? AND status='draft'", user).run();
        row = null;
      }
      if (row && row.status !== 'draft') return { text: regStatus(row) + '\n\n' + regLinks(env) };
      const upload = await env.DB.prepare("SELECT 1 FROM location_upload_sessions WHERE user=? AND step<>'off'").bind(user).first();
      if (upload) return { text: 'Сначала заверши добавление панорам командой /done, затем /register.' };
      if (!row) {
        await rq(env, `INSERT INTO registrations(user,id,username,last_message,created,updated,notice)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(user) DO NOTHING`, user, crypto.randomUUID(), regUsername(message.from.username), mid, now, now, regNotice(env)).run();
        row = await rq(env, 'SELECT * FROM registrations WHERE user=?', user).first();
      }
      return { text: row.step === 'isu' ? row.notice : regPrompts[row.step] };
    }
    if (!row || row.status !== 'draft') return explicit ? { text: row ? regStatus(row) : 'Начни регистрацию: /register.' } : null;
    if (command === '/cancel') {
      if (!Number.isSafeInteger(mid) || mid <= row.last_message) return { text: 'Это сообщение уже обработано.' };
      await rq(env, "DELETE FROM registrations WHERE user=? AND status='draft'", user).run();
      return { text: 'Незавершённая анкета удалена. Начать заново — /register.' };
    }
    // A round deep link or a map pin must still reach the existing game handler.
    if (command === '/start' || message.location) return null;
    if (command === '/add') return { text: 'Сначала заверши регистрацию или отмени анкету через /cancel, затем /add.' };
    if (command) return null;
    if (!Number.isSafeInteger(mid) || mid <= row.last_message) return { text: 'Это сообщение уже обработано. ' + regPrompts[row.step] };
    if (now - row.updated >= 86400) {
      await rq(env, "DELETE FROM registrations WHERE user=? AND status='draft'", user).run();
      return { text: 'Срок незавершённой анкеты истёк. Начни заново: /register.' };
    }
    let fields = {}, next;
    const text = regSafe(message.text || '');
    if (!command && row.step === 'isu' && /^[0-9]{6}$/.test(text)) {
      if (await rq(env, 'SELECT 1 FROM registrations WHERE isu=? AND user<>?', text, user).first()) return { text: 'Этот ИСУ уже занят заявкой. Проверь номер или свяжись с администратором. ' + regPrompts.isu };
      fields = { isu: text, consent_at: now, public_consent_at: now }; next = 'name';
    } else if (!command && row.step === 'name' && text.length >= 1 && text.length <= 60) fields = { name: text }, next = 'faculty';
    else if (!command && row.step === 'faculty' && text.length >= 1 && text.length <= 120) fields = { faculty: text }, next = 'course';
    else if (!command && row.step === 'course' && /^[1-4]$/.test(text)) fields = { course: text, academic_year: academicYear(now) }, next = 'elo';
    else if (!command && row.step === 'elo' && (/^[0-9]{1,5}$/.test(text) || /^[-—–]$/.test(text))) fields = { elo: /^\d/.test(text) ? Number(text) : null }, next = 'screenshot';
    else if (!command && row.step === 'screenshot' && !message.media_group_id && message.photo?.at(-1)?.file_id) {
      fields = { screenshot_file_id: message.photo.at(-1).file_id, screenshot_message: mid, screenshot_at: now,
        admin_id: Number(regAdmin(env)), status: 'submitted', submitted_at: now }; next = 'done';
    } else return { text: regPrompts[row.step] };
    fields.step = next; fields.last_message = mid; fields.updated = now;
    const keys = Object.keys(fields);
    try {
      const saved = await rq(env, `UPDATE registrations SET ${keys.map(key => key + '=?').join(',')}
        WHERE user=? AND status='draft' AND last_message=?`, ...Object.values(fields), user, row.last_message).run();
      if (!regChanges(saved)) return { text: 'Ответ уже обработан. Продолжить — /register.' };
    } catch { return { text: 'Не удалось сохранить ответ. Проверь данные и повтори ввод; при занятом ИСУ свяжись с администратором.' }; }
    if (next !== 'done') return { text: regPrompts[next] };
    await deliverRegistration(env, row.id, send);
    return { text: 'Заявка сохранена. Администратор вручную отметит внесение в ИСУ.\n\n' + regLinks(env) };
  } catch {
    if (!explicit && ['/add','/done','/cancel'].includes(command)) return null;
    return { text: 'Регистрация временно недоступна. Сохранённая анкета не сброшена; продолжить — /register. Раунды доступны.' };
  }
}

function registrationCard(row) {
  return `+1 хочет добавиться\nЗаявка: ${row.id}\nИмя: ${row.name}\nИСУ: ${row.isu}\nФакультет: ${row.faculty}\nКурс: ${row.course}\nELO: ${row.elo ?? '—'}\nTelegram: tg://user?id=${row.user}${row.username ? '\n@' + row.username : ''}\n\n${row.status === 'approved' ? '✅ Добавлен в ИСУ' : '⏳ Ожидает ручного внесения в ИСУ'}`;
}
export async function deliverRegistration(env, id, send) {
  let row = await rq(env, 'SELECT * FROM registrations WHERE id=?', id).first();
  if (!row || row.status !== 'submitted' || String(row.admin_id) !== regAdmin(env)) return;
  for (const stage of ['photo','card']) {
    const field = stage + '_delivery';
    if (row[field] !== 'ready') continue;
    const claimed = await rq(env, `UPDATE registrations SET ${field}='sending',updated=? WHERE id=? AND ${field}='ready'`, regNow(), id).run();
    if (!regChanges(claimed)) return;
    try {
      if (stage === 'photo' && !row.screenshot_file_id) {
        await rq(env, "UPDATE registrations SET photo_delivery='sent' WHERE id=?", id).run();
      } else {
        const result = await send(env, stage === 'photo' ? 'sendPhoto' : 'sendMessage', stage === 'photo'
          ? { chat_id: row.admin_id, photo: row.screenshot_file_id, caption: `Проверка myITMO. Заявка ${row.id}. После проверки отметь отдельную карточку.`, protect_content: true }
          : { chat_id: row.admin_id, text: registrationCard(row), protect_content: true,
            reply_markup: { inline_keyboard: [[{ text: '✅ Добавлен в ИСУ', callback_data: 'reg_approve:' + row.id }]] } });
        if (!Number.isSafeInteger(result?.message_id)) throw new Error('Unconfirmed delivery');
        await rq(env, `UPDATE registrations SET ${field}='sent',admin_${stage}=?,updated=? WHERE id=?`, result.message_id, regNow(), id).run();
      }
    } catch {
      // Telegram has no idempotency key. Unknown outcomes require explicit admin recovery, never blind retries.
      await rq(env, `UPDATE registrations SET ${field}='uncertain' WHERE id=?`, id).run();
      return;
    }
    row = await rq(env, 'SELECT * FROM registrations WHERE id=?', id).first();
  }
}

async function retryRegistration(env, user, args, send) {
  if (String(user) !== regAdmin(env)) return { text: 'Эта команда доступна администратору регистрации.' };
  const match = /^([a-f0-9-]{36}) (photo|card) повторить$/.exec(args);
  if (!match) {
    const { results } = await rq(env, `SELECT id,photo_delivery,card_delivery FROM registrations
      WHERE status='submitted' AND (photo_delivery IN ('sending','uncertain') OR card_delivery IN ('sending','uncertain')) LIMIT 20`).all();
    return { text: 'Неопределённые доставки:\n' + results.map(r => `${r.id}: photo=${r.photo_delivery}, card=${r.card_delivery}`).join('\n') +
      '\nПроверь личку, чтобы не продублировать фото/карточку. Для явного повтора: /registration_retry ID photo|card повторить' };
  }
  await rq(env, `UPDATE registrations SET ${match[2]}_delivery='ready' WHERE id=? AND status='submitted'
    AND admin_id=? AND ${match[2]}_delivery IN ('sending','uncertain')`, match[1], user).run();
  await deliverRegistration(env, match[1], send);
  return { text: 'Запрос повтора обработан. Проверить неопределённые доставки — /registration_retry.' };
}

async function cleanupRegistrationPhoto(env, row, send) {
  let complete = true;
  for (const [chatId, messageId] of [[row.admin_id, row.admin_photo], [row.user, row.screenshot_message]]) {
    if (!messageId) continue;
    try { await send(env, 'deleteMessage', { chat_id: chatId, message_id: messageId }); }
    catch { complete = false; }
  }
  // Never retain an active reference after moderation, including if Telegram refuses deletion.
  await rq(env, `UPDATE registrations SET screenshot_file_id=NULL,screenshot_message=NULL,admin_photo=NULL,
    cleanup_state=? WHERE id=?`, complete ? 'done' : 'manual', row.id).run();
}

export async function registrationCallback(env, callback, send) {
  if (!String(callback.data || '').startsWith('reg_approve:')) return null;
  const answer = text => ({ method: 'answerCallbackQuery', callback_query_id: callback.id, text });
  if (String(callback.from?.id) !== regAdmin(env) || callback.message?.chat?.type !== 'private' ||
      String(callback.message.chat.id) !== regAdmin(env)) return answer('Только администратор регистрации может поставить отметку.');
  if (!await registrationReady(env)) return answer('Регистрация сейчас отключена.');
  try {
    const id = callback.data.slice('reg_approve:'.length);
    const row = await rq(env, 'SELECT * FROM registrations WHERE id=?', id).first();
    if (!row || row.status === 'draft' || String(row.admin_id) !== regAdmin(env) ||
        (row.admin_card !== callback.message.message_id && !['sending','uncertain'].includes(row.card_delivery))) return answer('Заявка не найдена или карточка устарела.');
    const changed = await rq(env, `UPDATE registrations SET status='approved',approved_at=?,approved_by=?,
      admin_card=?,card_delivery='sent' WHERE id=? AND status='submitted'`, regNow(), callback.from.id, callback.message.message_id, id).run();
    // Repeated clicks may repair an interrupted UI/cleanup, but cannot approve twice.
    try { await send(env, 'editMessageText', { chat_id: row.admin_id, message_id: callback.message.message_id,
      text: registrationCard({ ...row, status: 'approved' }), reply_markup: { inline_keyboard: [] } }); } catch { /* DB status remains authoritative. */ }
    if (row.screenshot_file_id || row.screenshot_message || row.admin_photo) await cleanupRegistrationPhoto(env, row, send);
    return answer(regChanges(changed) ? '✅ Добавлен в ИСУ.' : 'Уже отмечено ранее.');
  } catch { return answer('Не удалось завершить отметку. Нажми ещё раз; повторное подтверждение защищено.'); }
}

export async function registrationMaintenance(env, send, now = regNow()) {
  if (!await registrationReady(env)) return;
  await advanceCourses(env, now);
  await rq(env, "UPDATE registrations SET photo_delivery='uncertain' WHERE photo_delivery='sending' AND updated<?", now - 300).run();
  await rq(env, "UPDATE registrations SET card_delivery='uncertain' WHERE card_delivery='sending' AND updated<?", now - 300).run();
  const { results } = await rq(env, `SELECT * FROM registrations WHERE screenshot_file_id IS NOT NULL AND
    (status='approved' OR screenshot_at<=? OR updated<=?) LIMIT 20`, now - Number(env.REGISTRATION_SCREENSHOT_HOURS) * 3600,
  now - Number(env.REGISTRATION_RETENTION_DAYS) * 86400).all();
  for (const row of results) await cleanupRegistrationPhoto(env, row, send);
  await rq(env, "DELETE FROM registrations WHERE (status='draft' AND updated<=?) OR (status<>'draft' AND submitted_at<=?)",
    now - 86400, now - Number(env.REGISTRATION_RETENTION_DAYS) * 86400).run();
  const pending = await rq(env, `SELECT id FROM registrations WHERE status='submitted' AND
    (photo_delivery='ready' OR (photo_delivery='sent' AND card_delivery='ready')) LIMIT 3`).all();
  for (const row of pending.results) await deliverRegistration(env, row.id, send);
  await rq(env, 'DELETE FROM registration_welcomes WHERE created<?', now - 7 * 86400).run();
}
