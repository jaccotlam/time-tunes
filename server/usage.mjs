// The usage log: how often the app is used, readable by the maker only. Pure (no Node, no
// Cloudflare): the storage is a small interface, get(key) / put(key, value) / delete(key),
// sync or async. Never stored: names, room codes, addresses (IP), user agents, songs, places.
//
//   'days'    -> ['2026-12-01', ...]   the days (Dutch time) that have rows, oldest first
//   'd:<day>' -> [row, ...]            the rows of one day, in the order they came in
//   't:<yr>'  -> { '<day>': totals }   what is left of a day after RETENTION_DAYS (counts only)
import { sha256Hex } from './sha256.mjs';
import { rateLimiter } from './policy.mjs';
import { failCounter } from './accounts.mjs';

export const RETENTION_DAYS = 180;
/** Most rows per day: nobody can fill the storage. 'open' comes from outside, the rest from the server. */
export const DAY_CAPS = { open: 2000, event: 3000 };
export const POST_LIMIT = { limit: 60, windowMs: 10 * 60 * 1000 };
export const FAIL_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };
export const MAX_BODY = 256;
export const PAGE = 50;
export const MAX_PAGE = 1000;

export const GAMES = ['disco', 'bingo', 'timeline', 'quiz'];
export const DEVICE_KINDS = ['iphone', 'ipad', 'android', 'computer', 'anders'];
export const HOSTS = ['github', 'workers'];
const DEVICE_RE = /^[0-9a-f]{10}$/; // random hex: can not carry a name by accident
const VERSION_RE = /^v\d{1,2}(-\d{1,3})?$/;
const OPEN_KEYS = ['type', 'device', 'kind', 'installed', 'version', 'host'];

// ---------- days in Dutch time ----------
const DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayKey = (t) => DAY_FMT.format(new Date(t));
export const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// ---------- cleaning: a row holds these fields and nothing else ----------
const int = (v, max) => (Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0);

/** The body of POST /usage -> a clean 'open' event, or null (any unknown or odd field refuses it). */
export function cleanOpen(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const keys = Object.keys(b);
  if (keys.length !== OPEN_KEYS.length || !keys.every((k) => OPEN_KEYS.includes(k))) return null;
  if (b.type !== 'open' || typeof b.installed !== 'boolean') return null;
  if (typeof b.device !== 'string' || !DEVICE_RE.test(b.device)) return null;
  if (typeof b.version !== 'string' || !VERSION_RE.test(b.version)) return null;
  if (!DEVICE_KINDS.includes(b.kind) || !HOSTS.includes(b.host)) return null;
  return { type: 'open', device: b.device, kind: b.kind, installed: b.installed, version: b.version, host: b.host };
}

/** Any event -> the fields that are kept (without the time), or null. */
export function cleanEvent(e) {
  switch (e?.type) {
    case 'open': return cleanOpen(Object.fromEntries(OPEN_KEYS.map((k) => [k, e[k]])));
    case 'kamer':
    case 'account': return { type: e.type };
    case 'start':
      return GAMES.includes(e.game) ? { type: 'start', game: e.game, players: int(e.players, 99) } : null;
    case 'einde':
      return GAMES.includes(e.game)
        ? { type: 'einde', game: e.game, players: int(e.players, 99), rounds: int(e.rounds, 9999), ...(Number.isFinite(e.minutes) ? { minutes: int(Math.round(e.minutes), 100000) } : {}) }
        : null;
    default: return null;
  }
}

// ---------- totals ----------
function tally() { return { opens: 0, devices: new Set(), rooms: 0, games: 0, players: 0, ended: 0, accounts: 0 }; }
function count(t, r) {
  if (r.type === 'open') { t.opens++; t.devices.add(r.device); }
  else if (r.type === 'kamer') t.rooms++;
  else if (r.type === 'start') { t.games++; t.players += r.players; }
  else if (r.type === 'einde') t.ended++;
  else if (r.type === 'account') t.accounts++;
}
const counts = (t) => ({ ...t, devices: t.devices.size });

/** The counts of one day: all that stays after RETENTION_DAYS (no device numbers). */
export function dayTotals(rows) {
  const t = tally();
  const byGame = {};
  for (const r of rows) {
    count(t, r);
    if (r.type === 'start') byGame[r.game] = (byGame[r.game] || 0) + 1;
  }
  return { ...counts(t), byGame };
}

/** rowsByDay: Map day -> rows. -> today / 7 / 30 days, a line per day and the split per game (30 days). */
export function summarize(rowsByDay, today) {
  const periods = { today: tally(), week: tally(), month: tally() };
  const span = { today: 1, week: 7, month: 30 };
  const days = [];
  const games = {};
  for (let ago = 29; ago >= 0; ago--) {
    const day = addDays(today, -ago);
    const t = tally();
    for (const r of rowsByDay.get(day) || []) {
      count(t, r);
      for (const k of Object.keys(periods)) if (ago < span[k]) count(periods[k], r);
      if (r.type !== 'start' && r.type !== 'einde') continue;
      const g = games[r.game] ||= { games: 0, players: 0, ended: 0, rounds: 0, minutes: 0, timed: 0 };
      if (r.type === 'start') { g.games++; g.players += r.players; continue; }
      g.ended++;
      g.rounds += r.rounds;
      if (r.minutes != null) { g.minutes += r.minutes; g.timed++; }
    }
    days.push({ day, ...counts(t) });
  }
  return { today: counts(periods.today), week: counts(periods.week), month: counts(periods.month), days, games };
}

/** The log itself. Calls run one after another, so no row gets lost between a read and a write. */
export class UsageBook {
  constructor(store, { now = Date.now, caps = DAY_CAPS } = {}) {
    this.store = store;
    this.now = now;
    this.caps = caps;
    this.tail = Promise.resolve();
    this.pruned = '';
  }

  run(fn) {
    const out = this.tail.then(fn);
    this.tail = out.catch(() => {});
    return out;
  }

  /** Add one event ({ type, t?, ... }). Resolves true when it was stored. */
  add(event) {
    return this.run(async () => {
      const clean = cleanEvent(event);
      if (!clean) return false;
      const now = this.now();
      const oldest = now - (RETENTION_DAYS - 1) * 86400000;
      const t = Number.isFinite(event.t) && event.t <= now && event.t > oldest ? Math.round(event.t) : now;
      const day = dayKey(t);
      await this.prune();
      const rows = (await this.store.get(`d:${day}`)) || [];
      const open = clean.type === 'open';
      if (rows.filter((r) => (r.type === 'open') === open).length >= (open ? this.caps.open : this.caps.event)) return false;
      await this.store.put(`d:${day}`, [...rows, { t, ...clean }]);
      const days = (await this.store.get('days')) || [];
      if (!days.includes(day)) await this.store.put('days', [...days, day].sort());
      return true;
    });
  }

  /** Days older than RETENTION_DAYS become totals. Looked at once a day, no alarm needed. */
  async prune() {
    const today = dayKey(this.now());
    if (this.pruned === today) return;
    const first = addDays(today, -(RETENTION_DAYS - 1));
    const days = (await this.store.get('days')) || [];
    const old = days.filter((d) => d < first);
    const years = new Map();
    for (const day of old) {
      const year = `t:${day.slice(0, 4)}`;
      if (!years.has(year)) years.set(year, { ...((await this.store.get(year)) || {}) });
      const rows = await this.store.get(`d:${day}`);
      if (rows) years.get(year)[day] = dayTotals(rows);
    }
    if (old.length) {
      for (const [key, value] of years) await this.store.put(key, value);
      for (const day of old) await this.store.delete(`d:${day}`);
      await this.store.put('days', days.filter((d) => d >= first));
    }
    this.pruned = today;
  }

  /**
   * For the maker: rows newest first. `before` is the cursor of the previous page
   * ('<day>.<index>'); without it the answer also holds the summary and the older totals.
   */
  read({ before = '', limit = PAGE } = {}) {
    return this.run(async () => {
      await this.prune();
      const now = this.now();
      const today = dayKey(now);
      const days = (await this.store.get('days')) || [];
      const max = Math.max(1, Math.min(MAX_PAGE, Math.floor(Number(limit)) || PAGE));
      const cursor = /^(\d{4}-\d{2}-\d{2})\.(\d{1,6})$/.exec(before);
      const rows = [];
      let next = null;
      for (let i = days.length - 1; i >= 0 && !next; i--) {
        const day = days[i];
        if (cursor && day > cursor[1]) continue;
        const list = (await this.store.get(`d:${day}`)) || [];
        let at = cursor && day === cursor[1] ? Math.min(Number(cursor[2]), list.length) : list.length;
        while (at > 0 && rows.length < max) rows.push(list[--at]);
        if (rows.length >= max && (at > 0 || i > 0)) next = `${day}.${at}`;
      }
      if (cursor) return { rows, next };
      const month = new Map();
      for (const day of days.filter((d) => d > addDays(today, -30))) month.set(day, (await this.store.get(`d:${day}`)) || []);
      const older = [];
      for (let y = Number(today.slice(0, 4)); y >= 2026; y--) {
        for (const [day, t] of Object.entries((await this.store.get(`t:${y}`)) || {})) older.push({ day, ...t });
      }
      older.sort((a, b) => b.day.localeCompare(a.day));
      return { now, retentionDays: RETENTION_DAYS, summary: summarize(month, today), older, rows, next };
    });
  }
}

// ---------- HTTP: POST /usage (anybody, 'open' only) and GET /usage (the maker's key) ----------

/** The per-IP limits of one adapter. The addresses stay in memory and are never written. */
export function usageLimiters({ now = Date.now } = {}) {
  return { post: rateLimiter({ ...POST_LIMIT, now }), fails: failCounter({ ...FAIL_LIMIT, now }) };
}

/** Does 'Bearer <key>' match the SHA-256 `keyHash`? An empty or odd hash lets nobody in. */
export function keyOk(auth, keyHash) {
  const hash = String(keyHash ?? '').trim().toLowerCase();
  const set = /^[0-9a-f]{64}$/.test(hash);
  const m = /^Bearer ([\x21-\x7e]{1,200})$/.exec(String(auth ?? ''));
  const got = sha256Hex(m ? m[1] : '');
  const want = set ? hash : '0'.repeat(64);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return set && !!m && diff === 0;
}

/**
 * req: { method, auth, ip, body, query } -> { status, body }. book: a UsageBook (or the same
 * add / read on a Durable Object), null when the server keeps no log.
 */
export async function handleUsage(req, { book, keyHash, limiters }) {
  const ip = req.ip || '?';
  if (req.method === 'POST') {
    // always the same empty answer: a sender learns nothing
    try {
      const text = typeof req.body === 'string' ? req.body : '';
      if (book && text.length <= MAX_BODY && limiters.post.allow(ip)) {
        const event = cleanOpen(JSON.parse(text));
        if (event) await book.add(event);
      }
    } catch { /* not JSON, or the log is broken */ }
    return { status: 204, body: null };
  }
  if (limiters.fails.blocked(ip)) return { status: 429, body: { code: 'ratelimit', message: 'Te veel mislukte pogingen. Probeer het over een kwartier opnieuw.' } };
  if (!keyOk(req.auth, keyHash)) {
    limiters.fails.fail(ip);
    return { status: 401, body: { code: 'denied', message: 'Geen toegang.' } };
  }
  if (!book) return { status: 404, body: { code: 'nolog', message: 'Deze server houdt geen log bij.' } };
  try {
    const q = new URLSearchParams(req.query || '');
    return { status: 200, body: await book.read({ before: q.get('before') || '', limit: q.get('limit') || PAGE }) };
  } catch {
    return { status: 500, body: { code: 'log', message: 'Het log kon niet worden gelezen.' } };
  }
}
