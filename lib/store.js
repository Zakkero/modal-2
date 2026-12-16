import { ROOT_ADMINS } from './tg.js';

const URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOK = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export async function cmd(...args) {
  const r = await fetch(URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOK}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const j = await r.json();
  if (j.error) throw new Error(`Redis: ${j.error}`);
  return j.result;
}

export const jget = async (k) => { const v = await cmd('GET', k); return v ? JSON.parse(v) : null; };
export const jset = (k, v, ttl) => ttl ? cmd('SET', k, JSON.stringify(v), 'EX', ttl) : cmd('SET', k, JSON.stringify(v));

export const getPost = (id) => jget(`post:${id}`);
export const setPost = (p) => jset(`post:${p.id}`, p);
export const nextId = () => cmd('INCR', 'seq:post');

export const getDraft = (uid) => jget(`draft:${uid}`);
export const setDraft = (uid, d) => jset(`draft:${uid}`, d, 86400);
export const delDraft = (uid) => cmd('DEL', `draft:${uid}`);

const inSet = async (s, uid) => (await cmd('SISMEMBER', s, uid)) === 1;
export const isBanned = (uid) => inSet('blacklist', uid);
export const isWhite = (uid) => inSet('whitelist', uid);
export const isAdmin = async (uid) => ROOT_ADMINS.includes(Number(uid)) || inSet('admins', uid);
export const isMod = async (uid) => (await isAdmin(uid)) || inSet('mods', uid);

export const addSet = (s, uid) => cmd('SADD', s, uid);
export const delSet = (s, uid) => cmd('SREM', s, uid);
export const listSet = async (s) => (await cmd('SMEMBERS', s)) || [];

export async function hgetall(k) {
  const r = await cmd('HGETALL', k);
  if (!r) return {};
  if (Array.isArray(r)) { const o = {}; for (let i = 0; i < r.length; i += 2) o[r[i]] = r[i + 1]; return o; }
  return r;
}
export const bump = (k, f, n = 1) => cmd('HINCRBY', k, f, n);

export async function stat(f, n = 1) {
  const day = new Date().toISOString().slice(0, 10);
  await Promise.all([bump('stats', f, n), bump(`stats:${day}`, f, n), cmd('EXPIRE', `stats:${day}`, 3888000)]);
}

// защита от гонки: два модера жмут кнопки одновременно
export const lock = async (id) => (await cmd('SET', `lock:${id}`, '1', 'NX', 'EX', 20)) === 'OK';
export const unlock = (id) => cmd('DEL', `lock:${id}`);
