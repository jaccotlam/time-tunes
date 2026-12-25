// "Opvallende activiteit" (server/watch.mjs): every limit, what counts and what never does,
// notices, undo and flipped verdicts, lost or double messages, hibernation, and that only the
// leading phone ever receives it. Fake sockets and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomServer } from '../../server/core.mjs';
import { RoomHub } from '../../server/room.mjs';
import * as W from '../../server/watch.mjs';
import { SERVER_PROTOCOL_VERSION, cardsForServer, LEADER_TYPES } from '../../app/js/multi/server-protocol.js';

const V = SERVER_PROTOCOL_VERSION;
const ORIGIN = 'http://localhost:8080';
const flush = () => new Promise((r) => setTimeout(r, 15));
const YEARS = Array.from({ length: 60 }, (_, i) => 1961 + i).filter((y) => y % 10 !== 0 && y % 10 !== 9);
const cards = YEARS.slice(0, 36).map((year, i) => ({ id: `c${String(i + 1).padStart(3, '0')}`, year, title: `Titel ${i + 1}`, artist: `Artiest ${i + 1}`, itunesId: 500 + i }));

const http = (core, method, path, body) => core.http({ method, path, origin: ORIGIN, ip: '10.0.0.1', body: body == null ? '' : JSON.stringify(body) });
function connect(core, code) {
  const up = core.upgrade({ path: `/rooms/${code}/ws`, origin: ORIGIN, ip: '10.0.0.2' });
  const p = { msgs: [] };
  p.conn = up.attach({ send: (text) => { if (text !== 'pong') p.msgs.push(JSON.parse(text)); }, close: () => {} });
  p.send = (m) => p.conn.message(JSON.stringify(m));
  p.last = (t = 'state') => [...p.msgs].reverse().find((m) => m.t === t) || null;
  p.view = () => p.last().view;
  return p;
}

/** A room with Anouk and Bram, a game started (Discobingo with typed years unless said otherwise). */
async function setup({ game = 'disco', hostPlays = false, settings = {}, start = true } = {}) {
  let t = 9_000_000;
  const core = createRoomServer({ now: () => t });
  const advance = (ms) => { t += ms; };
  const { code, token } = http(core, 'POST', '/rooms', { v: V, id: 'owner01', name: 'Ilse', hostPlays, settings: { game, cats: ['exact', 'year'], autoReveal: false, win: 'full', goal: 30, size: 5, ...settings } }).body;
  const join = async (id, name, extra = {}) => {
    const p = connect(core, code);
    p.send({ t: 'hello', v: V, code, id, name, ...extra });
    await flush();
    p.token = extra.token || p.last('welcome')?.token;
    p.id = id;
    return p;
  };
  const host = await join('owner01', 'Ilse', { token });
  const a = await join('playerA1', 'Anouk');
  const b = await join('playerB1', 'Bram');
  const hub = core.rooms.get(code);
  const k = { core, code, token, host, a, b, hub, advance, join, now: () => t };
  k.watch = () => k.host.last().lead?.watch || null;
  k.of = (id) => k.watch()?.players.find((p) => p.id === id) || null;
  k.count = (id = 'playerB1') => k.of(id)?.rounds.length || 0;
  k.start = async () => { k.host.send({ t: 'start', cards: cardsForServer(cards), seed: 7 }); await flush(); };
  k.reveal = async () => { k.host.send({ t: 'reveal' }); await flush(); };
  k.next = async () => { k.host.send({ t: 'next' }); await flush(); };
  if (start) await k.start();
  return k;
}

const room = (k) => k.hub.state.room;
const song = (k) => room(k).game.songs[room(k).game.current];
function answerOf(k, how, p) {
  const g = room(k).game;
  if (g.kind === 'quiz') return { choice: how === 'right' ? g.quiz.q.answer : (g.quiz.q.answer + 1) % 4 };
  if (how === 'pass') return { pass: true };
  if (g.kind === 'disco') return { guess: how === 'right' ? song(k).year : 1900 };
  const years = g.per[p.id].timeline.map((id) => g.songs[id].year);
  const slot = years.filter((y) => y < song(k).year).length;
  return { slot: how === 'right' ? slot : slot === 0 ? years.length : 0 };
}
const send = (k, p, how = 'right') => p.send({ t: 'answer', round: room(k).game.round, answer: answerOf(k, how, p) });
const hide = (p) => p.send({ t: 'app', hidden: true });
const show = (p) => p.send({ t: 'app', hidden: false });
/** The phones ping every 10 s: without it a long wait would look like silence. */
const wait = (k, ms, quiet = []) => {
  for (let left = ms; left > 0; left -= 10000) {
    k.advance(Math.min(left, 10000));
    for (const p of [k.host, k.a, k.b]) if (!quiet.includes(p)) p.conn.message('ping');
  }
};
/** One absence of a player in the running round, then the answer. */
async function trick(k, p, { before = 5000, away = 8000, after = 3000, how = 'right' } = {}) {
  wait(k, before);
  hide(p);
  wait(k, away, [p]);
  show(p);
  wait(k, after);
  send(k, p, how);
  await flush();
}
/** A whole round in which Bram does it (and Anouk just answers). */
async function round(k, opts) {
  send(k, k.a);
  await trick(k, k.b, opts);
  await k.reveal();
}

async function once(opts) {
  const k = await setup();
  await trick(k, k.b, opts);
  await k.reveal();
  return k.count();
}

test('grenzen: 3,9 s weg niet, 4 s wel, 90 s wel, langer niet', async () => {
  assert.equal(await once({ away: 3900 }), 0);
  assert.equal(await once({ away: 4000 }), 1);
  assert.equal(await once({ away: 90000 }), 1);
  assert.equal(await once({ away: 90001 }), 0);
});

test('grenzen: het eerste antwoord binnen 12 s na terugkomst', async () => {
  assert.equal(await once({ after: 12000 }), 1);
  assert.equal(await once({ after: 12001 }), 0);
});

test('fout antwoord en "Weet ik niet" tellen nooit', async () => {
  assert.equal(await once({ how: 'wrong' }), 0);
  assert.equal(await once({ how: 'pass' }), 0);
});

test('al weg voor het nummer te horen was (bal nog niet geland): telt niet', async () => {
  // the ball lands 4 s after the start of the round
  assert.equal(await once({ before: 3999, away: 10000 }), 0);
  assert.equal(await once({ before: 4000, away: 10000 }), 1);
});

test('pas weg na het eigen antwoord: telt niet, ook niet na intrekken en opnieuw antwoorden', async () => {
  const k = await setup();
  wait(k, 5000);
  send(k, k.b, 'wrong');
  k.b.send({ t: 'withdraw' });
  await trick(k, k.b, { before: 1000 });
  await k.reveal();
  assert.equal(k.count(), 0);
});

test('twee keer weg in een ronde is een voorval; dubbele berichten veranderen niets', async () => {
  const k = await setup();
  wait(k, 5000);
  hide(k.b); wait(k, 2000, [k.b]); hide(k.b); wait(k, 3000, [k.b]); show(k.b); show(k.b);
  wait(k, 1000);
  await trick(k, k.b, { before: 0, away: 6000, after: 2000 });
  await k.reveal();
  assert.deepEqual(k.of('playerB1').rounds, [{ round: 1, away: 6, after: 2 }]);
  // a short blip after the absence that counts does not replace it
  await k.next();
  wait(k, 5000);
  hide(k.b); wait(k, 7000, [k.b]); show(k.b); hide(k.b); wait(k, 1000, [k.b]); show(k.b);
  send(k, k.b);
  await k.reveal();
  assert.deepEqual(k.of('playerB1').rounds[1], { round: 2, away: 7, after: 1 });
});

test('melding vanaf 2 keer in een potje, daarna weer na elke 2 extra; uitzetten per speler', async () => {
  const k = await setup();
  await round(k);
  assert.equal(k.of('playerB1').due, false, 'een keer: nog niets');
  await k.next(); await round(k);
  assert.equal(k.of('playerB1').due, true);
  assert.equal(k.of('playerA1'), null);
  k.host.send({ t: 'watch', seen: { playerB1: 2 } });
  await flush();
  assert.equal(k.of('playerB1').due, false, 'gelezen');
  await k.next(); await round(k);
  assert.equal(k.of('playerB1').due, false, 'derde keer: nog niet');
  await k.next(); await round(k);
  assert.equal(k.of('playerB1').due, true, 'vierde keer: weer');
  k.host.send({ t: 'watch', pid: 'playerB1', mute: true });
  await flush();
  assert.deepEqual([k.of('playerB1').due, k.of('playerB1').muted, k.count()], [false, true, 4], 'uit: wel in het overzicht');
  k.host.send({ t: 'watch', pid: 'playerB1', mute: false });
  await flush();
  assert.equal(k.of('playerB1').due, true);
});

test('een omgedraaid oordeel telt volgens het eindoordeel', async () => {
  const k = await setup();
  await round(k, { how: 'wrong' });
  assert.equal(k.count(), 0);
  k.host.send({ t: 'judge', pid: 'playerB1', ok: true });
  await flush();
  assert.equal(k.count(), 1, 'alsnog goed gerekend');
  k.host.send({ t: 'override', pid: 'playerB1' });
  await flush();
  assert.equal(k.count(), 0, 'toch fout');
});

test('twijfelgeval: telt pas als het goed gerekend is', async () => {
  const k = await setup({ settings: { cats: ['artist', 'title'] } });
  wait(k, 5000);
  hide(k.b); wait(k, 8000, [k.b]); show(k.b);
  const real = song(k)[room(k).game.disco.cat];
  k.b.send({ t: 'answer', round: 1, answer: { text: real.split(' ')[0] } });
  await flush();
  await k.reveal();
  assert.equal(room(k).game.results.playerB1.verdict, 'doubt');
  assert.equal(k.count(), 0);
  k.host.send({ t: 'judge', pid: 'playerB1', ok: true });
  await flush();
  assert.equal(k.count(), 1);
});

test('"Terug" telt niet dubbel', async () => {
  const k = await setup();
  await round(k);
  await k.next();
  await trick(k, k.b, { before: 4000, away: 4000, after: 500 }); // within the time "Terug" is offered
  assert.equal(k.count(), 1, 'ronde 2 is nog niet onthuld');
  k.host.send({ t: 'undo', id: k.host.last().meta.undo.id });
  await flush();
  assert.equal(room(k).game.round, 1);
  assert.equal(k.count(), 1);
  await k.next();
  send(k, k.b);
  await k.reveal();
  assert.equal(k.count(), 1, 'de teruggedraaide ronde telt niet mee');
});

test('"Terug" uit de lobby brengt het logboek van het potje terug', async () => {
  const k = await setup();
  await round(k);
  k.host.send({ t: 'lobby' });
  await flush();
  assert.equal(k.hub.state.watch, undefined, 'in de lobby is niets bewaard');
  k.host.send({ t: 'undo', id: k.host.last().meta.undo.id });
  await flush();
  assert.equal(k.count(), 1);
});

test('de spelleider zelf telt nooit', async () => {
  const k = await setup({ hostPlays: true });
  await trick(k, k.host);
  await k.reveal();
  assert.equal(k.watch(), null);
  assert.deepEqual(k.hub.state.watch.log, {});
});

test('een nieuw potje begint op nul', async () => {
  const k = await setup();
  await round(k);
  k.host.send({ t: 'lobby' });
  await flush();
  assert.equal(k.watch(), null);
  await k.start();
  assert.equal(k.watch(), null);
  await round(k);
  assert.equal(k.count(), 1);
});

test('zichtbaar-bericht ontbreekt: het antwoord zelf is de terugkomst', async () => {
  const k = await setup();
  wait(k, 5000);
  hide(k.b); wait(k, 8000, [k.b]);
  send(k, k.b);
  await flush(); await k.reveal();
  assert.deepEqual(k.of('playerB1').rounds, [{ round: 1, away: 8, after: 0 }]);
});

test('geen verborgen-bericht: verbinding weg en opnieuw hello', async () => {
  const k = await setup();
  wait(k, 5000);
  k.b.conn.closed();
  k.advance(8000);
  k.b = await k.join('playerB1', 'Bram', { token: k.b.token });
  send(k, k.b);
  await flush(); await k.reveal();
  assert.deepEqual(k.of('playerB1').rounds, [{ round: 1, away: 8, after: 0 }]);
});

test('iOS: eerst verborgen, later pas de verbinding weg; het eerste moment telt', async () => {
  const k = await setup();
  wait(k, 5000);
  hide(k.b); wait(k, 6000, [k.b]);
  k.b.conn.closed();
  wait(k, 4000, [k.b]);
  k.b = await k.join('playerB1', 'Bram', { token: k.b.token });
  send(k, k.b);
  await flush(); await k.reveal();
  assert.equal(k.of('playerB1').rounds[0].away, 10);
});

test('slapende telefoon zonder enig bericht: stilte telt, bij zichtbaar en bij een nieuwe verbinding', async () => {
  for (const reconnect of [false, true]) {
    const k = await setup();
    wait(k, 5000);
    k.b.conn.message('ping');
    wait(k, 20000, [k.b]);
    if (reconnect) k.b = await k.join('playerB1', 'Bram', { token: k.b.token });
    else show(k.b);
    send(k, k.b);
    await flush(); await k.reveal();
    assert.equal(k.of('playerB1')?.rounds[0].away, 20, reconnect ? 'nieuwe verbinding' : 'zichtbaar');
  }
});

test('dode verbinding die de server zelf opruimt: weg sinds het laatste levensteken', async () => {
  const k = await setup();
  wait(k, 5000);
  k.b.conn.message('ping');
  wait(k, 30000, [k.b]);
  k.hub.tick();
  assert.equal(k.hub.state.gone.playerB1.since, k.now() - 30000);
});

test('verbinden vanaf de achtergrond (hello hidden) is nog niet terug', async () => {
  const k = await setup();
  wait(k, 5000);
  k.b.conn.closed();
  wait(k, 3000, [k.b]);
  k.b = await k.join('playerB1', 'Bram', { token: k.b.token, hidden: true });
  wait(k, 3000);
  show(k.b);
  send(k, k.b);
  await flush(); await k.reveal();
  assert.equal(k.of('playerB1').rounds[0].away, 6);
});

test('hibernation: weg-zijn en het logboek overleven; oude kamers laden gewoon', async () => {
  const k = await setup();
  await round(k);
  await k.next();
  wait(k, 5000);
  hide(k.b);
  const reload = (edit) => {
    const state = JSON.parse(JSON.stringify(k.hub.state));
    edit?.(state);
    const hub = new RoomHub(k.code, { now: k.now });
    hub.load(state, [...k.hub.conns].map(([connId, c]) => ({ connId, mid: c.mid, lastSeen: k.now() })));
    return hub;
  };
  const hub = reload();
  const idOf = [...hub.conns].find(([, c]) => c.mid === 'playerB1')[0];
  k.advance(8000);
  hub.message(idOf, JSON.stringify({ t: 'app', hidden: false }));
  hub.message(idOf, JSON.stringify({ t: 'answer', round: 2, answer: { guess: hub.state.room.game.songs[hub.state.room.game.current].year } }));
  hub.message([...hub.conns].find(([, c]) => c.mid === 'owner01')[0], JSON.stringify({ t: 'reveal' }));
  assert.equal(W.report(hub.state).players[0].rounds.length, 2);
  const old = reload((s) => { delete s.gone; delete s.watch; });
  assert.deepEqual(old.state.gone, {});
  assert.equal(W.report(old.state), null);
  const broken = reload((s) => { s.watch = { game: 1 }; s.gone = 'x'; });
  assert.equal(broken.state.watch, undefined);
});

test('Quiz: pas vanaf de start van de klok', async () => {
  for (const [late, expected] of [[false, 0], [true, 1]]) {
    const k = await setup({ game: 'quiz', settings: { think: 30, qtype: 'year', questions: 5 } });
    if (late) { wait(k, 1000); k.host.send({ t: 'playing', round: 1 }); wait(k, 1000); hide(k.b); } else { wait(k, 1000); hide(k.b); wait(k, 1000, [k.b]); k.host.send({ t: 'playing', round: 1 }); }
    wait(k, 8000, [k.b]);
    show(k.b);
    send(k, k.b);
    await flush();
    await k.reveal();
    assert.equal(k.count(), expected);
  }
});

test('Tijdlijn en Bingo: vanaf het begin van de ronde', async () => {
  for (const game of ['timeline', 'bingo']) {
    const k = await setup({ game });
    wait(k, 100);
    hide(k.b); wait(k, 8000, [k.b]); show(k.b);
    const g = room(k).game;
    if (game === 'bingo') {
      const open = g.per.playerB1.marks.findIndex((m) => m == null);
      k.b.send({ t: 'answer', round: 1, answer: { slot: open } });
    } else send(k, k.b);
    await flush();
    await k.reveal();
    const right = !!room(k).game.results.playerB1.correct;
    assert.equal(k.count(), right ? 1 : 0, game);
    if (game === 'timeline') assert.ok(right);
  }
});

test('niemand anders dan de leider krijgt het: spelers, groot scherm, eigenaar die niet leidt, reservekopie', async () => {
  const k = await setup();
  const screen = connect(k.core, k.code);
  screen.send({ t: 'hello', v: V, code: k.code, screen: true });
  await flush();
  await trick(k, k.b);
  assert.equal(k.watch(), null, 'tijdens de vraag weet ook de leider niets');
  await k.reveal();
  await k.next();
  await round(k);
  assert.equal(k.of('playerB1').due, true);
  const clean = (p, who) => {
    for (const m of p.msgs) assert.doesNotMatch(JSON.stringify(m), /"(watch|gone|due|muted|away|rounds":\[\{)"?:/, who);
  };
  clean(k.a, 'speler');
  clean(k.b, 'de speler zelf');
  clean(screen, 'groot scherm');
  const backups = k.host.msgs.filter((m) => m.t === 'backup');
  assert.ok(backups.length, 'er is een reservekopie');
  for (const m of backups) assert.doesNotMatch(JSON.stringify(m), /"(watch|gone|log)":/);
  assert.doesNotMatch(JSON.stringify(k.host.last().lead.spectator), /"(watch|due|muted)"/);
  for (const t of ['watch']) assert.ok(LEADER_TYPES.includes(t));
  k.a.send({ t: 'watch', pid: 'playerB1', mute: true });
  await flush();
  assert.equal(k.a.last('error').code, 'notleader');
  assert.equal(k.of('playerB1').muted, false);

  // the owner is away and a player takes over: now only that player gets it
  k.host.conn.closed();
  wait(k, 31000, [k.host]);
  k.a.send({ t: 'lead' });
  await flush();
  assert.equal(k.a.last().lead.watch.players[0].id, 'playerB1');
  const owner = await k.join('owner01', 'Ilse', { token: k.token });
  assert.ok(owner.last().lead, 'de eigenaar houdt zijn overzicht van de kamer');
  clean(owner, 'eigenaar die niet leidt');
});

test('een verwijderde speler verdwijnt ook uit het logboek', async () => {
  const k = await setup();
  await round(k);
  k.host.send({ t: 'remove', pid: 'playerB1' });
  await flush();
  assert.equal(k.hub.state.watch.log.playerB1, undefined);
  assert.equal(k.watch(), null);
});

test('health kondigt de toevoeging aan, de protocolversie blijft 6', () => {
  const core = createRoomServer({});
  assert.ok(http(core, 'GET', '/health').body.features.includes('watch'));
  assert.equal(V, 6);
});
