export const CHANNEL_ID = Number(process.env.CHANNEL_ID || '-1005784507590');
export const ROOT_ADMINS = (process.env.ADMIN_IDS || '').split(/[,\s]+/).map(Number).filter(Boolean);
export const FOOTER = process.env.FOOTER || ''; // подпись под постом, {n} = номер поста

const API = `https://api.telegram.org/bot${process.env.BOT_TOKEN}`;

export async function tg(method, payload = {}) {
  const r = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  if (!j.ok) {
    const e = new Error(`TG ${method}: ${j.description}`);
    e.code = j.error_code;
    throw e;
  }
  return j.result;
}

// не критичные операции (уведомления, правки старых сообщений) не роняют обработку
export const soft = (p) => p.catch((e) => { console.error('soft:', e.message); return null; });

export const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ссылка на пост приватного канала (откроется только у подписчиков)
export const channelLink = (mid) => `https://t.me/c/${String(CHANNEL_ID).replace('-100', '')}/${mid}`;
