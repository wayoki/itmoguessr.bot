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
    (env.REGISTRATION_RETENTION_POLICY === 'until_withdrawal' ||
      (/^[1-9]\d{0,3}$/.test(String(env.REGISTRATION_RETENTION_DAYS || '')) && Number(env.REGISTRATION_RETENTION_DAYS) <= 3650)) &&
    (env.REGISTRATION_SCREENSHOT_POLICY === 'after_approval' || /^(?:[1-9]|[1-3]\d|4[0-8])$/.test(String(env.REGISTRATION_SCREENSHOT_HOURS || ''))) &&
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
  if (/^[12] магистр$/.test(String(course))) {
    const value = Number(course[0]) + Math.max(0, academicYear(now) - fromYear);
    return value > 2 ? '?' : `${value} магистр`;
  }
  if (course === '?' || !/^[1-4]$/.test(String(course))) return '?';
  const value = Number(course) + Math.max(0, academicYear(now) - fromYear);
  return value > 4 ? '?' : String(value);
}
export async function advanceCourses(env, now = regNow()) {
  const year = academicYear(now);
  if (!await rq(env, 'SELECT 1 FROM registrations WHERE course IS NOT NULL AND academic_year<? LIMIT 1', year).first()) return;
  await rq(env, `UPDATE registrations SET course=CASE
    WHEN course LIKE '% магистр' THEN CASE WHEN CAST(course AS INTEGER)+(CAST(? AS INTEGER)-academic_year)>2 THEN '?'
      ELSE CAST(CAST(course AS INTEGER)+(CAST(? AS INTEGER)-academic_year) AS TEXT)||' магистр' END
    WHEN course='?' OR CAST(course AS INTEGER)+(CAST(? AS INTEGER)-academic_year)>4 THEN '?'
    ELSE CAST(CAST(course AS INTEGER)+(CAST(? AS INTEGER)-academic_year) AS TEXT) END, academic_year=?
    WHERE course IS NOT NULL AND academic_year<?`, year, year, year, year, year, year).run();
}

const regPrompts = {
  isu: 'Введи ИСУ: ровно 6 цифр. Если ты не из ИТМО — пришли прочерк «-». /cancel — отменить анкету.',
  name: 'Как тебя зовут? Укажи короткое имя, не полное ФИО.',
  faculty: 'Напиши факультет КАПСОМ (заглавными буквами).',
  course: 'Выбери текущий курс: 1, 2, 3 или 4, 1 магистр, 2 магистр.',
  elo: 'Если играешь в GeoGuessr с Pro, напиши ELO целым числом. Если нет Pro — пришли прочерк «-».',
  screenshot: 'Пришли одно фото скриншота из myITMO, где видны ФИО и ИСУ. Обрежь оценки, документы, контакты и остальные лишние данные. /cancel — отменить.',
};
export function registrationKeyboard(text, id) {
  const button = value => ({text:value, callback_data:`reg_course:${id}:${value[0]}${value.includes('магистр') ? 'm' : ''}`});
  return text === regPrompts.course && id ? { inline_keyboard: [
    ['1','2','3','4'].map(button), ['1 магистр','2 магистр'].map(button),
  ] } : { remove_keyboard: true };
}
const regPromptReply = row => ({text:regPrompts[row.step], reply_markup:registrationKeyboard(regPrompts[row.step],row.id)});
const regAgreement = env => ({text:`<b>ПОЛЬЗОВАТЕЛЬСКОЕ СОГЛАШЕНИЕ</b>\n\n<blockquote>${regHtml(regNotice(env))}</blockquote>\n\n${regHtml(regPrompts.isu)}`,parse_mode:'HTML'});
function regNotice(env) {
  const retention = env.REGISTRATION_RETENTION_POLICY === 'until_withdrawal' ? 'Анкета хранится до запроса удаления.' : `Срок остальных анкет — ${env.REGISTRATION_RETENTION_DAYS} дней после отправки.`;
  const screenshot = env.REGISTRATION_SCREENSHOT_POLICY === 'after_approval' ? 'Ссылка на скриншот удаляется после одобрения заявки.' : `Ссылка на скриншот удаляется после одобрения заявки или через ${env.REGISTRATION_SCREENSHOT_HOURS} ч.`;
  return `Данные нужны для вступления в клуб ITMOGUESSR*, проверки принадлежности к ИТМО (для студентов ИТМО) и ручного внесения в ИСУ клуба. ИСУ, имя, факультет, курс, ELO и скриншот, если они нужны для твоей анкеты, получит администратор клуба в личной переписке Telegram. Анкета хранится отдельно в закрытом Drive владельца бота; в GitHub, логи, артефакты и публичные таблицы она не отправляется.\n\nИмя (короткое, не ФИО), факультет, курс и ELO будут видны в чате клуба по /info @username и в приветствии при входе в чат. ИСУ и скриншот остаются приватными.\n\n${env.REGISTRATION_PRIVACY_NOTICE}\n\nНезавершённая анкета удаляется через 24 часа бездействия. ${retention} ${screenshot} Бот попробует удалить сообщения с фото, но полное удаление из Telegram и его копий не гарантируется.\n\nОтправляя ИСУ или прочерк в ответ на это уведомление, ты подтверждаешь согласие с описанной обработкой. Отдельная кнопка подтверждения не нужна. /cancel — отменить незавершённую анкету. Доступ к функциям бота откроется после одобрения заявки.`;
}
const regLinks = env => `Канал: ${env.REGISTRATION_CHANNEL_URL}\nЧат: ${env.REGISTRATION_CHAT_URL}\nDiscord: ${env.REGISTRATION_DISCORD_URL}`;
const regStatus = row => row.status === 'approved' ? '✅ Заявка одобрена. Доступ к боту открыт.' : 'Ожидайте верификации. Заявка сохранена и ожидает одобрения администратора. До одобрения функции бота недоступны. Повторная заявка не создаётся.';
export async function registrationAccess(env, user) {
  const privileged = String(env.ADMIN_IDS || '').split(/[,\s]+/).includes(String(user)) || String(env.LOCATION_OWNER_ID || '') === String(user);
  if (privileged || env.REGISTRATION_ENABLED !== 'true' || env.REGISTRATION_REQUIRED !== 'true') return true;
  if (!await registrationReady(env)) return false;
  try { return Boolean(await rq(env, "SELECT 1 FROM registrations WHERE user=? AND status='approved'", user).first()); }
  catch { return false; }
}
export const registrationAccessPrompt = 'Для доступа к боту и/или регистрации в клубе ITMOGUESSR* нужна верификация. Напиши /register в личном чате бота. Если заявка уже отправлена — ожидай верификации.';
export async function registrationDeniedPrompt(env, user) {
  if (!await registrationReady(env)) return 'Сейчас не удалось проверить статус верификации. Попробуйте позже.';
  try {
    const row = await rq(env,'SELECT status FROM registrations WHERE user=?',user).first();
    if (row?.status === 'submitted') return 'Вы ещё не прошли верификацию. Ваша заявка уже отправлена. Ожидайте подтверждения администратора.';
    if (row?.status === 'draft') return 'Вы ещё не завершили регистрацию. Продолжить заполнение анкеты — /register.';
    return registrationAccessPrompt;
  } catch { return 'Сейчас не удалось проверить статус верификации. Попробуйте позже.'; }
}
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
      const label = [member.first_name, member.last_name].filter(Boolean).join(' ').trim() || member.username || 'новый участник';
      const info = row ? `\n\nИнформация:\nИмя: ${regHtml(row.name)}\nФакультет: ${regHtml(row.faculty ?? '—')}\nКурс: ${regHtml(row.course ?? '—')}\nЭло: ${row.elo ?? '—'}` : '';
      let state = 'sent';
      try {
        await send(env, 'sendMessage', { chat_id: message.chat.id, parse_mode: 'HTML',
          text: `У нас пополнение!\nПривет, <a href="tg://user?id=${member.id}">${regHtml(label)}</a>!${info}` });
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
  if (!row) return { text: 'Информация об участнике не найдена.' };
  try {
    // Usernames can change owners. Verify the current Telegram identity, fail closed on errors.
    const member = await send(env, 'getChatMember', { chat_id: message.chat.id, user_id: row.user });
    if (!member?.user || member.user.id !== row.user || regUsername(member.user.username) !== row.username ||
        !['creator','administrator','member','restricted'].includes(member.status) || (member.status === 'restricted' && !member.is_member)) {
      return { text: 'Не удалось подтвердить актуальный профиль.' };
    }
  } catch { return { text: 'Не удалось подтвердить профиль в Telegram. Попробуй позже.' }; }
  return { text: `@${row.username}\nИмя: ${row.name}\nФакультет: ${row.faculty ?? '—'}\nКурс: ${row.course ?? '—'}\nELO: ${row.elo ?? '—'}` };
}

export async function registrationMessage(env, message, command, args, send) {
  const explicit = ['/register','/privacy','/info','/registration_retry'].includes(command);
  if (message.location || (command && !explicit && !['/add','/done','/cancel'].includes(command))) return null;
  const privateChat = message.chat.type === 'private';
  if (!privateChat && (command !== '/info' || !registrationClubChat(env, message.chat))) return null;
  if (!await registrationReady(env)) return privateChat && explicit ? { text: registrationUnavailable } : null;
  try {
    await advanceCourses(env);
    if (command === '/info') return await registrationInfo(env, message, args, send);
    if (message.chat.id !== message.from.id) return null;
    await syncRegistrationUsername(env, message.from);
    const user = message.from.id, mid = message.message_id, now = regNow();
    let row = await rq(env, 'SELECT * FROM registrations WHERE user=?', user).first();
    if (command === '/privacy') return regAgreement(env);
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
      if (row.step === 'isu') {
        if (!row.consent_at) await rq(env,'UPDATE registrations SET notice=? WHERE user=? AND consent_at IS NULL',regNotice(env),user).run();
        return regAgreement(env);
      }
      return regPromptReply(row);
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
    if (!command && row.step === 'isu' && (/^[0-9]{6}$/.test(text) || /^[-—–]$/.test(text))) {
      const isu = /^[0-9]{6}$/.test(text) ? text : null;
      if (isu && await rq(env, 'SELECT 1 FROM registrations WHERE isu=? AND user<>?', isu, user).first()) return { text: 'Этот ИСУ уже занят заявкой. Проверь номер или свяжись с администратором. ' + regPrompts.isu };
      fields = { isu, is_itmo: isu ? 1 : 0, consent_at: now, public_consent_at: now }; next = 'name';
    } else if (!command && row.step === 'name' && text.length >= 1 && text.length <= 60) fields = { name: text }, next = row.is_itmo ? 'faculty' : 'elo';
    else if (!command && row.step === 'faculty' && text.length >= 1 && text.length <= 120) fields = { faculty: text.toUpperCase() }, next = 'course';
    else if (!command && row.step === 'course' && /^(?:[1-4]|[12] магистр)$/.test(text)) fields = { course: text, academic_year: academicYear(now) }, next = 'elo';
    else if (!command && row.step === 'elo' && (/^[0-9]{1,5}$/.test(text) || /^[-—–]$/.test(text))) {
      fields = { elo: /^\d/.test(text) ? Number(text) : null };
      if (row.is_itmo) next = 'screenshot';
      else { Object.assign(fields, { admin_id: Number(regAdmin(env)), status: 'approved', approved_at: now, submitted_at: now, photo_delivery: 'sent', verification_notice: 'sent' }); next = 'done'; }
    }
    else if (!command && row.step === 'screenshot' && !message.media_group_id && message.photo?.at(-1)?.file_id) {
      fields = { screenshot_file_id: message.photo.at(-1).file_id, screenshot_message: mid, screenshot_at: now,
        admin_id: Number(regAdmin(env)), status: 'submitted', submitted_at: now }; next = 'done';
    } else return regPromptReply(row);
    fields.step = next; fields.last_message = mid; fields.updated = now;
    const keys = Object.keys(fields);
    try {
      const saved = await rq(env, `UPDATE registrations SET ${keys.map(key => key + '=?').join(',')}
        WHERE user=? AND status='draft' AND last_message=?`, ...Object.values(fields), user, row.last_message).run();
      if (!regChanges(saved)) return { text: 'Ответ уже обработан. Продолжить — /register.' };
    } catch { return { text: 'Не удалось сохранить ответ. Проверь данные и повтори ввод; при занятом ИСУ свяжись с администратором.' }; }
    if (next !== 'done') return regPromptReply({...row,step:next});
    await deliverRegistration(env, row.id, send);
    return { text: (row.is_itmo ? 'Заявка сохранена. Ожидайте верификации. Доступ к функциям бота откроется после одобрения администратором.' : 'Вы успешно верифицированы! Доступ к боту открыт автоматически.') + '\n\n' + regLinks(env) };
  } catch {
    if (!privateChat) return { text: 'Информация об участнике временно недоступна.' };
    if (!explicit && ['/add','/done','/cancel'].includes(command)) return null;
    return { text: 'Регистрация временно недоступна. Сохранённая анкета не сброшена; продолжить — /register. Раунды доступны.' };
  }
}

function registrationCard(row) {
  const label = row.username ? '@' + row.username : row.name;
  return `+1 хочет добавиться\nИмя: ${regHtml(row.name)}\nИСУ: ${regHtml(row.isu ?? '— (не из ИТМО)')}\nФакультет: ${regHtml(row.faculty ?? '—')}\nКурс: ${regHtml(row.course ?? '—')}\nЭло: ${row.elo ?? '—'}\nПрофиль: <a href="tg://user?id=${row.user}">${regHtml(label)}</a>\n\n${row.status === 'approved' ? '✅ Верифицирован' : '⏳ Ожидает верификации'}`;
}
export async function deliverRegistration(env, id, send) {
  const row = await rq(env, 'SELECT * FROM registrations WHERE id=?', id).first();
  if (!row || (row.status !== 'submitted' && !(row.status === 'approved' && row.is_itmo === 0)) || String(row.admin_id) !== regAdmin(env) || row.card_delivery !== 'ready') return;
  // New requests are a single photo/caption. A legacy photo already delivered separately is reused without reposting it.
  const photo = Boolean(row.screenshot_file_id && row.photo_delivery === 'ready');
  const claimed = await rq(env, `UPDATE registrations SET card_delivery='sending',updated=?,
    photo_delivery=CASE WHEN ?=1 THEN 'sending' ELSE photo_delivery END WHERE id=? AND card_delivery='ready'`, regNow(), photo ? 1 : 0, id).run();
  if (!regChanges(claimed)) return;
  try {
    const body = {chat_id:row.admin_id,parse_mode:'HTML',protect_content:true,
      reply_markup:{inline_keyboard:row.is_itmo ? [[{text:'✅ Добавлен в ИСУ',callback_data:'reg_approve:'+row.id}]] : []}};
    if (photo) {body.photo=row.screenshot_file_id;body.caption=registrationCard(row);} else body.text=registrationCard(row);
    const result = await send(env,photo ? 'sendPhoto' : 'sendMessage',body);
    if (!Number.isSafeInteger(result?.message_id)) throw new Error('Unconfirmed delivery');
    await rq(env, `UPDATE registrations SET card_delivery='sent',photo_delivery='sent',admin_card=?,
      admin_photo=CASE WHEN ?=1 THEN ? ELSE admin_photo END,updated=? WHERE id=?`,result.message_id,photo ? 1 : 0,result.message_id,regNow(),id).run();
  } catch {
    await rq(env, `UPDATE registrations SET card_delivery='uncertain',
      photo_delivery=CASE WHEN ?=1 THEN 'uncertain' ELSE photo_delivery END WHERE id=?`,photo ? 1 : 0,id).run();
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
  await rq(env, `UPDATE registrations SET card_delivery='ready',photo_delivery=CASE WHEN photo_delivery IN ('sending','uncertain') THEN 'ready' ELSE photo_delivery END WHERE id=? AND status='submitted'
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

async function registrationCourseCallback(env, callback, send) {
  const answer = text => ({method:'answerCallbackQuery',callback_query_id:callback.id,text});
  if (callback.message?.chat?.type !== 'private' || callback.message.chat.id !== callback.from?.id || !await registrationReady(env)) return answer('Открой регистрацию в личном чате бота.');
  const match = /^reg_course:([a-zA-Z0-9-]{1,60}):([1-4]|[12]m)$/.exec(callback.data || '');
  if (!match) return answer('Эта кнопка устарела. Продолжить — /register.');
  try {
    const row = await rq(env,'SELECT * FROM registrations WHERE id=? AND user=?',match[1],callback.from.id).first();
    if (!row || row.status !== 'draft' || row.step !== 'course') return answer('Курс уже выбран или кнопка устарела. Продолжить — /register.');
    const course = match[2].endsWith('m') ? match[2][0]+' магистр' : match[2];
    const saved = await rq(env, `UPDATE registrations SET course=?,academic_year=?,step='elo',updated=?
      WHERE id=? AND user=? AND status='draft' AND step='course' AND last_message=?`,course,academicYear(),regNow(),row.id,row.user,row.last_message).run();
    if (!regChanges(saved)) return answer('Курс уже выбран. Продолжить — /register.');
    try {await send(env,'editMessageReplyMarkup',{chat_id:row.user,message_id:callback.message.message_id,reply_markup:{inline_keyboard:[]}});} catch {}
    await send(env,'sendMessage',{chat_id:row.user,text:regPrompts.elo,reply_markup:{remove_keyboard:true}});
    return answer('Курс выбран: '+course);
  } catch {return answer('Продолжить регистрацию — /register.');}
}

export async function registrationCallback(env, callback, send) {
  if (String(callback.data || '').startsWith('reg_course:')) return registrationCourseCallback(env,callback,send);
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
    try { const photoCard = Boolean(callback.message.photo || (row.admin_photo && row.admin_photo === row.admin_card));
      await send(env, photoCard ? 'editMessageCaption' : 'editMessageText', { chat_id: row.admin_id, message_id: callback.message.message_id,
      [photoCard ? 'caption' : 'text']: registrationCard({ ...row, status: 'approved' }), parse_mode:'HTML',reply_markup: { inline_keyboard: [] } }); } catch { /* DB status remains authoritative. */ }
    if (row.screenshot_file_id || row.screenshot_message || row.admin_photo) await cleanupRegistrationPhoto(env, row, send);
    const notice = await rq(env, "UPDATE registrations SET verification_notice='sending' WHERE id=? AND status='approved' AND verification_notice='ready'", id).run();
    if (regChanges(notice)) {
      try {
        await send(env, 'sendMessage', { chat_id: row.user, text: row.is_itmo
          ? 'Вы успешно верифицированы! Ваше участие в клубе отобразится в myITMO в течение 0–3 дней.'
          : 'Вы успешно верифицированы! Доступ к боту открыт.' });
        await rq(env, "UPDATE registrations SET verification_notice='sent' WHERE id=?", id).run();
      } catch { await rq(env, "UPDATE registrations SET verification_notice='uncertain' WHERE id=?", id).run(); }
    }
    return answer(regChanges(changed) ? (row.is_itmo ? '✅ Добавлен в ИСУ.' : '✅ Заявка одобрена.') : 'Уже отмечено ранее.');
  } catch { return answer('Не удалось завершить отметку. Нажми ещё раз; повторное подтверждение защищено.'); }
}

export async function registrationMaintenance(env, send, now = regNow()) {
  if (!await registrationReady(env)) return;
  await advanceCourses(env, now);
  await rq(env, "UPDATE registrations SET photo_delivery='uncertain' WHERE photo_delivery='sending' AND updated<?", now - 300).run();
  await rq(env, "UPDATE registrations SET card_delivery='uncertain' WHERE card_delivery='sending' AND updated<?", now - 300).run();
  const photoExpiry = env.REGISTRATION_SCREENSHOT_POLICY === 'after_approval' ? -1 : now - Number(env.REGISTRATION_SCREENSHOT_HOURS) * 3600;
  const recordExpiry = env.REGISTRATION_RETENTION_POLICY === 'until_withdrawal' ? -1 : now - Number(env.REGISTRATION_RETENTION_DAYS) * 86400;
  const { results } = await rq(env, `SELECT * FROM registrations WHERE screenshot_file_id IS NOT NULL AND
    (status='approved' OR screenshot_at<=? OR submitted_at<=?) LIMIT 20`, photoExpiry, recordExpiry).all();
  for (const row of results) await cleanupRegistrationPhoto(env, row, send);
  await rq(env, "DELETE FROM registrations WHERE (status='draft' AND updated<=?) OR (status<>'draft' AND submitted_at<=?)",
    now - 86400, recordExpiry).run();
  const pending = await rq(env, `SELECT id FROM registrations WHERE status='submitted' AND
    (photo_delivery='ready' OR (photo_delivery='sent' AND card_delivery='ready')) LIMIT 3`).all();
  for (const row of pending.results) await deliverRegistration(env, row.id, send);
  await rq(env, 'DELETE FROM registration_welcomes WHERE created<?', now - 7 * 86400).run();
}
