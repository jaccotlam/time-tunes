// Het gebruikslog (server/usage.mjs, server/tally.mjs) zonder netwerk: controle van elk veld,
// limieten, bewaartermijn, samenvatting in Nederlandse tijd, de sleutel, geen persoonsgegevens,
// en potjes die één keer tellen (Terug, herstel, hibernatie, klaargezette kamers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomServer } from '../../server/core.mjs';
import { RoomHub } from '../../server/room.mjs';
import { prepareRoom, preparedOp } from '../../server/prepared.mjs';
import { sha256Hex } from '../../server/sha256.mjs';
import {
  UsageBook, cleanOpen, cleanEvent, dayKey, addDays, summarize, keyOk, handleUsage, usageLimiters,
  RETENTION_DAYS, MAX_BODY, POST_LIMIT, FAIL_LIMIT,
} from '../../server/usage.mjs';
import { TALLY_HOLD_MS } from '../../server/tally.mjs';
import { SERVER_PROTOCOL_VERSION, cardsForServer } from '../../app/js/multi/server-protocol.js';
import { csvCell, toCsv, rowDetails } from '../../app/js/screens/beheer.js';

const V = SERVER_PROTOCOL_VERSION;
const ORIGIN = 'http://localhost:8080';
const KEY = 'proefsleutel-voor-de-test';
const HASH = sha256Hex(KEY);
const NOON = Date.UTC(2026, 11, 20, 12, 0);
const flush = () => new Promise((r) => setTimeout(r, 20));
const open = { type: 'open', device: '0123456789', kind: 'iphone', installed: true, version: 'v3-18', host: 'github' };

function memory() {
  const map = new Map();
  let writes = 0;
  return {
    map,
    get writes() { return writes; },
    get: (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined),
    put: (k, v) => { writes++; map.set(k, structuredClone(v)); },
    delete: (k) => { writes++; map.delete(k); },
    text: () => JSON.stringify([...map]),
  };
}

test('open: alleen precies de bekende velden in de juiste vorm', () => {
  assert.deepEqual(cleanOpen(open), open);
  const bad = [
    null, [], 'open', { ...open, naam: 'Ilse' }, { ...open, type: 'start' }, { ...open, device: 'Ilse' },
    { ...open, device: '0123456789ab' }, { ...open, kind: 'Mozilla/5.0' }, { ...open, installed: 'ja' },
    { ...open, version: 'v3 <b>' }, { ...open, host: 'evil.example' }, { ...open, t: 1 },
  ];
  for (const b of bad) assert.equal(cleanOpen(b), null, JSON.stringify(b));
  const { host, ...missing } = open;
  assert.equal(cleanOpen(missing), null);
});

test('serverregels houden alleen hun eigen velden', () => {
  assert.deepEqual(cleanEvent({ type: 'kamer', code: 'ABCD', name: 'Ilse' }), { type: 'kamer' });
  assert.deepEqual(cleanEvent({ type: 'account', username: 'ilse' }), { type: 'account' });
  assert.deepEqual(cleanEvent({ type: 'einde', game: 'quiz', players: 3, rounds: 8, minutes: 12.4, names: ['x'] }), { type: 'einde', game: 'quiz', players: 3, rounds: 8, minutes: 12 });
  assert.equal(cleanEvent({ type: 'start', game: 'Ilse', players: 3 }), null);
  assert.equal(cleanEvent({ type: 'zoek', q: 'abba' }), null);
});

test('dagen in Nederlandse tijd, ook rond zomer- en wintertijd', () => {
  assert.equal(dayKey(Date.UTC(2026, 0, 31, 22, 59)), '2026-01-31');
  assert.equal(dayKey(Date.UTC(2026, 0, 31, 23, 0)), '2026-02-01'); // winter: UTC+1
  assert.equal(dayKey(Date.UTC(2026, 5, 30, 21, 59)), '2026-06-30');
  assert.equal(dayKey(Date.UTC(2026, 5, 30, 22, 0)), '2026-07-01'); // zomer: UTC+2
  assert.equal(dayKey(Date.UTC(2026, 2, 29, 22, 30)), '2026-03-30'); // de dag van het verzetten
  assert.equal(dayKey(Date.UTC(2026, 9, 25, 22, 30)), '2026-10-25'); // weer wintertijd
  assert.equal(addDays('2026-03-28', 1), '2026-03-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('samenvatting: vandaag, 7 en 30 dagen, unieke toestellen, per spel', () => {
  const today = '2026-12-20';
  const rows = new Map([
    [today, [{ type: 'open', device: 'a' }, { type: 'open', device: 'a' }, { type: 'start', game: 'disco', players: 4 }, { type: 'kamer' }]],
    [addDays(today, -6), [{ type: 'open', device: 'a' }, { type: 'open', device: 'b' }, { type: 'einde', game: 'disco', players: 4, rounds: 10, minutes: 20 }]],
    [addDays(today, -7), [{ type: 'open', device: 'c' }, { type: 'account' }]],
    [addDays(today, -29), [{ type: 'start', game: 'quiz', players: 2 }]],
    [addDays(today, -30), [{ type: 'open', device: 'd' }]],
  ]);
  const s = summarize(rows, today);
  assert.deepEqual([s.today.devices, s.today.opens, s.today.rooms, s.today.games, s.today.players], [1, 2, 1, 1, 4]);
  assert.deepEqual([s.week.devices, s.week.opens, s.week.games], [2, 4, 1]);
  assert.deepEqual([s.month.devices, s.month.opens, s.month.games, s.month.players, s.month.accounts], [3, 5, 2, 6, 1]);
  assert.equal(s.days.length, 30);
  assert.equal(s.days.at(-1).day, today);
  assert.deepEqual(s.games.disco, { games: 1, players: 4, ended: 1, rounds: 10, minutes: 20, timed: 1 });
  assert.equal(s.games.quiz.games, 1);
});

test('hoogstens een vast aantal regels per dag; app en server apart', async () => {
  const store = memory();
  const book = new UsageBook(store, { now: () => NOON, caps: { open: 3, event: 2 } });
  for (let i = 0; i < 6; i++) await book.add(open);
  for (let i = 0; i < 4; i++) await book.add({ type: 'kamer' });
  const rows = store.get('d:2026-12-20');
  assert.deepEqual([rows.filter((r) => r.type === 'open').length, rows.filter((r) => r.type === 'kamer').length], [3, 2]);
  const writes = store.writes;
  await book.add(open);
  assert.equal(store.writes, writes, 'vol: niets meer geschreven');
  await book.add({ type: 'kamer' });
  assert.equal(store.writes, writes);
});

test('spaarzaam: een gewone regel is één schrijfactie', async () => {
  const store = memory();
  const book = new UsageBook(store, { now: () => NOON });
  await book.add(open);
  const before = store.writes;
  await book.add(open);
  assert.equal(store.writes - before, 1);
});

test('na 180 dagen blijven alleen de dagtotalen over, zonder toestelnummers', async () => {
  let t = NOON;
  const store = memory();
  const book = new UsageBook(store, { now: () => t });
  await book.add(open);
  await book.add({ type: 'start', game: 'disco', players: 3 });
  t += (RETENTION_DAYS - 1) * 86400000;
  let data = await book.read();
  assert.equal(data.rows.length, 2, 'op de laatste dag nog leesbaar');
  t += 86400000;
  data = await book.read();
  assert.equal(data.rows.length, 0);
  assert.equal(store.get('d:2026-12-20'), undefined);
  assert.deepEqual(data.older, [{ day: '2026-12-20', opens: 1, devices: 1, rooms: 0, games: 1, players: 3, ended: 0, accounts: 0, byGame: { disco: 1 } }]);
  assert.ok(!store.text().includes(open.device));
});

test('bladeren: nieuwste eerst, over de dagen heen, zonder dubbel of gemist', async () => {
  let t = NOON;
  const book = new UsageBook(memory(), { now: () => t });
  for (let d = 0; d < 3; d++) {
    for (let i = 0; i < 4; i++) { await book.add(open); t += 1000; }
    t += 86400000;
  }
  const first = await book.read({ limit: 5 });
  const all = [...first.rows];
  let next = first.next;
  await book.add(open); // erbij tijdens het bladeren: schuift niets op
  while (next) {
    const page = await book.read({ before: next, limit: 5 });
    assert.equal(page.summary, undefined);
    all.push(...page.rows);
    next = page.next;
  }
  assert.equal(all.length, 12);
  assert.deepEqual(all.map((r) => r.t), [...all.map((r) => r.t)].sort((a, b) => b - a));
  assert.equal(new Set(all.map((r) => r.t)).size, 12);
});

test('sleutel: fout, leeg of ongeldig ingesteld is altijd dicht', () => {
  assert.equal(keyOk(`Bearer ${KEY}`, HASH), true);
  assert.equal(keyOk(`Bearer ${KEY}`, ` ${HASH.toUpperCase()}\n`), true);
  assert.equal(keyOk(`Bearer ${KEY}x`, HASH), false);
  assert.equal(keyOk(KEY, HASH), false);
  assert.equal(keyOk('', HASH), false);
  for (const hash of ['', undefined, null, 'abc', KEY, `${HASH}00`, 'z'.repeat(64), '0'.repeat(64)]) {
    assert.equal(keyOk(`Bearer ${KEY}`, hash), false, String(hash));
    assert.equal(keyOk('Bearer ', hash), false);
  }
  assert.equal(keyOk('Bearer ', sha256Hex('')), false, 'een hash van niets laat niemand binnen');
});

test('GET /usage: zelfde antwoord bij fout en niet ingesteld, limiet per IP', async () => {
  let t = NOON;
  const limiters = usageLimiters({ now: () => t });
  const book = new UsageBook(memory(), { now: () => t });
  const get = (auth, keyHash, ip = '1.1.1.1', b = book) => handleUsage({ method: 'GET', auth, ip }, { book: b, keyHash, limiters });
  const wrong = await get('Bearer fout', HASH);
  const unset = await get(`Bearer ${KEY}`, '', '2.2.2.2');
  assert.equal(wrong.status, 401);
  assert.deepEqual(unset, wrong);
  assert.equal((await get(`Bearer ${KEY}`, HASH)).status, 200);
  assert.equal((await get(`Bearer ${KEY}`, HASH, '3.3.3.3', null)).status, 404, 'geen log op deze server');
  for (let i = 1; i < FAIL_LIMIT.limit; i++) assert.equal((await get('Bearer fout', HASH)).status, 401);
  assert.equal((await get(`Bearer ${KEY}`, HASH)).status, 429, 'te vaak fout: ook de goede sleutel even niet');
  assert.equal((await get(`Bearer ${KEY}`, HASH, '4.4.4.4')).status, 200);
  t += FAIL_LIMIT.windowMs + 1;
  assert.equal((await get(`Bearer ${KEY}`, HASH)).status, 200);
});

test('POST /usage: altijd 204 zonder inhoud, rommel en te veel worden niet bewaard', async () => {
  const limiters = usageLimiters({ now: () => NOON });
  const store = memory();
  const book = new UsageBook(store, { now: () => NOON });
  const post = (body, ip = '1.1.1.1') => handleUsage({ method: 'POST', ip, body }, { book, keyHash: HASH, limiters });
  for (const body of ['', 'geen json', '[]', null, JSON.stringify({ ...open, naam: 'Ilse' }), JSON.stringify({ ...open, version: 'v'.repeat(MAX_BODY) }), JSON.stringify({ type: 'kamer' })]) {
    assert.deepEqual(await post(body, '9.9.9.9'), { status: 204, body: null });
  }
  assert.equal(store.map.size, 0);
  for (let i = 0; i < POST_LIMIT.limit + 20; i++) await post(JSON.stringify(open));
  assert.equal(store.get('d:2026-12-20').length, POST_LIMIT.limit);
});

// ---------- met echte kamers ----------
const cards = Array.from({ length: 40 }, (_, i) => ({
  id: `c${String(i + 1).padStart(3, '0')}`, year: 1961 + i, title: `Geheimtitel ${i + 1}`, artist: `Geheimartiest ${i + 1}`,
  previewUrl: `https://example.invalid/geheim-${i + 1}.m4a`, itunesId: 1000 + i,
}));

function setup({ book = null, store = memory() } = {}) {
  let t = NOON;
  const usage = book || new UsageBook(store, { now: () => t });
  const errors = [];
  const core = createRoomServer({ now: () => t, usageBook: usage, usageKeyHash: HASH, iterations: 1000, logError: (...a) => errors.push(a.join(' ')) });
  const env = {
    core, store, book: usage, errors,
    now: () => t,
    advance: (ms) => { t += ms; },
    /** Wait until "Terug" is over and let the server look. */
    pass: async (ms = TALLY_HOLD_MS + 1) => { t += ms; core.sweep(); await flush(); },
    rows: async () => (await usage.read({ limit: 1000 })).rows.reverse(),
    types: async () => (await env.rows()).map((r) => r.type),
  };
  return env;
}

function connect(core, code) {
  const up = core.upgrade({ path: `/rooms/${code}/ws`, origin: ORIGIN, ip: '203.0.113.77' });
  const p = { msgs: [] };
  p.conn = up.attach({ send: (x) => { if (x !== 'pong') p.msgs.push(JSON.parse(x)); }, close: () => {} });
  p.send = async (m) => { p.conn.message(JSON.stringify(m)); await flush(); };
  p.last = (type) => [...p.msgs].reverse().find((m) => m.t === type);
  p.meta = () => p.last('state').meta;
  return p;
}

async function room(env, settings = { game: 'bingo', size: 3 }) {
  const res = env.core.http({ method: 'POST', path: '/rooms', origin: ORIGIN, ip: '203.0.113.77', body: JSON.stringify({ v: V, id: 'owner01', name: 'Geheimnaam', settings }) });
  const { code, token } = res.body;
  const host = connect(env.core, code);
  await host.send({ t: 'hello', v: V, code, id: 'owner01', token });
  const player = connect(env.core, code);
  await player.send({ t: 'hello', v: V, code, id: 'playerA1', name: 'Geheimspeler' });
  const r = {
    code, token, host, player,
    hub: env.core.rooms.get(code),
    start: () => host.send({ t: 'start', cards: cardsForServer(cards) }),
    stop: () => host.send({ t: 'lobby' }),
    reveal: () => host.send({ t: 'reveal' }),
    back: () => host.send({ t: 'undo', id: host.meta().undo.id }),
  };
  return r;
}

test('een potje: kamer, start en einde, elk één keer, met spelers, rondes en duur', async () => {
  const env = setup();
  const r = await room(env);
  await r.start();
  env.advance(60000);
  await r.reveal();
  await r.host.send({ t: 'next' });
  env.advance(4 * 60000);
  await r.reveal();
  await r.stop();
  await env.pass();
  const rows = await env.rows();
  assert.deepEqual(rows.map((x) => x.type), ['kamer', 'start', 'einde']);
  assert.deepEqual(rows[1], { t: NOON, type: 'start', game: 'bingo', players: 1 });
  assert.deepEqual({ ...rows[2], t: 0 }, { t: 0, type: 'einde', game: 'bingo', players: 1, rounds: 2, minutes: 5 });
  await env.pass();
  assert.equal((await env.rows()).length, 3);
});

test('Terug na Start telt niet; opnieuw starten telt één potje', async () => {
  const env = setup();
  const r = await room(env);
  await r.start();
  await r.back();
  await env.pass();
  assert.deepEqual(await env.types(), ['kamer']);
  await r.start();
  await r.back();
  await r.start();
  await env.pass();
  assert.deepEqual(await env.types(), ['kamer', 'start']);
});

test('Terug na stoppen: het potje loopt door en eindigt maar één keer', async () => {
  const env = setup();
  const r = await room(env);
  await r.start();
  await env.pass();
  await r.reveal();
  await r.stop();
  await r.back();
  await env.pass();
  assert.deepEqual(await env.types(), ['kamer', 'start']);
  await r.stop();
  await env.pass();
  assert.deepEqual(await env.types(), ['kamer', 'start', 'einde']);
});

test('nieuw potje meteen na het vorige en kamer sluiten tijdens een potje', async () => {
  const env = setup();
  const r = await room(env);
  await r.start();
  await r.reveal();
  await r.stop();
  await r.start();
  await r.host.send({ t: 'close' });
  await flush();
  assert.deepEqual(await env.types(), ['kamer', 'start', 'einde', 'start', 'einde']);
});

test('hibernatie: een nieuw RoomHub met de bewaarde kamer telt niets dubbel', async () => {
  const events = [];
  let t = NOON;
  let saved = null;
  const make = () => new RoomHub('ABCD', { now: () => t, usage: (e) => events.push(e.type), save: (s) => { saved = s && structuredClone(s); } });
  const hub = make();
  const { token } = hub.create({ ownerId: 'owner01', settings: { game: 'bingo', size: 3 } });
  const say = (h, conn, m) => h.message(conn, JSON.stringify(m));
  hub.open('a');
  say(hub, 'a', { t: 'hello', v: V, id: 'owner01', token });
  hub.open('b');
  say(hub, 'b', { t: 'hello', v: V, id: 'playerA1', name: 'Sam' });
  say(hub, 'a', { t: 'start', cards: cardsForServer(cards) });
  assert.ok(hub.nextTick() <= t + 15000);
  const woken = make();
  woken.load(structuredClone(saved), [{ connId: 'a', mid: 'owner01' }, { connId: 'b', mid: 'playerA1' }]);
  t += TALLY_HOLD_MS + 1;
  woken.tick();
  woken.tick();
  const again = make();
  again.load(structuredClone(saved), [{ connId: 'a', mid: 'owner01' }]);
  again.tick();
  assert.deepEqual(events, ['kamer', 'start']);
  say(again, 'a', { t: 'lobby' });
  again.close('a');
  // niemand meer verbonden: de wekker staat op het einde van "Terug", niet pas bij het verlopen
  assert.equal(again.nextTick(), t + TALLY_HOLD_MS);
  t += TALLY_HOLD_MS;
  again.tick();
  assert.deepEqual(events, ['kamer', 'start', 'einde']);
});

test('herstel uit de reservekopie: geen tweede kamer of start', async () => {
  const env = setup();
  const r = await room(env);
  await r.start();
  await env.pass();
  const snap = r.host.last('backup').snap;
  assert.equal(snap.tally, undefined);
  const other = setup({ book: env.book, store: env.store });
  other.advance(env.now() - NOON);
  const res = other.core.http({ method: 'POST', path: `/rooms/${r.code}/restore`, origin: ORIGIN, ip: '1.2.3.4', body: JSON.stringify({ v: V, id: 'owner01', token: r.token, snap }) });
  assert.equal(res.status, 200);
  const host = connect(other.core, r.code);
  await host.send({ t: 'hello', v: V, code: r.code, id: 'owner01', token: r.token });
  await other.pass();
  assert.deepEqual(await env.types(), ['kamer', 'start']);
  await host.send({ t: 'lobby' });
  await other.pass();
  const rows = await env.rows();
  assert.deepEqual(rows.map((x) => x.type), ['kamer', 'start', 'einde']);
  assert.equal(rows[2].minutes, undefined, 'de begintijd is na een herstel niet bekend');
});

test('klaargezette kamer: één keer als kamer; leegmaken en opheffen sluiten het potje af', async () => {
  const events = [];
  const hub = new RoomHub('ABCD', { now: () => NOON, usage: (e) => events.push(e.type) });
  assert.ok(prepareRoom(hub, { account: 'u1', name: 'Feest', hostPlays: false, settings: { game: 'bingo', size: 3 } }).ok);
  const opened = preparedOp(hub, 'open', { account: 'u1' });
  const run = () => {
    const token = preparedOp(hub, 'open', { account: 'u1' }).token;
    hub.open('a');
    hub.message('a', JSON.stringify({ t: 'hello', v: V, id: opened.id, token }));
    hub.open('b');
    hub.message('b', JSON.stringify({ t: 'hello', v: V, id: 'playerA1', name: 'Sam' }));
    hub.message('a', JSON.stringify({ t: 'start', cards: cardsForServer(cards) }));
  };
  run();
  assert.equal(hub.state.room.phase, 'answering');
  preparedOp(hub, 'reset', { account: 'u1' });
  assert.deepEqual(events, ['kamer', 'start', 'einde']);
  assert.equal(hub.state.tally, undefined);
  run();
  preparedOp(hub, 'delete', { account: 'u1' });
  assert.deepEqual(events, ['kamer', 'start', 'einde', 'start', 'einde']);
});

test('nergens namen, codes, adressen of nummers: niet in de opslag en niet in het antwoord', async () => {
  const env = setup();
  const r = await room(env);
  await r.start();
  await r.reveal();
  await r.stop();
  await env.pass();
  const signup = await env.core.http({ method: 'POST', path: '/account/signup', origin: ORIGIN, ip: '203.0.113.77', body: JSON.stringify({ username: 'geheimgebruiker', password: 'geheim-wachtwoord-1' }) });
  assert.equal(signup.status, 201);
  await env.core.http({ method: 'POST', path: '/usage', origin: ORIGIN, ip: '203.0.113.77', body: JSON.stringify(open) });
  const res = await env.core.http({ method: 'GET', path: '/usage', origin: ORIGIN, ip: '203.0.113.77', auth: `Bearer ${KEY}`, body: '' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual((await env.types()), ['kamer', 'start', 'einde', 'account', 'open']);
  const text = env.store.text() + JSON.stringify(res.body);
  for (const secret of ['Geheimnaam', 'Geheimspeler', 'geheimgebruiker', 'Geheimtitel', 'Geheimartiest', '203.0.113', r.code, r.token, 'playerA1', 'owner01', KEY]) {
    assert.ok(!text.includes(secret), `"${secret}" staat in het log`);
  }
  const allowed = new Set(['t', 'type', 'device', 'kind', 'installed', 'version', 'host', 'game', 'players', 'rounds', 'minutes']);
  for (const row of res.body.rows) for (const k of Object.keys(row)) assert.ok(allowed.has(k), `onbekend veld ${k}`);
});

test('GET en POST /usage via de server: herkomst gecontroleerd, preflight mag Authorization', async () => {
  const env = setup();
  const pre = env.core.http({ method: 'OPTIONS', path: '/usage', origin: ORIGIN });
  assert.match(pre.headers['access-control-allow-headers'], /authorization/);
  assert.equal(env.core.http({ method: 'POST', path: '/usage', origin: 'https://evil.example', body: JSON.stringify(open) }).status, 403);
  const res = await env.core.http({ method: 'POST', path: '/usage', origin: ORIGIN, ip: '1.1.1.1', body: JSON.stringify(open) });
  assert.deepEqual([res.status, res.body], [204, null]);
  const no = await env.core.http({ method: 'GET', path: '/usage', origin: ORIGIN, ip: '1.1.1.1', body: '' });
  assert.equal(no.status, 401);
  assert.equal(no.headers['cache-control'], 'no-store');
});

test('een kapot log raakt het spel niet', async () => {
  for (const add of [() => { throw new Error('kapot'); }, () => Promise.reject(new Error('vol'))]) {
    const env = setup({ book: { add, read: async () => ({ rows: [] }) } });
    const r = await room(env);
    await r.start();
    assert.equal(r.hub.state.room.phase, 'answering');
    await env.pass();
    await r.reveal();
    await r.stop();
    await env.pass();
    assert.equal(r.hub.state.room.phase, 'lobby');
    assert.ok(env.errors.some((e) => e.includes('usage log failed')));
    await r.host.send({ t: 'close' });
  }
  // ook een haak die zelf omvalt
  const hub = new RoomHub('ABCD', { usage: () => { throw new Error('boem'); } });
  assert.doesNotThrow(() => hub.create({ ownerId: 'owner01' }));
});

test('CSV: cellen worden nooit een formule', () => {
  for (const bad of ['=1+1', '+31', '-2', '@SOM(A1)', '\tx', '\rx']) assert.ok(csvCell(bad).startsWith('"\''), bad);
  assert.equal(csvCell('a "b"; c'), '"a ""b""; c"');
  assert.equal(csvCell(3), '"3"');
  const csv = toCsv([{ t: NOON, ...open, version: '=HYPERLINK("x")' }, { t: NOON, type: 'einde', game: 'disco', players: 2, rounds: 3, minutes: 4 }]);
  assert.ok(csv.startsWith('﻿"tijd (NL)";'));
  assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'));
  assert.ok(csv.includes('"2026-12-20 13:00:00";"einde"'));
  assert.equal(rowDetails({ type: 'start', game: 'quiz', players: 1 }), 'Quiz · 1 speler');
});
