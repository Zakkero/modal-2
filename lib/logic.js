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

export function itemFrom(m) {
  const base = { mid: m.message_id, from: m.chat.id };
  if (m.text) return { ...base, kind: 'text', text: m.text, entities: m.entities || [] };
  if (m.photo) return { ...base, kind: 'photo', file_id: m.photo.at(-1).file_id, caption: m.caption || '', cap_entities: m.caption_entities || [] };
  for (const k of MEDIA) if (m[k]?.file_id) return { ...base, kind: k, file_id: m[k].file_id, caption: m.caption || '', cap_entities: m.caption_entities || [] };
  return null;
}

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const fit = (text, ents = []) => ents.filter((e) => e.offset + e.length <= text.length);

async function copyOne(chatId, it, footer) {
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
  const useFooter = footer && CAPTIONABLE.includes(it.kind);
  if (useFooter) {
    const cap = cut((it.caption || '') + footer, 1024);
    payload.caption = cap;
    payload.caption_entities = fit(cap, it.cap_entities);
  }
  const m = await tg('copyMessage', payload);
  return [m.message_id, Boolean(useFooter)];
}

export async function sendContent(chatId, items, footer = '') {
  const ids = [];
  let left = footer;
  for (let i = 0; i < items.length;) {
    const it = items[i];
    if (it.kind === 'photo' || it.kind === 'video') {
      let j = i; const run = [];
      while (j < items.length && ['photo', 'video'].includes(items[j].kind) && run.length < 10) run.push(items[j++]);
      if (run.length === 1) {
        const [id, used] = await copyOne(chatId, it, left); ids.push(id); if (used) left = '';
      } else {
        const cap = cut([run.map((x) => x.caption).filter(Boolean).join('\n'), left].filter(Boolean).join('\n'), 1024);
        left = '';
        const media = run.map((x, k) => ({ type: x.kind, media: x.file_id, ...(k === 0 && cap ? { caption: cap } : {}) }));
        const ms = await tg('sendMediaGroup', { chat_id: chatId, media });
        ids.push(...ms.map((x) => x.message_id));
      }
      i = j;
    } else {
      const [id, used] = await copyOne(chatId, it, left); ids.push(id); if (used) left = ''; i++;
    }
  }
  return ids;
}

// ---------- управляющие сообщения модерации ----------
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
      { text: '👤 Автор', callback_data: `d:info:${p.id}` },
    ]);
  }
  return { inline_keyboard: rows };
}

const fmt = (ts) => new Date(ts).toLocaleString('ru-RU', { timeZone: process.env.TZ_SHOW || 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function ctrlText(p) {
  let s = `📥 <b>Пост #${p.id}</b> • 🕒 ${fmt(p.created)}\n`;
  const by = p.decided_by ? `${esc(p.decided_by.name)} (<code>${p.decided_by.id}</code>)` : '';
  if (p.status === 'pending') s += '⏳ Ожидает решения';
  if (p.status === 'rejected') s += `❌ Отклонён — ${by}`;
  if (p.status === 'published')
    s += `${p.auto ? '⚡ Автопубликация (вайтлист)' : '✅ Принят'}${p.decided_by ? ` — ${by}` : ''}\n📢 <a href="${channelLink(p.channel_ids[0])}">Открыть в канале</a>`;
  if (p.status === 'deleted')
    s += `🗑 Удалён из канала${p.deleted_by ? ` — ${esc(p.deleted_by.name)}` : ''}${p.decided_by ? `\nРешение: ${by}` : ''}`;
  return s;
}

export async function refresh(p) {
  for (const c of p.controls) {
    await soft(tg('editMessageText', {
      chat_id: c.chat, message_id: c.mid, text: ctrlText(p), parse_mode: 'HTML',
      reply_markup: await ctrlKb(p, c.admin), link_preview_options: { is_disabled: true },
    }));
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
      await sendContent(chat, p.items);
      const admin = await db.isAdmin(chat);
      const m = await tg('sendMessage', {
        chat_id: chat, text: ctrlText(p), parse_mode: 'HTML',
        reply_markup: await ctrlKb(p, admin), link_preview_options: { is_disabled: true },
      });
      p.controls.push({ chat, mid: m.message_id, admin });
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
