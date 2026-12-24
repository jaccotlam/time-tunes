// "Terug" for the spelleider: the pure rules (undo.js), the room server (undo {id}, meta.undo,
// round on the leader's moves, "Wacht" after the reveal) with fake sockets and a fake clock,
// and the host session and a player session against a real Node server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomServer } from '../../server/core.mjs';
import { RoomHub, restartQuizQuestion } from '../../server/room.mjs';
import { startNodeServer } from '../../server/node.mjs';
import {
  SERVER_PROTOCOL_VERSION, SERVER_FEATURES, UNDO_FEATURE, LEADER_TYPES, cardsForServer, parseClientMessage, parseServerMessage,
} from '../../app/js/multi/server-protocol.js';
import { UNDO_MS, UNDO_GRACE_MS, UNDO_WHATS, makeUndo, undoInfo, canUndo, applyUndo } from '../../app/js/multi/undo.js';
import { LINES, AUTO_NEXT_MS } from '../../app/js/multi/disco.js';
import { viewFor } from '../../app/js/multi/protocol.js';
import * as G from '../../app/js/multi/game.js';

const V = SERVER_PROTOCOL_VERSION;
const ORIGIN = 'http://localhost:8080';
const flush = () => new Promise((r) => setTimeout(r, 20));
const YEARS = Array.from({ length: 60 }, (_, i) => 1961 + i).filter((y) => y % 10 !== 0 && y % 10 !== 9);
const cards = YEARS.slice(0, 30).map((year, i) => ({
  id: `c${String(i + 1).padStart(3, '0')}`, year, title: `Verborgen titel ${i + 1}`, artist: `Verborgen artiest ${i + 1}`,
  previewUrl: `https://example.invalid/geheim-${i + 1}.m4a`, itunesId: 1000 + i,
}));
const CATS = ['exact', 'artist', 'year', 'title'];
const PEOPLE = [['playerA1', 'Anouk'], ['playerB1', 'Bram']];

function setup() {
  let t = 7_000_000;
  const core = createRoomServer({ now: () => t });
  return { core, advance: (ms) => { t += ms; }, now: () => t };
}
function connect(core, code) {
  const up = core.upgrade({ path: `/rooms/${code}/ws`, origin: ORIGIN, ip: '10.0.0.2' });
  const p = { msgs: [], raw: [] };
  p.conn = up.attach({ send: (text) => { p.raw.push(text); p.msgs.push(text === 'pong' ? 'pong' : JSON.parse(text)); }, close: () => {} });
  p.send = (m) => p.conn.message(JSON.stringify(m));
  p.last = (t) => [...p.msgs].reverse().find((m) => m.t === t) || null;
  p.all = (t) => p.msgs.filter((m) => m.t === t);
  p.view = () => p.last('state').view;
  p.meta = () => p.last('state').meta;
  return p;
}
/** A room with a leader, two players and a display, in the lobby (start: false) or playing. */
async function room(env, { settings = {}, start = true } = {}) {
  const { core } = env;
  const res = core.http({ method: 'POST', path: '/rooms', origin: ORIGIN, ip: '10.0.0.1', body: JSON.stringify({ v: V, id: 'owner01', name: 'Ilse', settings: { game: 'disco', cats: CATS, ...settings } }) });
  const { code, token } = res.body;
  const host = connect(core, code);
  host.send({ t: 'hello', v: V, code, id: 'owner01', token });
  const players = PEOPLE.map(([id, name]) => {
    const p = connect(core, code);
    p.send({ t: 'hello', v: V, code, id, name });
    return p;
  });
  const screen = connect(core, code);
  screen.send({ t: 'hello', v: V, code, screen: true });
  await flush();
  const hub = core.rooms.get(code);
  const send = async (m, from = host) => { from.send(m); await flush(); };
  const begin = () => send({ t: 'start', cards: cardsForServer(cards), seed: 7 });
  if (start) await begin();
  const back = () => send({ t: 'undo', id: host.meta().undo.id });
  return { code, token, host, players, screen, hub, send, begin, back };
}
const reveal = (r) => r.send({ t: 'reveal' });
/** Anouk one square from a line, then a right answer, reveal and her chip: a bingo stop. */
async function bingoStop(env, r) {
  const g = r.hub.state.room.game;
  const card = g.per.playerA1.card;
  const line = LINES.find((l) => l.some((i) => card[i] === g.disco.cat));
  const sq = line.find((i) => card[i] === g.disco.cat);
  const marks = g.per.playerA1.marks.map((m, i) => (line.includes(i) && i !== sq ? '*' : m));
  r.hub.state.room = { ...r.hub.state.room, game: { ...g, per: { ...g.per, playerA1: { ...g.per.playerA1, marks } } } };
  const song = g.songs[g.current];
  const answer = g.disco.cat === 'exact' || g.disco.cat === 'year' ? { guess: song.year } : { text: g.disco.cat === 'artist' ? song.artist : song.title };
  env.advance(5000);
  await r.send({ t: 'answer', round: g.round, answer }, r.players[0]);
  await reveal(r);
  await r.send({ t: 'stamp', round: g.round, index: sq }, r.players[0]);
  assert.ok(G.inBingoStop(r.hub.state.room), 'bingo');
}

test('undo.js: makeUndo, undoInfo en de grenzen (tijd, dezelfde spelers)', () => {
  let r = G.createRoom({ code: 'KMRT', settings: { game: 'bingo', size: 3 } });
  r = G.addPlayer(r, { id: 'playerA1', name: 'Anouk' });
  const u = makeUndo(r, 'start', 1000, { played: 'x' });
  assert.ok(makeUndo(r, 'next', 1000).id > u.id, 'oplopend, ook in dezelfde ms');
  assert.equal(u.room, r, 'geen kopie');
  assert.equal(u.played, 'x');
  assert.deepEqual(undoInfo(u, 1000), { id: u.id, what: 'start', round: null, phase: 'lobby', until: 1000 + UNDO_MS, ms: UNDO_MS });
  assert.equal(undoInfo(null, 1000), null);
  assert.equal(undoInfo(u, 1001 + UNDO_MS + UNDO_GRACE_MS), null);
  assert.ok(canUndo(u, r, 1000 + UNDO_MS + UNDO_GRACE_MS));
  assert.ok(!canUndo(u, r, 1001 + UNDO_MS + UNDO_GRACE_MS));
  assert.ok(!canUndo(u, G.addPlayer(r, { id: 'playerB1', name: 'Bram' }), 1000));
  assert.ok(!canUndo(u, G.removePlayer(r, 'playerA1'), 1000));
  assert.throws(() => applyUndo(u, r, 99999999), (e) => e instanceof G.GameError && e.code === 'undo' && /kan niet meer/.test(e.message));
  assert.deepEqual(UNDO_WHATS, ['start', 'again', 'next', 'continue', 'finish', 'lobby']);
  // names and live settings are those of now, the other settings those of then
  const now = { ...r, players: [{ ...r.players[0], name: 'Anoek' }], settings: { ...r.settings, autoPlay: true, size: 5 } };
  const b = applyUndo(u, now, 2000);
  assert.equal(b.players[0].name, 'Anoek');
  assert.equal(b.settings.autoPlay, true);
  assert.equal(b.settings.size, 3);
  assert.equal(restartQuizQuestion(r, 1), r, 'nog steeds uit room.mjs');
});

test('game.js: holdAutoNext en stay; een opgeslagen kamer zonder stay draait door', () => {
  let r = G.createRoom({ code: 'KMRT', settings: { game: 'disco', cats: CATS, autoPlay: true } });
  r = G.addPlayer(r, { id: 'playerA1', name: 'Anouk' });
  r = G.startGame(r, { cards, seed: 1 });
  assert.equal(r.game.disco.stay, false);
  assert.throws(() => G.holdAutoNext(r), G.GameError);
  r = G.reveal(r);
  assert.ok(G.autoNextDue(r));
  const held = G.holdAutoNext(G.armAutoNext(r, 100));
  assert.equal(held.game.disco.stay, true);
  assert.equal(held.game.disco.nextAt, null);
  assert.ok(!G.autoNextDue(held));
  assert.equal(viewFor(held, 'playerA1').game.disco.nextHeld, true);
  assert.equal(viewFor({ ...held, settings: { ...held.settings, autoPlay: false } }, 'playerA1').game.disco.nextHeld, false);
  const disco = { ...r.game.disco };
  delete disco.stay;
  assert.ok(G.autoNextDue({ ...r, game: { ...r.game, disco } }));
  assert.equal(G.nextRound(held).game.disco.stay, false, 'volgende ronde weer vanzelf');
});

test('protocol: undo is een leiderbericht, note een serverbericht, de server noemt de feature', () => {
  assert.ok(parseClientMessage(JSON.stringify({ t: 'undo', id: 1 })));
  assert.ok(LEADER_TYPES.includes('undo'));
  assert.ok(parseServerMessage(JSON.stringify({ t: 'note', message: 'x' })));
  assert.ok(SERVER_FEATURES.includes(UNDO_FEATURE));
  assert.equal(V, 6);
});

test('server: start terugdraaien: terug in de lobby, ook de speelgeschiedenis; melding niet bij de spelleider', async () => {
  const env = setup();
  const r = await room(env, { start: false });
  const { host, players: [a], screen, hub } = r;
  assert.equal(host.meta().undo, null);
  await r.begin();
  const u = host.meta().undo;
  assert.equal(u.what, 'start');
  assert.equal(u.phase, 'lobby');
  assert.equal(u.until, env.now() + UNDO_MS);
  assert.ok(!('undo' in a.meta()) && !('undo' in screen.meta()), 'alleen de spelleider');
  assert.ok(!('undo' in (host.last('state').lead.spectator.meta || {})));
  // never stored or backed up
  assert.ok(!JSON.stringify(hub.snapshot()).includes('"undo"'));
  assert.ok(host.all('backup').every((m) => !JSON.stringify(m.snap).includes('"undo"')));
  await r.back();
  assert.equal(a.view().phase, 'lobby');
  assert.equal(a.view().game, null);
  assert.equal(hub.state.played, undefined, 'niets gespeeld');
  assert.equal(host.meta().undo, null);
  for (const p of [a, screen]) assert.deepEqual(p.last('note'), { t: 'note', message: 'De spelleider ging een stap terug.' });
  assert.equal(host.all('note').length, 0);
  await r.send({ t: 'undo', id: u.id });
  assert.equal(host.last('error').code, 'undo', 'dubbel tikken: niets meer');
});

test('server: te laat, verkeerde id, niet de spelleider, een speler erbij', async () => {
  const env = setup();
  const r = await room(env);
  const { code, host, players: [a] } = r;
  const id = host.meta().undo.id;
  await r.send({ t: 'undo', id }, a);
  assert.equal(a.last('error').code, 'notleader');
  await r.send({ t: 'undo', id: id + 1 });
  assert.equal(host.last('error').message, 'Teruggaan kan niet meer.');
  env.advance(UNDO_MS + UNDO_GRACE_MS + 1);
  await r.send({ t: 'undo', id });
  assert.equal(host.last('error').code, 'undo');
  assert.equal(a.view().phase, 'answering');
  // within the grace it still works
  await reveal(r);
  await r.send({ t: 'next', round: 1 });
  env.advance(UNDO_MS + UNDO_GRACE_MS);
  await r.back();
  assert.equal(a.view().phase, 'revealed');
  await r.send({ t: 'next', round: 1 });
  const late = connect(env.core, code);
  await r.send({ t: 'hello', v: V, code, id: 'playerZ1', name: 'Zed' }, late);
  assert.equal(host.meta().undo, null, 'andere spelers: geen weg terug');
});

test('server: next terug en opnieuw: hetzelfde nummer en dezelfde categorie, niets van de toekomst in berichten', async () => {
  const env = setup();
  const r = await room(env);
  const { host, players: [a, b], screen, hub } = r;
  await reveal(r);
  const played = hub.state.played;
  await r.send({ t: 'next', round: 1 });
  const { current, disco: { cat } } = hub.state.room.game;
  const song = hub.state.room.game.songs[current];
  assert.equal(host.meta().undo.what, 'next');
  assert.equal(host.meta().undo.round, 1);
  assert.equal(host.meta().undo.phase, 'revealed');
  const marks = [a, b, screen].map((p) => p.raw.length);
  const hostMark = host.raw.length;
  await r.back();
  assert.equal(a.view().phase, 'revealed');
  assert.equal(a.view().game.round, 1);
  assert.deepEqual(hub.state.played, played);
  for (const [i, p] of [a, b, screen].entries()) {
    const after = p.raw.slice(marks[i]).join('');
    assert.ok(after.length && !after.includes(song.title) && !after.includes(`"${song.id}"`) && !after.includes(song.previewUrl));
  }
  const last = host.raw.slice(hostMark).filter((t) => t.includes('"t":"state"')).at(-1);
  assert.ok(!last.includes(song.title) && !last.includes(`"${song.id}"`), 'ook de spelleider niet');
  await r.send({ t: 'next', round: 1 });
  assert.equal(hub.state.room.game.current, current);
  assert.equal(hub.state.room.game.disco.cat, cat);
});

test('server: een dubbele of late tik met round doet niets; zonder round gedrag als altijd', async () => {
  const env = setup();
  const r = await room(env);
  const { host, hub } = r;
  const errors = () => host.all('error').length;
  host.send({ t: 'reveal', round: 1 });
  host.send({ t: 'reveal', round: 1 });
  await flush();
  assert.equal(errors(), 0);
  host.send({ t: 'next', round: 1 });
  host.send({ t: 'next', round: 1 });
  await flush();
  assert.equal(hub.state.room.game.round, 2, 'één ronde verder');
  assert.equal(errors(), 0);
  const id = host.meta().undo.id;
  await r.send({ t: 'reveal', round: 1 });
  await r.send({ t: 'finish', round: 2 });
  await r.send({ t: 'continue', win: 'line2', round: 2 });
  assert.equal(hub.state.room.phase, 'answering');
  assert.equal(errors(), 0);
  assert.equal(host.meta().undo.id, id, 'genegeerd wist niets');
  await r.send({ t: 'next' });
  assert.equal(host.last('error').code, 'phase', 'oude app: zoals altijd');
  await reveal(r);
  await r.send({ t: 'reveal' });
  assert.equal(host.last('error').code, 'phase');
  await r.send({ t: 'next' });
  assert.equal(hub.state.room.game.round, 3);
});

test('server: next op een bingostop, continue en finish gaan terug naar de bingostop', async () => {
  const env = setup();
  const r = await room(env);
  const { host, players: [a], hub } = r;
  await bingoStop(env, r);
  const stop = hub.state.room;
  await r.send({ t: 'next', round: 1 });
  assert.equal(host.last('error'), null, 'een tweede Volgend op de stop: stil');
  for (const [m, what] of [[{ t: 'continue', win: 'line2', round: 1 }, 'continue'], [{ t: 'finish', round: 1 }, 'finish']]) {
    await r.send(m);
    assert.equal(host.meta().undo.what, what);
    assert.equal(host.meta().undo.phase, 'revealed');
    await r.back();
    assert.ok(G.inBingoStop(hub.state.room));
    assert.equal(a.view().game.disco.bingo.winners[0].name, 'Anouk');
    assert.equal(hub.state.room.game.disco.win, 'line1');
    assert.deepEqual(hub.state.room.game.disco.stages, stop.game.disco.stages);
  }
  // again: from the winner screen back to the results
  await r.send({ t: 'finish' });
  await r.begin();
  assert.equal(host.meta().undo.what, 'again');
  assert.equal(host.meta().undo.phase, 'won');
  const played = hub.undo.played;
  await r.back();
  assert.equal(a.view().phase, 'won');
  assert.deepEqual(hub.state.played, played);
  // from the winner screen to the lobby and back to the prizes
  await r.send({ t: 'lobby' });
  assert.equal(host.meta().undo.what, 'lobby');
  assert.equal(host.meta().undo.phase, 'won');
  await r.back();
  assert.equal(a.view().phase, 'won');
  assert.ok(a.view().game.disco.awards);
  // a `next` that ends on a bingo stop (the automatic chip) can be taken back too
  const env2 = setup();
  const r2 = await room(env2);
  await bingoStop(env2, r2);
  const g = r2.hub.state.room.game;
  r2.hub.state.room = G.stampSquare({ ...r2.hub.state.room, game: { ...g, roundWinners: [] } }, 'playerA1', null);
  r2.players[0].conn.closed(); // away: only then the app still lays the chip itself
  await r2.send({ t: 'next', round: 1 });
  assert.ok(G.inBingoStop(r2.hub.state.room));
  assert.equal(r2.host.meta().undo.what, 'next');
  await r2.back();
  assert.ok(!G.inBingoStop(r2.hub.state.room));
  assert.equal(r2.hub.state.room.game.disco.choices.playerA1, undefined);
});

test('server: stoppen midden in een vraag en terug (disco): antwoorden terug, geen oude aftelling', async () => {
  const env = setup();
  const r = await room(env);
  const { host, players: [a, b], hub } = r;
  env.advance(5000);
  await r.send({ t: 'answer', round: 1, answer: { pass: true } }, a);
  await r.send({ t: 'lobby' });
  assert.equal(host.meta().undo.what, 'lobby');
  const id = host.meta().undo.id;
  await r.send({ t: 'lobby' });
  assert.equal(host.meta().undo.id, id, 'een tweede tik houdt de weg terug');
  await r.back();
  assert.equal(b.view().phase, 'answering');
  assert.deepEqual(a.view().game.answer, { pass: true });
  assert.equal(hub.state.room.game.disco.autoAt, null);
});

test('server: stoppen midden in een quizvraag en terug: de vraag begint opnieuw', async () => {
  const env = setup();
  const r = await room(env, { settings: { game: 'quiz', questions: 10, think: 20 } });
  const { players: [a], hub } = r;
  await r.send({ t: 'playing', round: 1 });
  await r.send({ t: 'answer', round: 1, answer: { choice: 0 } }, a);
  await r.send({ t: 'lobby' });
  env.advance(3000);
  await r.back();
  const g = hub.state.room.game;
  assert.equal(hub.state.room.phase, 'answering');
  assert.equal(g.quiz.startedAt, null);
  assert.equal(g.quiz.openedAt, env.now());
  assert.deepEqual(g.answers, {});
  // after the reveal "Wacht" means nothing in a quiz, and no error
  await reveal(r);
  await r.send({ t: 'hold', round: 1 });
  assert.equal(r.host.all('error').length, 0);
});

test('server: Automodus springt na teruggaan niet door; hold na de onthulling; een next vlak na de automatische is genegeerd', async () => {
  const env = setup();
  const r = await room(env, { settings: { autoPlay: true } });
  const { host, players: [a], hub } = r;
  await reveal(r);
  env.advance(AUTO_NEXT_MS);
  hub.tick();
  await flush();
  assert.equal(hub.state.room.game.round, 2, 'vanzelf');
  assert.equal(host.meta().undo.what, 'next');
  await r.send({ t: 'next', round: 1 });
  assert.equal(hub.state.room.game.round, 2);
  assert.equal(host.all('error').length, 0);
  await r.back();
  assert.equal(a.view().phase, 'revealed');
  assert.equal(a.view().game.disco.nextHeld, true);
  assert.equal(a.view().game.disco.nextAt, null);
  env.advance(9000);
  hub.tick();
  await flush();
  assert.equal(hub.state.room.game.round, 1, 'wacht op de spelleider');
  await r.send({ t: 'next', round: 1 });
  assert.equal(hub.state.room.game.round, 2);
  // "Wacht" during the countdown to the next song keeps the way back
  await reveal(r);
  assert.ok(a.view().game.disco.nextAt);
  await r.send({ t: 'hold', round: 2 });
  assert.equal(a.view().game.disco.nextAt, null);
  assert.equal(a.view().game.disco.nextHeld, true);
  env.advance(9000);
  hub.tick();
  await flush();
  assert.equal(hub.state.room.game.round, 2);
});

test('server: wat de weg terug wist en wat niet', async () => {
  const env = setup();
  const r = await room(env);
  const { code, host, players: [a], hub } = r;
  const id = host.meta().undo.id;
  await r.send({ t: 'answer', round: 1, answer: { pass: true } }, a);
  await r.send({ t: 'playing', round: 1 });
  await r.send({ t: 'hold', round: 1 });
  await r.send({ t: 'settings', patch: { autoPlay: false, autoReveal: false } });
  const a2 = connect(env.core, code);
  await r.send({ t: 'hello', v: V, code, id: 'playerA1', token: a.last('welcome').token }, a2);
  assert.equal(host.meta().undo.id, id, 'antwoorden, hold, live settings en een reconnect wissen niets');
  // a refused message puts the way back where it was
  hub.renderAll = () => { throw new Error('kapot'); };
  const log = console.error;
  console.error = () => {};
  await r.send({ t: 'reveal' });
  console.error = log;
  delete hub.renderAll;
  assert.equal(hub.undo.id, id);
  await reveal(r);
  assert.equal(host.meta().undo, null, 'onthuld');
  // the automatic reveal and the quiz clock
  await r.send({ t: 'next' });
  await r.send({ t: 'settings', patch: { autoReveal: true } });
  env.advance(5000);
  for (const p of [a2, r.players[1]]) await r.send({ t: 'answer', round: 2, answer: { pass: true } }, p);
  assert.ok(host.meta().undo);
  env.advance(4000);
  hub.tick();
  await flush();
  assert.equal(hub.state.room.phase, 'revealed');
  assert.equal(host.meta().undo, null);
  const q = await room(setup(), { settings: { game: 'quiz', questions: 10, think: 20 } });
  assert.ok(q.host.meta().undo);
  await q.send({ t: 'playing', round: 1 });
  for (const p of q.players) await q.send({ t: 'answer', round: 1, answer: { choice: 0 } }, p);
  assert.equal(q.host.meta().undo, null);
  // removing somebody, and settings in the lobby
  const m = await room(setup());
  await m.send({ t: 'remove', pid: 'playerB1' });
  assert.equal(m.host.meta().undo, null);
  await m.send({ t: 'lobby' });
  await m.send({ t: 'settings', patch: { music: 'deck' } });
  assert.ok(m.host.meta().undo, 'dezelfde waarde nog eens');
  await m.send({ t: 'settings', patch: { win: 'full' } });
  assert.equal(m.host.meta().undo, null);
});

test('server: wat uit de mix is gehaald komt niet terug; na hibernation kan het niet meer', async () => {
  const env = setup();
  const r = await room(env);
  const { code, host, players: [a], hub } = r;
  await reveal(r);
  await r.send({ t: 'next' });
  await r.send({ t: 'mix-add', tracks: [{ spotifyId: 'A'.repeat(22), title: 'T', artist: 'A', year: 1980 }] }, a);
  assert.ok(host.meta().undo);
  await r.send({ t: 'mix-clear' }, a);
  assert.equal(hub.undo, null);
  await reveal(r);
  await r.send({ t: 'next' });
  const id = host.meta().undo.id;
  const sent = [];
  const conns = [...hub.conns].map(([connId, c]) => ({ connId, mid: c.mid, screen: c.screen, lastSeen: env.now() }));
  const fresh = new RoomHub(code, { now: env.now, send: (connId, text) => sent.push(JSON.parse(text)) });
  fresh.load(JSON.parse(JSON.stringify(hub.snapshot())), conns);
  fresh.message(conns.find((c) => c.mid === 'owner01').connId, JSON.stringify({ t: 'undo', id }));
  assert.equal(sent.find((m) => m.t === 'error').code, 'undo');
  assert.equal(fresh.state.room.game.round, 3);
});

// ---------- the sessions, against a real Node server ----------
test('sessies: undoInfo en undo bij de spelleider, round gaat mee, de speler krijgt de melding', async () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
  };
  globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
  const S = await import('../../app/js/multi/server-session.js');
  const until = async (fn, what) => {
    const t0 = Date.now();
    while (!fn()) {
      if (Date.now() - t0 > 10000) throw new Error(`wacht te lang op ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const srv = await startNodeServer({ port: 0, host: '127.0.0.1', quiet: true });
  storage.set(S.SERVER_OVERRIDE_KEY, JSON.stringify(`http://127.0.0.1:${srv.port}`));
  storage.set('timetunesr.multiSettings.v1', JSON.stringify({ game: 'disco', cats: CATS }));
  const host = S.createServerHostSession();
  let p;
  try {
    host.create({});
    await until(() => host.room && host.online, 'kamer');
    assert.equal(host.supports('undo'), true);
    assert.equal(host.undoInfo(), null);
    p = S.createServerClientSession({ code: host.code, name: 'Anouk' });
    p.start();
    await until(() => host.room.players.length === 1, 'speler');
    host.start(cards);
    await until(() => host.undoInfo()?.what === 'start', 'gestart');
    p.answer({ pass: true });
    host.reveal();
    await until(() => p.view.phase === 'revealed' && host.room.phase === 'revealed', 'onthuld');
    assert.equal(host.undoInfo(), null);
    host.next();
    host.next();
    await until(() => p.view.game.round === 2 && host.undoInfo()?.what === 'next', 'ronde 2');
    assert.equal(host.takeNotice(), null);
    p.takeNotice();
    host.undo();
    await until(() => p.view.phase === 'revealed' && p.view.game.round === 1, 'terug');
    assert.deepEqual(p.takeNotice(), { message: 'De spelleider ging een stap terug.', kind: 'info' });
    assert.equal(host.undoInfo(), null);
  } finally {
    p?.destroy();
    host.destroy();
    await srv.close();
  }
});
