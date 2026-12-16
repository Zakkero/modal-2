import { onUpdate } from '../lib/handlers.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(200).send('Podslushka bot is running');
  const secret = req.headers['x-telegram-bot-api-secret-token'];
  if (process.env.WEBHOOK_SECRET && secret !== process.env.WEBHOOK_SECRET) return res.status(403).json({ ok: false });

  let u = req.body;
  if (!u || typeof u === 'string') {
    const raw = await new Promise((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b)); });
    try { u = JSON.parse(raw); } catch { u = null; }
  }
  try { if (u) await onUpdate(u); } catch (e) { console.error('update error:', e); }
  return res.status(200).json({ ok: true }); // всегда 200, чтобы Telegram не ретраил и не дублировал посты
}
