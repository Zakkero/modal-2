import { tg, soft, esc, CHANNEL_ID, ROOT_ADMINS, ROOT_MODS, FOOTER, channelLink } from './tg.js';
import * as db from './store.js';

export const USER_CMDS = [
  { command: 'start', description: 'Главное меню' },
  { command: 'send', description: 'Отправить черновик на модерацию' },
  { command: 'cancel', description: 'Очистить черновик' },
  { command: 'mystats', description: 'Моя статистика' },
  { command: 'help', description: 'Справка и список команд' },
];
export const MOD_CMDS = [
  { command: 'mod', description: 'Панель модератора: очередь и счётчики' },
  { command: 'pending', description: 'Посты, ожидающие решения' },
  { command: 'help', description: 'Справка и список команд' },
];
export const ADMIN_CMDS = [
  { command: 'admin', description: 'Панель администратора' },
  { command: 'stats', description: 'Статистика канала и модерации' },
  { command: 'pending', description: 'Посты, ожидающие решения' },
  { command: 'lists', description: 'Списки: админы, модераторы, бан, вайтлист' },
  { command: 'ban', description: 'Заблокировать пользователя: /ban id' },
  { command: 'unban', description: 'Разблокировать пользователя: /unban id' },
  { command: 'white', description: 'В вайтлист (автопубликация): /white id' },
  { command: 'unwhite', description: 'Убрать из вайтлиста: /unwhite id' },
  { command: 'addmod', description: 'Назначить модератора: /addmod id' },
  { command: 'delmod', description: 'Снять модератора: /delmod id' },
  { command: 'addadmin', description: 'Назначить администратора: /addadmin id' },
  { command: 'deladmin', description: 'Снять администратора: /deladmin id' },
  { command: 'info', description: 'Информация о посте: /info N' },
  { command: 'help', description: 'Справка и список команд' },
];

export async function syncCommands(uid) {
  const cmds = (await db.isAdmin(uid)) ? ADMIN_CMDS : (await db.isMod(uid)) ? MOD_CMDS : USER_CMDS;
  await soft(tg('setMyCommands', { commands: cmds, scope: { type: 'chat', chat_id: uid } }));
}

export async function isSubscribed(uid) {
  try {
    const m = await tg('getChatMember', { chat_id: CHANNEL_ID, user_id: uid });
    return ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
  } catch (e) { console.error('subcheck:', e.message); return false; }
}

export async function ensureInvite() {
  if (process.env.CHANNEL_LINK) return process.env.CHANNEL_LINK;
  const saved = await db.cmd('GET', 'conf:invite');
  if (saved) return saved;
  try {
    const l = await tg('createChatInviteLink', { chat_id: CHANNEL_ID, name: 'Подслушка — вход' });
    await db.cmd('SET', 'conf:invite', l.invite_link);
    return l.invite_link;
  } catch { return null; }
}

export async function askSub(uid) {
  const link = await ensureInvite();
  const kb = [];
  if (link) kb.push([{ text: '📎 Подписаться на канал', url: link }]);
  kb.push([{ text: '🔄 Проверить подписку', callback_data: 's:check' }]);
  await tg('sendMessage', {
    chat_id: uid,
    text: '🔒 Отправка публикаций доступна только подписчикам канала.\n\nПодпишитесь на канал и нажмите «🔄 Проверить подписку».' +
      (link ? '' : '\n⚠️ Администратору: задайте CHANNEL_LINK или выдайте боту право приглашать пользователей.'),
    reply_markup: { inline_keyboard: kb },
  });
}

// ---------- контент ----------
const MEDIA = ['video', 'animation', 'audio', 'voice', 'video_note', 'sticker', 'document'];
const CAPTIONABLE = ['photo', 'video', 'animation', 'document', 'audio', 'voice'];
const KIND_LABEL = { photo: '🖼 Фото', video: '🎬 Видео', animation: '🎞 GIF', document: '📎 Документ', audio: '🎵 Аудио', voice: '🎤 Голосовое', video_note: '⭕ Видеосообщение', sticker: '🎭 Стикер' };

export function itemFrom(m) {
  const base = { mid: m.message_id, from: m.chat.id };
  if (m.text) return { ...base, kind: 'text', text: m.text, entities: m.entities || [] };
  if (m.photo) return { ...base, kind: 'photo', file_id: m.photo.at(-1).file_id, caption: m.caption || '', cap_entities: m.caption_entities || [] };
  for (const k of MEDIA) if (m[k]?.file_id) return { ...base, kind: k, file_id: m[k].file_id, caption: m.caption || '', cap_entities: m.caption_entities || [] };
  return null;
}

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const fit = (text, ents = []) => ents.filter((e) => e.offset + e.length <= text.length);

// конвертация Telegram-entities в HTML для встраивания текста поста в заявку
const TAGS = { bold: 'b', italic: 'i', underline: 'u', strikethrough: 's', spoiler: 'tg-spoiler', code: 'code', pre: 'pre', blockquote: 'blockquote', expandable_blockquote: 'blockquote' };
export function toHtml(text, entities = []) {
  const ents = entities
    .filter((e) => TAGS[e.type] || e.type === 'text_link')
    .sort((a, b) => a.offset - b.offset || b.length - a.length);
  const build = (from, to, list) => {
    let out = '', pos = from, i = 0;
    while (i < list.length) {
      const e = list[i];
      if (e.offset >= to) break;
      if (e.offset < pos) { i++; continue; }
      out += esc(text.slice(pos, e.offset));
      const end = Math.min(e.offset + e.length, to);
      const nested = [];
      let j = i + 1;
      while (j < list.length && list[j].offset + list[j].length <= end) nested.push(list[j++]);
      const inner = build(e.offset, end, nested);
      if (e.type === 'text_link') out += `<a href="${esc(e.url)}">${inner}</a>`;
      else out += `<${TAGS[e.type]}>${inner}</${TAGS[e.type]}>`;
      pos = end;
      i = j;
    }
    return out + esc(text.slice(pos, to));
  };
  return build(0, text.length, ents);
}

function itemHtml(it) {
  if (it.kind === 'text') return toHtml(it.text, it.entities);
  const label = KIND_LABEL[it.kind] || it.kind;
  const cap = it.caption ? toHtml(it.caption, it.cap_entities) : '';
  return cap ? `${label}: ${cap}` : label;
}

async function copyOne(chatId, it, footer, strip = false) {
  if (it.kind === 'text') {
    if (!footer) {
      const m = await tg('copyMessage', { chat_id: chatId, from_chat_id: it.from, message_id: it.mid });
      return [m.message_id, false];
    }
    const text = cut(it.text + footer, 4096);
    const m = await tg('sendMessage', { chat_id: chatId, text, entities: fit(text, it.entities), link_preview_options: { is_disabled: true } });
    return [m.message_id, true];
  }
  const payload = { chat_id: chatId, from_chat_id: it.from, message_id: it.mid };
  const canCap = CAPTIONABLE.includes(it.kind);
  if (strip && canCap) payload.caption = '';
  else if (footer && canCap) {
    const cap = cut((it.caption || '') + footer, 1024);
    payload.caption = cap;
    payload.caption_entities = fit(cap, it.cap_entities);
  }
  const m = await tg('copyMessage', payload);
  return [m.message_id, Boolean(!strip && footer && canCap)];
}

// отправка контента: фото/видео подряд — альбомом; strip=true убирает подписи (они уходят в заявку)
export async function sendContent(chatId, items, footer = '', strip = false) {
  const ids = [];
  let left = footer;
  for (let i = 0; i < items.length;) {
    const it = items[i];
    if (it.kind === 'photo' || it.kind === 'video') {
      let j = i; const run = [];
      while (j < items.length && ['photo', 'video'].includes(items[j].kind) && run.length < 10) run.push(items[j++]);
      if (run.length === 1) {
        const [id, used] = await copyOne(chatId, it, left, strip); ids.push(id); if (used) left = '';
      } else {
        const cap = strip ? '' : cut([run.map((x) => x.caption).filter(Boolean).join('\n'), left].filter(Boolean).join('\n'), 1024);
        if (!strip) left = '';
        const media = run.map((x, k) => ({ type: x.kind, media: x.file_id, ...(k === 0 && cap ? { caption: cap } : {}) }));
        const ms = await tg('sendMediaGroup', { chat_id: chatId, media });
        ids.push(...ms.map((x) => x.message_id));
      }
      i = j;
    } else {
      const [id, used] = await copyOne(chatId, it, left, strip); ids.push(id); if (used) left = ''; i++;
    }
  }
  return ids;
}

// ---------- заявка ----------
async function authorBlock(p) {
  const prof = await db.hgetall(`u:${p.uid}`);
  const st = (await db.isBanned(p.uid)) ? '🚫 заблокирован' : (await db.isWhite(p.uid)) ? '💎 вайтлист' : 'обычный';
  const un = p.username || prof.username || '';
  return `👤 <b>Автор:</b> ${esc(p.name)}${un ? ' (@' + esc(un) + ')' : ''}\n🆔 <code>${p.uid}</code> • ${st}\n📊 Отправлено: ${prof.sent || 0} • Принято: ${prof.ok || 0}\n`;
}

const fmt = (ts) => new Date(ts).toLocaleString('ru-RU', { timeZone: process.env.TZ_SHOW || 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function statusLine(p) {
  const by = p.decided_by ? `${esc(p.decided_by.name)} (<code>${p.decided_by.id}</code>)` : '';
  if (p.status === 'pending') return '⏳ Ожидает решения';
  if (p.status === 'rejected') return `❌ Отклонён — ${by}`;
  if (p.status === 'published')
    return `${p.auto ? '⚡ Автопубликация (вайтлист)' : '✅ Принят'}${p.decided_by ? ` — ${by}` : ''}\n📢 <a href="${channelLink(p.channel_ids[0])}">Открыть в канале</a>`;
  if (p.status === 'deleted')
    return `🗑 Удалён из канала${p.deleted_by ? ` — ${esc(p.deleted_by.name)}` : ''}${p.decided_by ? `\nРешение: ${by}` : ''}`;
  return '';
}

export async function appText(p, admin, withContent = true) {
  let s = `📥 <b>Пост #${p.id}</b> • 🕒 ${fmt(p.created)}\n`;
  if (admin) s += await authorBlock(p);
  if (withContent) s += `─────────────\n${p.items.map(itemHtml).join('\n\n')}\n─────────────\n`;
  else s += '⬆️ Содержимое поста — в сообщениях выше\n';
  return s + statusLine(p);
}

async function mediaCaption(p, admin) {
  let s = `📥 Пост #${p.id} • 🕒 ${fmt(p.created)}\n`;
  if (admin) s += await authorBlock(p);
  const it = p.items[0];
  if (it.caption) s += `─────────────\n${toHtml(it.caption, it.cap_entities)}\n─────────────\n`;
  return s + statusLine(p);
}

export async function ctrlKb(p, admin) {
  const rows = [];
  if (p.status === 'pending')
    rows.push([{ text: '✅ Одобрить', callback_data: `d:ok:${p.id}` }, { text: '❌ Отклонить', callback_data: `d:no:${p.id}` }]);
  if (admin) {
    const banned = await db.isBanned(p.uid), white = await db.isWhite(p.uid);
    if (p.status === 'rejected') rows.push([{ text: '📤 Опубликовать отклонённый', callback_data: `d:pub:${p.id}` }]);
    if (p.status === 'published') rows.push([{ text: '🗑 Удалить из канала', callback_data: `d:del:${p.id}` }]);
    rows.push([
      { text: banned ? '🔓 Разбанить' : '🚫 Забанить', callback_data: `d:ban:${p.id}` },
      { text: white ? '💔 Из вайтлиста' : '💎 В вайтлист', callback_data: `d:wl:${p.id}` },
    ]);
  }
  return { inline_keyboard: rows };
}

// отправка заявки: по возможности всё в одном сообщении
export async function sendApp(chatId, p, admin) {
  const kb = await ctrlKb(p, admin);
  const items = p.items;
  const sendTextApp = async (wc) => {
    const m = await tg('sendMessage', {
      chat_id: chatId, text: await appText(p, admin, wc), parse_mode: 'HTML',
      reply_markup: kb, link_preview_options: { is_disabled: true },
    });
    return { chat: chatId, mid: m.message_id, admin, kind: 'text', wc };
  };

  // 1) только текст → одна заявка со всем содержимым
  if (items.every((i) => i.kind === 'text')) {
    if ((await appText(p, admin, true)).length <= 3800) return sendTextApp(true);
    for (const it of items) await copyOne(chatId, it, '');
    return sendTextApp(false);
  }

  // 2) одно медиа с подписью → заявка = само медиа, кнопки на нём
  if (items.length === 1 && CAPTIONABLE.includes(items[0].kind)) {
    const cap = await mediaCaption(p, admin);
    if (cap.length <= 800) {
      const m = await tg('copyMessage', {
        chat_id: chatId, from_chat_id: items[0].from, message_id: items[0].mid,
        caption: cap, parse_mode: 'HTML', reply_markup: kb,
      });
      return { chat: chatId, mid: m.message_id, admin, kind: 'media' };
    }
    const fits = (await appText(p, admin, true)).length <= 3800;
    await tg('copyMessage', { chat_id: chatId, from_chat_id: items[0].from, message_id: items[0].mid, ...(fits ? { caption: '' } : {}) });
    return sendTextApp(fits);
  }

  // 3) альбом / несколько сообщений / стикер / кружок → медиа отдельно, тексты и подписи внутри заявки
  const fits = (await appText(p, admin, true)).length <= 3800;
  const mediaItems = items.filter((i) => i.kind !== 'text');
  if (mediaItems.length) await sendContent(chatId, mediaItems, '', fits);
  if (!fits) for (const it of items.filter((i) => i.kind === 'text')) await copyOne(chatId, it, '');
  return sendTextApp(fits);
}

export async function refresh(p) {
  for (const c of p.controls) {
    const kb = await ctrlKb(p, c.admin);
    if (c.kind === 'media') {
      await soft(tg('editMessageCaption', { chat_id: c.chat, message_id: c.mid, caption: await mediaCaption(p, c.admin), parse_mode: 'HTML', reply_markup: kb }));
    } else {
      await soft(tg('editMessageText', { chat_id: c.chat, message_id: c.mid, text: await appText(p, c.admin, c.wc !== false), parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } }));
    }
  }
}

export async function broadcast(p, onlyAdmins = false) {
  const staff = new Set([
    ...ROOT_ADMINS,
    ...(await db.listSet('admins')).map(Number),
    ...(onlyAdmins ? [] : [...ROOT_MODS, ...(await db.listSet('mods')).map(Number)]),
  ]);
  for (const chat of staff) {
    try {
      const admin = await db.isAdmin(chat);
      p.controls.push(await sendApp(chat, p, admin));
    } catch (e) { console.error('broadcast', chat, e.message); }
  }
  await db.setPost(p);
}

export async function publish(p) {
  const footer = FOOTER ? FOOTER.replaceAll('{n}', String(p.id)) : '';
  p.channel_ids = await sendContent(CHANNEL_ID, p.items, footer);
  p.status = 'published';
  p.published_at = Date.now();
  await db.cmd('SREM', 'pending', p.id);
  await db.stat('published');
  if (p.auto) await db.stat('auto');
  await db.bump(`u:${p.uid}`, 'ok');
  await db.setPost(p);
}

export const notify = (uid, text) =>
  soft(tg('sendMessage', { chat_id: uid, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }));
