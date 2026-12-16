import { tg, soft, esc, ROOT_ADMINS, ROOT_MODS, CHANNEL_ID, channelLink } from './tg.js';
import * as db from './store.js';
import * as L from './logic.js';

const WELCOME = '📝 <b>Бот приёма публикаций</b>\n\n' +
  'Добро пожаловать. Бот предназначен для отправки постов в канал.\n' +
  'Поддерживаются текст, фото, видео, документы, аудио и другие медиа.\n\n' +
  '<b>Порядок отправки:</b>\n' +
  '1. Отправьте материалы поста — до 10 сообщений, они объединяются в один черновик.\n' +
  '2. Нажмите «📤 Отправить» или используйте команду /send.\n' +
  '3. Дождитесь решения модерации — бот пришлёт уведомление.\n\n' +
  'Отправка доступна только подписчикам канала.';

const cmdList = (cmds) => cmds.map((c) => `/${c.command} — ${c.description}`).join('\n');

const HELP_USER = 'ℹ️ <b>Справка</b>\n\nОтправьте боту текст или медиа (до 10 сообщений), затем нажмите «📤 Отправить» или /send. Пост будет проверен модерацией, о решении придёт уведомление.\n\n<b>Команды:</b>\n' + cmdList(L.USER_CMDS);
const HELP_MOD = '🛡 <b>Справка модератора</b>\n\nЗаявки приходят с кнопками «✅ Одобрить» / «❌ Отклонить». Решение автоматически обновляется у всех модераторов и администраторов.\n\n<b>Команды модератора:</b>\n' + cmdList(L.MOD_CMDS) + '\n\n<b>Общие команды:</b>\n' + cmdList(L.USER_CMDS);
const HELP_ADMIN = '👑 <b>Справка администратора</b>\n\nКнопки под заявкой: одобрить/отклонить, блокировка, вайтлист, информация об авторе, публикация отклонённого поста, удаление из канала.\n💎 Вайтлист — посты пользователя публикуются автоматически, администраторам приходит уведомление.\n💡 Команды /ban, /white и подобные можно применять ответом на сообщение поста — id подставится автоматически.\n\n<b>Команды администратора:</b>\n' + cmdList(L.ADMIN_CMDS) + '\n\n<b>Общие команды:</b>\n' + cmdList(L.USER_CMDS);

export async function onUpdate(u) {
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.message && u.message.chat.type === 'private') return onMessage(u.message);
}

async function onMessage(m) {
  const uid = m.from.id;
  await db.cmd('HSET', `u:${uid}`, 'name', [m.from.first_name, m.from.last_name].filter(Boolean).join(' '), 'username', m.from.username || '');
  const staff = await db.isMod(uid);
  if (!staff && (await db.isBanned(uid))) return L.notify(uid, '⛔ Вы заблокированы. Отправка публикаций запрещена.');
  if (m.text?.startsWith('/')) return onCommand(m);

  const item = L.itemFrom(m);
  if (!item) return L.notify(uid, 'ℹ️ Поддерживаемые форматы: текст, фото, видео, GIF, документы, аудио, голосовые и видеосообщения, стикеры.');
  const d = (await db.getDraft(uid)) || { items: [], ack: null };
  if (d.items.length >= 10) return L.notify(uid, '⚠️ Достигнут лимит — 10 сообщений в одном посте. Отправьте черновик (/send) или очистите его (/cancel).');
  d.items.push(item);
  await db.setDraft(uid, d);

  const white = await db.isWhite(uid);
  const text = `🧺 Черновик: ${d.items.length} сообщ.${white ? '\n⚡ Вы в вайтлисте — пост будет опубликован сразу.' : ''}\nДобавьте материалы или нажмите «Отправить».`;
  const kb = { inline_keyboard: [[{ text: '📤 Отправить', callback_data: 'u:send' }, { text: '🗑 Очистить', callback_data: 'u:clear' }]] };
  let ok = null;
  if (d.ack) ok = await soft(tg('editMessageText', { chat_id: uid, message_id: d.ack, text, reply_markup: kb }));
  if (!ok) {
    const nm = await tg('sendMessage', { chat_id: uid, text, reply_markup: kb });
    d.ack = nm.message_id;
    await db.setDraft(uid, d);
  }
}

async function finishAck(uid, d, text) {
  if (d.ack) {
    const r = await soft(tg('editMessageText', { chat_id: uid, message_id: d.ack, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }));
    if (r) return;
  }
  await L.notify(uid, text);
}

async function submit(uid, from) {
  if (!(await db.isMod(uid)) && (await db.isBanned(uid))) return L.notify(uid, '⛔ Вы заблокированы. Отправка публикаций запрещена.');
  const d = await db.getDraft(uid);
  if (!d?.items?.length) return L.notify(uid, '📭 Черновик пуст. Сначала отправьте текст или медиа.');
  if (!(await L.isSubscribed(uid))) return L.askSub(uid);

  const id = await db.nextId();
  const p = {
    id, uid, name: [from.first_name, from.last_name].filter(Boolean).join(' '), username: from.username || '',
    items: d.items, status: 'pending', created: Date.now(), controls: [], channel_ids: [], auto: false,
  };
  await db.stat('total');
  await db.bump(`u:${uid}`, 'sent');

  if (await db.isWhite(uid)) {
    p.auto = true;
    try { await L.publish(p); } catch (e) { console.error('autopub:', e); return L.notify(uid, '⚠️ Не удалось опубликовать пост. Повторите /send через минуту.'); }
    await db.delDraft(uid);
    await finishAck(uid, d, `⚡ Пост #${id} опубликован (вайтлист).\n🔗 ${channelLink(p.channel_ids[0])}`);
    return L.broadcast(p, true);
  }

  await db.setPost(p);
  await db.addSet('pending', id);
  await L.broadcast(p);
  await db.delDraft(uid);
  return finishAck(uid, d, `📨 Пост #${id} отправлен на модерацию. Ожидайте решения.`);
}

async function targetUser(m, args) {
  if (args[0] && /^\d+$/.test(args[0])) return Number(args[0]);
  const mt = m.reply_to_message?.text?.match(/Пост #(\d+)/);
  if (mt) { const p = await db.getPost(Number(mt[1])); if (p) return p.uid; }
  return null;
}

async function showPending(uid) {
  const all = (await db.listSet('pending')).map(Number).sort((a, b) => b - a);
  if (!all.length) return L.notify(uid, '🎉 Очередь пуста.');
  let shown = 0;
  for (const id of all.slice(0, 5)) {
    const p = await db.getPost(id);
    if (!p || p.status !== 'pending') { await db.delSet('pending', id); continue; }
    try {
      await L.sendContent(uid, p.items);
      const admin = await db.isAdmin(uid);
      const m = await tg('sendMessage', { chat_id: uid, text: L.ctrlText(p), parse_mode: 'HTML', reply_markup: await L.ctrlKb(p, admin), link_preview_options: { is_disabled: true } });
      p.controls.push({ chat: uid, mid: m.message_id, admin });
      await db.setPost(p);
      shown++;
    } catch (e) { console.error('pending', id, e.message); }
  }
  await L.notify(uid, `⏳ Показано: ${shown}. Всего в очереди: ${all.length}.`);
}

async function stats(uid) {
  const all = await db.hgetall('stats');
  const day = await db.hgetall(`stats:${new Date().toISOString().slice(0, 10)}`);
  const n = await db.cmd('SCARD', 'pending');
  const staff = [...new Set([...ROOT_ADMINS, ...ROOT_MODS, ...(await db.listSet('admins')).map(Number), ...(await db.listSet('mods')).map(Number)])];
  let lines = '';
  for (const id of staff.slice(0, 15)) {
    const s = await db.hgetall(`mod:${id}`);
    if (s.ok || s.no) lines += `\n• <code>${id}</code>: ✅${s.ok || 0} ❌${s.no || 0}`;
  }
  return L.notify(uid, `📊 <b>Статистика</b>\n📥 Получено: ${all.total || 0}\n✅ Одобрено: ${all.approved || 0} (⚡ авто: ${all.auto || 0})\n❌ Отклонено: ${all.rejected || 0}\n📢 Опубликовано: ${all.published || 0}\n📤 Опубликовано после отклонения: ${all.override || 0}\n🗑 Удалено: ${all.deleted || 0}\n⏳ В очереди: ${n}\n\n📅 Сегодня: 📥 ${day.total || 0} ✅ ${day.approved || 0} ❌ ${day.rejected || 0}\n\n🛡 Решения модераторов:${lines || ' пока нет'}`);
}

async function lists(uid) {
  const fmt = async (ids) => {
    if (!ids.length) return '—';
    const out = [];
    for (const id of ids.slice(0, 30)) {
      const u = await db.hgetall(`u:${id}`);
      out.push(`<code>${id}</code>${u.name ? ' ' + esc(u.name) : ''}`);
    }
    return out.join(', ');
  };
  const [ad, mo, ba, wh] = await Promise.all([db.listSet('admins'), db.listSet('mods'), db.listSet('blacklist'), db.listSet('whitelist')]);
  const admins = [...new Set([...ROOT_ADMINS, ...ad.map(Number)])];
  const mods = [...new Set([...ROOT_MODS, ...mo.map(Number)])];
  return L.notify(uid, `📋 <b>Списки</b>\n👑 Админы: ${await fmt(admins)}\n🛡 Модеры: ${await fmt(mods)}\n🚫 Бан: ${await fmt(ba.map(Number))}\n💎 Вайтлист: ${await fmt(wh.map(Number))}`);
}

async function roleCmd(cmd, m, args, uid) {
  const t = await targetUser(m, args);
  if (!t) return L.notify(uid, `Укажите id: /${cmd} 123456789 (или ответьте командой на сообщение поста).`);
  const say = (x) => L.notify(uid, x);
  switch (cmd) {
    case 'ban': await db.addSet('blacklist', t); await db.delSet('whitelist', t); L.notify(t, '🚫 Вы заблокированы администрацией.'); return say(`🚫 ${t} в чёрном списке.`);
    case 'unban': await db.delSet('blacklist', t); L.notify(t, '🔓 Вы разблокированы. Отправка публикаций снова доступна.'); return say(`🔓 ${t} разбанен.`);
    case 'white': await db.addSet('whitelist', t); await db.delSet('blacklist', t); L.notify(t, '⚡ Вам выдан вайтлист — ваши посты публикуются автоматически.'); return say(`💎 ${t} в вайтлисте.`);
    case 'unwhite': await db.delSet('whitelist', t); return say(`💔 ${t} убран из вайтлиста.`);
    case 'addmod': await db.addSet('mods', t); await L.syncCommands(t); L.notify(t, '🛡 Вам назначена роль модератора. Панель: /mod'); return say(`🛡 ${t} — модератор.`);
    case 'delmod':
      if (ROOT_MODS.includes(t)) return say('⛔ Этот модератор задан в MOD_IDS — снять командой нельзя.');
      await db.delSet('mods', t); await L.syncCommands(t); return say(`➖ ${t} больше не модератор.`);
    case 'addadmin': await db.addSet('admins', t); await L.syncCommands(t); L.notify(t, '👑 Вам назначена роль администратора. Панель: /admin'); return say(`👑 ${t} — администратор.`);
    case 'deladmin':
      if (ROOT_ADMINS.includes(t)) return say('⛔ Этот админ задан в ADMIN_IDS — снять нельзя.');
      await db.delSet('admins', t); await L.syncCommands(t); return say(`➖ ${t} больше не админ.`);
  }
}

async function onCommand(m) {
  const uid = m.from.id;
  const [raw, ...args] = m.text.trim().split(/\s+/);
  const cmd = raw.slice(1).split('@')[0].toLowerCase();
  const admin = await db.isAdmin(uid), mod = await db.isMod(uid);
  const say = (t) => L.notify(uid, t);

  switch (cmd) {
    case 'start': {
      await L.syncCommands(uid);
      if (!(await L.isSubscribed(uid))) return L.askSub(uid);
      let t = WELCOME;
      if (admin) t += '\n\n👑 Ваша роль: администратор. Панель управления: /admin';
      else if (mod) t += '\n\n🛡 Ваша роль: модератор. Панель управления: /mod';
      return say(t);
    }
    case 'help': return say(admin ? HELP_ADMIN : mod ? HELP_MOD : HELP_USER);
    case 'send': return submit(uid, m.from);
    case 'cancel': await db.delDraft(uid); return say('🗑 Черновик очищен.');
    case 'mystats': {
      const s = await db.hgetall(`u:${uid}`);
      const st = (await db.isBanned(uid)) ? '🚫 заблокирован' : (await db.isWhite(uid)) ? '💎 вайтлист' : 'обычный';
      return say(`📊 <b>Ваша статистика</b>\nОтправлено: ${s.sent || 0}\nПринято: ${s.ok || 0}\nОтклонено: ${s.no || 0}\nСтатус: ${st}`);
    }
    case 'mod': {
      if (!mod) return say('⛔ Команда доступна только модераторам.');
      const my = await db.hgetall(`mod:${uid}`);
      const st = await db.hgetall('stats');
      const n = await db.cmd('SCARD', 'pending');
      return say(`🛡 <b>Панель модератора</b>\n⏳ В очереди: ${n}\nВаши решения: ✅ ${my.ok || 0} • ❌ ${my.no || 0}\nВсего: 📥 ${st.total || 0} • ✅ ${st.approved || 0} • ❌ ${st.rejected || 0}\n\n/pending — показать очередь`);
    }
    case 'pending': {
      if (!mod) return say('⛔ Команда доступна только модераторам.');
      return showPending(uid);
    }
    case 'admin': {
      if (!admin) return say('⛔ Команда доступна только администраторам.');
      const [a, mo, b, w, n] = await Promise.all([db.cmd('SCARD', 'admins'), db.cmd('SCARD', 'mods'), db.cmd('SCARD', 'blacklist'), db.cmd('SCARD', 'whitelist'), db.cmd('SCARD', 'pending')]);
      return say(`👑 <b>Панель администратора</b>\n⏳ Очередь: ${n}\n👑 Админов: ${a + ROOT_ADMINS.length} • 🛡 Модеров: ${mo + ROOT_MODS.length}\n🚫 Бан: ${b} • 💎 Вайтлист: ${w}\n\n/stats — статистика • /lists — списки\n/pending — очередь • /info N — пост\n/ban /unban /white /unwhite id\n/addmod /delmod /addadmin /deladmin id\n\n💡 /ban можно применить ответом на сообщение поста.`);
    }
    case 'stats': if (!admin) return say('⛔ Команда доступна только администраторам.'); return stats(uid);
    case 'lists': if (!admin) return say('⛔ Команда доступна только администраторам.'); return lists(uid);
    case 'info': {
      if (!admin) return say('⛔ Команда доступна только администраторам.');
      const p = await db.getPost(Number(args[0]));
      if (!p) return say('Пост не найден. Пример: /info 12');
      const st = { pending: '⏳ ожидает', published: '📢 опубликован', rejected: '❌ отклонён', deleted: '🗑 удалён' }[p.status];
      return say(`🔎 <b>Пост #${p.id}</b>\nСтатус: ${st}\nАвтор: ${esc(p.name)} ${p.username ? '@' + p.username : ''} (<code>${p.uid}</code>)\nСоздан: ${new Date(p.created).toLocaleString('ru-RU')}\n${p.decided_by ? `Решение: ${esc(p.decided_by.name)} (<code>${p.decided_by.id}</code>)\n` : ''}${p.channel_ids?.length ? `🔗 ${channelLink(p.channel_ids[0])}\n` : ''}Сообщений в посте: ${p.items.length}`);
    }
    case 'ban': case 'unban': case 'white': case 'unwhite':
    case 'addmod': case 'delmod': case 'addadmin': case 'deladmin':
      if (!admin) return say('⛔ Команда доступна только администраторам.');
      return roleCmd(cmd, m, args, uid);
    default: return say('Неизвестная команда. Справка: /help');
  }
}

async function onCallback(q) {
  const uid = q.from.id;
  const data = q.data || '';
  const answer = (text, alert = false) => soft(tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert }));

  if (data === 'u:send') { await answer('Отправка…'); return submit(uid, q.from); }
  if (data === 'u:clear') {
    await db.delDraft(uid);
    await answer('Черновик очищен');
    if (q.message) await soft(tg('editMessageText', { chat_id: uid, message_id: q.message.message_id, text: '🗑 Черновик очищен.' }));
    return;
  }
  if (data === 's:check') {
    if (await L.isSubscribed(uid)) {
      await answer('✅ Подписка подтверждена.', true);
      if (q.message) await soft(tg('editMessageText', { chat_id: uid, message_id: q.message.message_id, text: '✅ Подписка подтверждена. Вы можете отправить пост.' }));
    } else await answer('Подписка не найдена. Подпишитесь на канал и повторите проверку.', true);
    return;
  }

  const mt = data.match(/^d:(ok|no|ban|wl|info|pub|del):(\d+)$/);
  if (!mt) return answer('Неизвестная команда');
  const [, act, idStr] = mt;
  const id = Number(idStr);
  const admin = await db.isAdmin(uid), mod = await db.isMod(uid);
  if (!mod) return answer('⛔ Только для модераторов', true);
  if (['ban', 'wl', 'info', 'pub', 'del'].includes(act) && !admin) return answer('⛔ Только для администраторов', true);
  const p = await db.getPost(id);
  if (!p) return answer('Пост не найден', true);
  const actor = { id: uid, name: [q.from.first_name, q.from.last_name].filter(Boolean).join(' ') };

  if (act === 'info') {
    const prof = await db.hgetall(`u:${p.uid}`);
    const st = (await db.isBanned(p.uid)) ? '🚫 бан' : (await db.isWhite(p.uid)) ? '💎 вайтлист' : 'обычный';
    const un = p.username || prof.username || '';
    return answer(`👤 ${p.name}\n${un ? '@' + un + ' • ' : ''}id ${p.uid}\nСтатус: ${st}\nПостов: ${prof.sent || 0} (принято ${prof.ok || 0})`.slice(0, 200), true);
  }

  if (act === 'ban' || act === 'wl') {
    const set = act === 'ban' ? 'blacklist' : 'whitelist';
    const on = act === 'ban' ? await db.isBanned(p.uid) : await db.isWhite(p.uid);
    if (on) {
      await db.delSet(set, p.uid);
      await answer(act === 'ban' ? '🔓 Пользователь разблокирован' : '💔 Убран из вайтлиста', true);
      if (act === 'ban') L.notify(p.uid, '🔓 Вы разблокированы. Отправка публикаций снова доступна.');
    } else {
      await db.addSet(set, p.uid);
      await db.delSet(act === 'ban' ? 'whitelist' : 'blacklist', p.uid);
      await answer(act === 'ban' ? '🚫 Пользователь заблокирован' : '💎 Добавлен в вайтлист', true);
      L.notify(p.uid, act === 'ban' ? '🚫 Вы заблокированы администрацией.' : '⚡ Вам выдан вайтлист — ваши посты публикуются автоматически.');
    }
    return L.refresh(p);
  }

  if (!(await db.lock(id))) return answer('⏳ Пост уже обрабатывается…');
  try {
    const p2 = await db.getPost(id);
    if (!p2) return answer('Пост не найден', true);

    if (act === 'ok' || act === 'no') {
      if (p2.status !== 'pending') { await L.refresh(p2); return answer('Уже решён другим модератором.', true); }
      p2.decided_by = actor; p2.decided_at = Date.now();
      if (act === 'ok') {
        try { await L.publish(p2); } catch (e) { return answer('Ошибка публикации: ' + e.message.slice(0, 150), true); }
        await db.stat('approved'); await db.bump(`mod:${uid}`, 'ok');
        L.notify(p2.uid, `🎉 Ваш пост #${id} опубликован!\n${channelLink(p2.channel_ids[0])}`);
        await answer('✅ Опубликовано');
      } else {
        p2.status = 'rejected';
        await db.delSet('pending', id); await db.setPost(p2);
        await db.stat('rejected'); await db.bump(`mod:${uid}`, 'no'); await db.bump(`u:${p2.uid}`, 'no');
        L.notify(p2.uid, `😔 Ваш пост #${id} отклонён модератором.`);
        await answer('❌ Отклонено');
      }
      return L.refresh(p2);
    }

    if (act === 'pub') {
      if (p2.status !== 'rejected') return answer('Опубликовать можно только отклонённый пост.', true);
      p2.decided_by = actor; p2.decided_at = Date.now();
      try { await L.publish(p2); } catch (e) { return answer('Ошибка: ' + e.message.slice(0, 150), true); }
      await db.stat('override');
      L.notify(p2.uid, `📢 Ваш пост #${id} опубликован администратором.`);
      await L.refresh(p2);
      return answer('📤 Опубликовано');
    }

    if (act === 'del') {
      if (p2.status !== 'published') return answer('Этого поста нет в канале.', true);
      if (p2.channel_ids?.length) await soft(tg('deleteMessages', { chat_id: CHANNEL_ID, message_ids: p2.channel_ids }));
      p2.status = 'deleted'; p2.deleted_by = actor;
      await db.setPost(p2);
      await db.stat('deleted');
      await L.refresh(p2);
      return answer('🗑 Удалено из канала');
    }
  } finally { await db.unlock(id); }
                                                                        }
