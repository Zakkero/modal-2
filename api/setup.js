import { tg, CHANNEL_ID, ROOT_ADMINS, ROOT_MODS } from '../lib/tg.js';
import * as db from '../lib/store.js';
import { USER_CMDS, syncCommands, ensureInvite } from '../lib/logic.js';

export default async function handler(req, res) {
  const key = req.query?.key;
  if (!process.env.SETUP_KEY || key !== process.env.SETUP_KEY) return res.status(403).json({ error: 'Неверный key' });

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || req.headers['x-forwarded-host'] || req.headers.host;
  const url = `https://${host}/api/webhook`;
  const out = {};
  out.webhook = await tg('setWebhook', { url, secret_token: process.env.WEBHOOK_SECRET || undefined, allowed_updates: ['message', 'callback_query'] });
  await tg('setMyCommands', { commands: USER_CMDS });

  const staff = new Set([...ROOT_ADMINS, ...ROOT_MODS, ...(await db.listSet('admins')).map(Number), ...(await db.listSet('mods')).map(Number)]);
  for (const uid of staff) await syncCommands(uid);

  try {
    const me = await tg('getMe');
    const cm = await tg('getChatMember', { chat_id: CHANNEL_ID, user_id: me.id });
    out.bot = me.username;
    out.channel_status = cm.status;
    out.rights = { post: cm.can_post_messages, delete: cm.can_delete_messages, invite: cm.can_invite_users };
  } catch (e) { out.channel_error = e.message + ' — добавьте бота администратором в канал'; }

  out.invite = await ensureInvite();
  out.info = await tg('getWebhookInfo');
  return res.status(200).json(out);
}
