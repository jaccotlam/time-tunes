// Discobingo: who still has a square to choose when the next song starts keeps choosing
// (`disco.late`), and who only has a joker left chooses to use or keep it (`disco.keep`).
// The game machine, the views, "Terug" and the room server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoom, addPlayer, removePlayer, startGame, submitAnswer, withdrawAnswer, reveal, judgeResult, nextRound, continueGame,
  finishGame, inBingoStop, stampSquare, choosableSquares, jokerSquares, stillChoosing, undecided, lateOf, lateChoices,
  lateStamp, jokerOnly, keepJoker, isValidRoom, GameError,
} from '../../app/js/multi/game.js';
import { viewFor } from '../../app/js/multi/protocol.js';
import { makeUndo, applyUndo } from '../../app/js/multi/undo.js';
import { createRoomServer } from '../../server/core.mjs';
import { SERVER_PROTOCOL_VERSION, cardsForServer } from '../../app/js/multi/server-protocol.js';
import { CENTER, LINES, AUTO_REVEAL_MS, AUTO_NEXT_MS, nextGoals } from '../../app/js/multi/disco.js';
import { JOKER_CAP, PASS_GIFT_EVERY } from '../../app/js/multi/party.js';
import { seededRandom } from '../../app/js/logic.js';

const CATS = ['exact', 'artist', 'year', 'title'];
const cards = Array.from({ length: 40 }, (_, i) => ({
  id: `s${String(i + 1).padStart(2, '0')}`, year: 1964 + i, title: `Geheime titel ${i + 1}`, artist: `Geheime artiest ${i + 1}`,
}));
const ALL = { p0: true, p1: true, p2: true };

function discoRoom(settings = {}, deck = cards, seed = 11) {
  let r = createRoom({ code: 'ABCD', settings: { game: 'disco', cats: CATS, win: 'full', ...settings } });
  ['Anouk', 'Bram', 'Cas'].forEach((n, i) => { r = addPlayer(r, { id: `p${i}`, name: n }); });
  return startGame(r, { cards: deck, seed, now: 1000 });
}
const song = (r) => r.game.songs[r.game.current];
function answerOf(r, kind) {
  if (kind === 'pass') return { pass: true };
  const s = song(r);
  const right = kind === 'right';
  switch (r.game.disco.cat) {
    case 'exact': return { guess: right ? s.year : s.year + 1 };
    case 'year': return { guess: right ? s.year : s.year + 7 };
    case 'artist': return { text: right ? s.artist : 'Iets totaal anders' };
    default: return { text: right ? s.title : 'Iets totaal anders' };
  }
}
/** Answers {pid: 'right'|'wrong'|'pass'} and the reveal. */
function play(r, plan) {
  for (const [pid, kind] of Object.entries(plan)) r = submitAnswer(r, pid, answerOf(r, kind), { now: 1 });
  return reveal(r, { now: 2 });
}
const setPer = (r, pid, patch) => ({ ...r, game: { ...r.game, per: { ...r.game.per, [pid]: { ...r.game.per[pid], ...patch } } } });
const next = (r, online = ALL) => nextRound(r, { now: 3, online });
const marksOf = (r, pid) => r.game.per[pid].marks;
const catSquares = (r, pid) => r.game.per[pid].card.map((k, i) => i).filter((i) => r.game.per[pid].card[i] === r.game.disco.cat);
const view = (r, pid, presence = ALL) => viewFor(r, pid, presence);
/** Round 1 revealed, Anouk right and not chosen yet. */
const revealedRight = () => play(discoRoom(), { p0: 'right', p1: 'wrong' });
/** Round 2 runs, Anouk still chooses for round 1. */
const lateRoom = () => next(revealedRight());
/** Round 1 revealed; Anouk right, her squares of the colour are all taken and she has a joker. */
function revealedJoker(extra = {}) {
  let r = discoRoom();
  const marks = marksOf(r, 'p0').slice();
  for (const i of catSquares(r, 'p0')) marks[i] = '*';
  r = setPer(r, 'p0', { marks, jokers: 1, ...extra });
  return play(r, { p0: 'right', p1: 'wrong' });
}
/** Anouk one square from a line, a square of this round's colour; returns [room, square]. */
function nearLine(r, pid = 'p0') {
  const { card } = r.game.per[pid];
  const line = LINES.find((l) => l.some((i) => card[i] === r.game.disco.cat));
  const sq = line.find((i) => card[i] === r.game.disco.cat);
  const marks = marksOf(r, pid).map((m, i) => (line.includes(i) && i !== sq ? '*' : m));
  return [setPer(r, pid, { marks }), sq];
}
const code = (c) => (e) => e instanceof GameError && e.code === c;

test('online: wie nog kiest houdt de keuze, legt later het fiche van toen en doet daarna mee', () => {
  const before = revealedRight();
  let r = next(before);
  assert.equal(r.phase, 'answering');
  assert.equal(r.game.round, 2);
  assert.deepEqual(marksOf(r, 'p0'), before.game.per.p0.marks, 'niets automatisch');
  assert.deepEqual(lateOf(r.game, 'p0'), { round: 1, spunAt: 1000, song: before.game.current, cat: before.game.disco.cat, gift: false, at: null, joker: false });
  assert.ok(isValidRoom(r));
  const v = view(r, 'p0').game.disco;
  assert.deepEqual(v.late.choosable, choosableSquares(before.game, 'p0'));
  assert.deepEqual(v.late.jokerSquares, []);
  assert.equal(v.late.round, 1);
  assert.equal(v.late.song, undefined);
  assert.deepEqual(v.lateIds, ['p0']);
  assert.equal(view(r, 'p1').game.disco.late, null);
  assert.deepEqual(view(r, 'p1').game.disco.lateIds, ['p0']);
  const sq = v.late.choosable[0];
  r = lateStamp(r, 'p0', sq);
  assert.equal(marksOf(r, 'p0')[sq], before.game.current);
  assert.equal(view(r, 'p0').game.disco.late, null);
  assert.deepEqual(view(r, 'p0').game.disco.lateIds, []);
  r = play(r, { p0: 'right' });
  assert.equal(r.game.results.p0.busy, undefined);
  r = stampSquare(r, 'p0', choosableSquares(r.game, 'p0')[0]);
  r = next(r);
  assert.deepEqual(r.game.disco.late, {}, 'een gekozen keuze vervalt bij de volgende ronde');
  assert.equal(marksOf(r, 'p0')[sq], before.game.current);
});

test('offline krijgt automatisch een fiche; zonder `online` blijft alles automatisch', () => {
  const before = revealedRight();
  for (const r of [next(before, { p1: true }), nextRound(before, { now: 3 }), nextRound(before, { now: 3, online: null })]) {
    assert.equal(marksOf(r, 'p0').filter((m) => m === before.game.current).length, 1);
    assert.deepEqual(r.game.disco.late, {});
  }
  // an open choice of who has gone offline meanwhile
  const gone = play(lateRoom(), {});
  const r = next(gone, { p1: true });
  assert.equal(marksOf(r, 'p0').filter((m) => m === before.game.current).length, 1);
  assert.deepEqual(r.game.disco.late, {});
});

test('troostvakje: later ook elk open vakje, een joker hoort daar niet bij', () => {
  let r = setPer(discoRoom(), 'p0', { passes: PASS_GIFT_EVERY - 1, jokers: 1 });
  r = next(play(r, { p0: 'pass' }));
  assert.equal(lateOf(r.game, 'p0').gift, true);
  const { choosable, jokerSquares: other } = lateChoices(r.game, 'p0');
  assert.equal(choosable.length, 24);
  assert.deepEqual(other, []);
  assert.throws(() => lateStamp(r, 'p0', CENTER, { joker: true }), /Kies een open vakje\./);
  const n = lateStamp(r, 'p0', choosable.at(-1), { joker: true });
  assert.equal(n.game.per.p0.jokers, 1);
});

test('joker: later op een andere kleur, hij gaat eraf; zonder joker niet', () => {
  let r = lateRoom();
  const late = lateOf(r.game, 'p0');
  const other = r.game.per.p0.card.findIndex((k, i) => k !== late.cat && i !== CENTER);
  assert.throws(() => lateStamp(r, 'p0', other), code('answer'));
  assert.throws(() => lateStamp(r, 'p0', other, { joker: true }), code('joker'));
  r = setPer(r, 'p0', { jokers: 1 });
  assert.ok(lateChoices(r.game, 'p0').jokerSquares.includes(other));
  const n = lateStamp(r, 'p0', other, { joker: true });
  assert.equal(n.game.per.p0.jokers, 0);
  assert.equal(n.game.per.p0.stats.jokersUsed, 1);
  assert.equal(n.game.disco.late.p0.joker, true);
  // after the reveal it goes into the snapshot, so a later verdict keeps it
  let s = play(setPer(lateRoom(), 'p0', { jokers: 1 }), { p1: 'right' });
  s = lateStamp(s, 'p0', lateChoices(s.game, 'p0').jokerSquares[0], { joker: true });
  assert.equal(s.game.per.p0.jokers, 0);
  assert.equal(s.game.prev.p0.jokers, 0);
  s = judgeResult(s, 'p1', false);
  assert.ok(marksOf(s, 'p0').includes(late.song));
});

test('kiezen is definitief', () => {
  let r = lateRoom();
  const [a, b] = lateChoices(r.game, 'p0').choosable;
  r = lateStamp(r, 'p0', a);
  assert.throws(() => lateStamp(r, 'p0', b), code('final'));
  assert.throws(() => lateStamp(r, 'p0', null), code('final'));
  assert.throws(() => lateStamp(lateRoom(), 'p1', a), code('final'));
  assert.throws(() => lateStamp(lateRoom(), 'p0', null), code('answer'));
});

test('bingo door een laat vakje: telt bij de onthulling en dan stopt het spel', () => {
  let r = discoRoom({ win: 'line1' });
  const [made, sq] = nearLine(r);
  r = next(play(made, { p0: 'right' }));
  r = lateStamp(r, 'p0', sq);
  assert.equal(r.phase, 'answering', 'tijdens de vraag loopt het door');
  assert.ok(isValidRoom(r));
  r = play(r, { p0: 'right' });
  assert.ok(inBingoStop(r));
  assert.deepEqual(r.game.roundWinners, ['p0']);
  assert.ok(r.game.winLines.p0.includes(sq));
  // this round's chip is still to be laid; after that it is final
  const at = choosableSquares(r.game, 'p0')[0];
  r = stampSquare(r, 'p0', at);
  assert.throws(() => stampSquare(r, 'p0', null), code('final'));
  r = continueGame(r, 'full', { now: 4, online: ALL });
  assert.equal(r.phase, 'answering');
  assert.equal(play(r, {}).game.roundWinners.length, 0, 'telt niet nog een keer');
});

test('bingo door een laat vakje na de onthulling: meteen een bingostop', () => {
  const [made, sq] = nearLine(discoRoom({ win: 'line1' }));
  let r = play(next(play(made, { p0: 'right' })), { p1: 'wrong' });
  assert.ok(!inBingoStop(r));
  r = lateStamp(r, 'p0', sq);
  assert.ok(inBingoStop(r));
  assert.equal(view(r, 'p1').game.disco.bingo.winners[0].id, 'p0');
  assert.equal(finishGame(r).game.winners[0], 'p0');
});

test('over twee rondes heen: onthullen terwijl iemand kiest geeft `busy` en de reeks blijft', () => {
  let r = next(play(setPer(discoRoom(), 'p0', { streak: 1 }), { p0: 'right' }));
  const first = lateOf(r.game, 'p0');
  r = play(r, { p1: 'right' });
  assert.equal(r.game.results.p0.busy, true);
  assert.equal(r.game.results.p0.none, true);
  assert.equal(r.game.per.p0.streak, 2);
  assert.equal(view(r, 'p0').game.reveal.mine.busy, true);
  assert.equal(view(r, 'p0').game.reveal.results.find((x) => x.id === 'p0').busy, true);
  assert.equal(view(r, 'p1').game.reveal.results.find((x) => x.id === 'p1').busy, false);
  const chip = view(r, 'p1').game.disco.chips.find((c) => c.id === 'p0');
  assert.deepEqual([chip.state, chip.late], ['choosing', true]);
  assert.equal(view(r, 'p1', {}).game.disco.chips.find((c) => c.id === 'p0').state, 'away');
  assert.deepEqual(view(r, 'p0').game.disco.late.round, 1);
  r = next(r);
  assert.equal(r.game.round, 3);
  assert.deepEqual(lateOf(r.game, 'p0'), first);
  assert.ok(lateOf(r.game, 'p1'), 'Bram kiest nu ook nog');
  assert.equal(r.game.per.p0.streak, 2);
});

test('antwoorden met een open keuze (oude app): eerst automatisch het beste vakje', () => {
  let r = lateRoom();
  const { song: id } = lateOf(r.game, 'p0');
  r = submitAnswer(r, 'p0', answerOf(r, 'right'));
  assert.ok(marksOf(r, 'p0').includes(id));
  assert.equal(r.game.disco.late.p0.auto, true);
  assert.ok(r.game.answers.p0);
  assert.ok(isValidRoom(r));
});

test('nummers op: iedereen automatisch, ook open keuzes', () => {
  let r = revealedRight();
  r = { ...r, game: { ...r.game, pile: [] } };
  const n = next(r);
  assert.equal(n.phase, 'won');
  assert.ok(marksOf(n, 'p0').includes(r.game.current));
  let l = play(lateRoom(), {});
  const id = lateOf(l.game, 'p0').song;
  l = { ...l, game: { ...l.game, pile: [] } };
  assert.ok(marksOf(next(l), 'p0').includes(id));
});

test('stoppen na bingo: open keuzes krijgen automatisch een fiche', () => {
  const [made, sq] = nearLine(discoRoom({ win: 'line1' }));
  let r = next(play(made, { p0: 'right' }));
  const { song: id } = lateOf(r.game, 'p0');
  const [made2, sq2] = nearLine(r, 'p1');
  r = stampSquare(play(made2, { p1: 'right' }), 'p1', sq2);
  assert.ok(inBingoStop(r));
  assert.ok(lateOf(r.game, 'p0'));
  const won = finishGame(r);
  assert.equal(marksOf(won, 'p0')[sq], id);
  assert.deepEqual(won.game.winners.slice().sort(), ['p0', 'p1']);
});

test('een speler verwijderen ruimt de keuze en het bewaren op; isValidRoom controleert beide', () => {
  const r = lateRoom();
  assert.deepEqual(removePlayer(r, 'p0').game.disco.late, {});
  assert.ok(isValidRoom(removePlayer(r, 'p0')));
  const k = keepJoker(revealedJoker(), 'p0');
  assert.deepEqual(removePlayer(k, 'p0').game.disco.keep, {});
  assert.ok(isValidRoom(k));
  const bad = (patch) => isValidRoom({ ...r, game: { ...r.game, disco: { ...r.game.disco, ...patch } } });
  const e = r.game.disco.late.p0;
  assert.ok(bad({ late: undefined, keep: undefined }));
  for (const late of [[], { x: e }, { p0: null }, { p0: { ...e, at: 25 } }, { p0: { ...e, song: 'nee' } }, { p0: { ...e, cat: 'nee' } }, { p0: { ...e, round: '1' } }, { p0: { ...e, gift: 1 } }]) {
    assert.equal(bad({ late }), false, JSON.stringify(late));
  }
  for (const keep of [[], { x: true }, { p0: 'ja' }]) assert.equal(bad({ keep }), false, JSON.stringify(keep));
});

test('Terug: een intussen gekozen vakje wordt opnieuw gelegd (ronde van toen)', () => {
  const before = revealedRight();
  let r = next(before);
  const sq = lateChoices(r.game, 'p0').choosable[1];
  r = lateStamp(r, 'p0', sq);
  const back = applyUndo(makeUndo(before, 'next', 100), r, 101);
  assert.equal(back.phase, 'revealed');
  assert.equal(back.game.disco.choices.p0, sq);
  assert.equal(marksOf(back, 'p0')[sq], before.game.current);
  // an automatic chip is not kept
  const auto = submitAnswer(next(before), 'p0', answerOf(next(before), 'right'));
  assert.equal(applyUndo(makeUndo(before, 'next', 100), auto, 101).game.disco.choices.p0, undefined);
});

test('Terug: een vakje dat toen al een open keuze was blijft liggen', () => {
  const before = play(lateRoom(), {});
  let r = next(before);
  const sq = lateChoices(r.game, 'p0').choosable[0];
  const { song: id } = lateOf(r.game, 'p0');
  r = lateStamp(r, 'p0', sq);
  const back = applyUndo(makeUndo(before, 'next', 100), r, 101);
  assert.equal(back.game.round, before.game.round);
  assert.equal(marksOf(back, 'p0')[sq], id);
  assert.equal(lateOf(back.game, 'p0'), null);
  assert.ok(isValidRoom(back));
});

test('alleen nog een joker: inzetten of bewaren na de onthulling', () => {
  const r = revealedJoker();
  assert.ok(jokerOnly(r.game, 'p0'));
  assert.deepEqual(stillChoosing(r.game), [], 'nooit automatisch een joker');
  assert.equal(view(r, 'p0').game.disco.canKeep, true);
  assert.equal(view(r, 'p1').game.disco.canKeep, false);
  assert.deepEqual(view(r, 'p1').game.disco.chips, [{ id: 'p0', name: 'Anouk', avatar: view(r, 'p1').game.disco.chips[0].avatar, state: 'choosing', online: true, joker: true }]);
  assert.deepEqual(view(r, 'p1', { p1: true }).game.disco.chips, []);
  const at = jokerSquares(r.game, 'p0')[0];
  const used = stampSquare(r, 'p0', at, { joker: true });
  assert.equal(used.game.per.p0.jokers, 0);
  assert.equal(jokerOnly(used.game, 'p0'), false);
  const kept = keepJoker(r, 'p0');
  assert.deepEqual(kept.game.disco.keep, { p0: true });
  assert.equal(view(kept, 'p0').game.disco.canKeep, false);
  assert.deepEqual(view(kept, 'p1').game.disco.chips, []);
  assert.equal(keepJoker(kept, 'p0'), kept);
  assert.equal(keepJoker(r, 'p1'), r, 'niets te bewaren');
  assert.deepEqual(next(kept).game.disco.late, {});
  // after keeping it may still be used
  const late = stampSquare(kept, 'p0', at, { joker: true });
  assert.deepEqual(late.game.disco.keep, {});
  assert.equal(late.game.per.p0.jokers, 0);
  assert.deepEqual(next(used).game.disco.keep, {});
});

test('alleen nog een joker en doorgaan: online als late keuze, inzetten of bewaren', () => {
  const r = next(revealedJoker());
  assert.equal(lateOf(r.game, 'p0').jokerOnly, true);
  assert.ok(isValidRoom(r));
  const v = view(r, 'p0').game.disco.late;
  assert.equal(v.jokerOnly, true);
  assert.deepEqual(v.choosable, []);
  assert.ok(v.jokerSquares.length);
  assert.throws(() => lateStamp(r, 'p0', v.jokerSquares[0]), code('answer'));
  const used = lateStamp(r, 'p0', v.jokerSquares[0], { joker: true });
  assert.equal(used.game.per.p0.jokers, 0);
  const revealed = play(r, {});
  assert.equal(view(revealed, 'p1').game.disco.chips.find((c) => c.id === 'p0').joker, true);
  assert.equal(view(revealed, 'p1', {}).game.disco.chips.some((c) => c.id === 'p0'), false);
  for (const x of [r, revealed]) {
    const kept = keepJoker(x, 'p0');
    assert.equal(lateOf(kept.game, 'p0'), null);
    assert.equal(kept.game.per.p0.jokers, 1);
  }
});

test('alleen nog een joker: offline, antwoord of einde spel legt niets en houdt de joker', () => {
  const before = revealedJoker();
  const same = (r) => { assert.equal(r.game.per.p0.jokers, 1); assert.deepEqual(marksOf(r, 'p0'), before.game.per.p0.marks); assert.equal(lateOf(r.game, 'p0'), null); };
  same(next(before, { p1: true }));
  same(nextRound(before, { now: 3 }));
  same(next({ ...before, game: { ...before.game, pile: [] } }));
  const r = next(before);
  same(submitAnswer(r, 'p0', answerOf(r, 'wrong')));
  same(next(play(r, {}), { p1: true }));
  const [made, sq] = nearLine(r, 'p1');
  const stop = stampSquare(play({ ...made, settings: made.settings, game: { ...made.game, disco: { ...made.game.disco, win: 'line1' } } }, { p1: 'right' }), 'p1', sq);
  assert.ok(inBingoStop(stop));
  same(finishGame(stop));
});

/* ---------- the room server ---------- */

const V = SERVER_PROTOCOL_VERSION;
const ORIGIN = 'http://localhost:8080';
const flush = () => new Promise((r) => setTimeout(r, 20));

async function serverRoom(settings = {}) {
  let t = 7_000_000;
  const core = createRoomServer({ now: () => t });
  const res = core.http({ method: 'POST', path: '/rooms', origin: ORIGIN, ip: '10.0.0.1', body: JSON.stringify({ v: V, id: 'owner01', name: 'Ilse', hostPlays: false, settings: { game: 'disco', cats: CATS, ...settings } }) });
  const { code: room, token } = res.body;
  const connect = (hello) => {
    const up = core.upgrade({ path: `/rooms/${room}/ws`, origin: ORIGIN, ip: '10.0.0.2' });
    const p = { msgs: [] };
    p.conn = up.attach({ send: (text) => { p.msgs.push(text === 'pong' ? 'pong' : JSON.parse(text)); }, close: () => {} });
    p.send = async (m) => { p.conn.message(JSON.stringify(m)); await flush(); };
    p.last = (type) => [...p.msgs].reverse().find((m) => m.t === type) || null;
    p.view = () => p.last('state').view;
    p.send({ t: 'hello', v: V, code: room, ...hello });
    return p;
  };
  const host = connect({ id: 'owner01', token });
  const players = [connect({ id: 'playerA1', name: 'Anouk' }), connect({ id: 'playerB1', name: 'Bram' })];
  await flush();
  await host.send({ t: 'start', cards: cardsForServer(cards), seed: 7 });
  const hub = core.rooms.get(room);
  /** Anouk answers right, Bram does not answer; the reveal. */
  const rightReveal = async () => {
    const g = hub.state.room.game;
    await players[0].send({ t: 'answer', round: g.round, answer: answerOf(hub.state.room, 'right') });
    await host.send({ t: 'reveal' });
  };
  const advance = async (ms) => { t += ms; for (const p of [host, ...players]) p.conn.message('ping'); hub.tick(); await flush(); };
  return { core, hub, host, players, rightReveal, advance };
}

test('server: een tik met de oude ronde na `next` telt, een dubbele tik wordt stil genegeerd', async () => {
  const { hub, host, players: [a], rightReveal } = await serverRoom();
  await rightReveal();
  const [sq, other] = a.view().game.disco.choosable;
  await host.send({ t: 'next' });
  assert.equal(a.view().game.disco.late.round, 1);
  await a.send({ t: 'stamp', round: 1, index: null });
  assert.ok(a.view().game.disco.late, 'index null: genegeerd');
  await a.send({ t: 'stamp', round: 1, index: sq });
  assert.equal(a.view().game.mine.stamped, 1);
  assert.equal(a.view().game.disco.late, null);
  await a.send({ t: 'stamp', round: 1, index: sq });
  await a.send({ t: 'stamp', round: 1, index: other });
  assert.equal(a.view().game.mine.stamped, 1);
  assert.equal(a.last('error'), null);
  assert.equal(hub.state.room.game.disco.late.playerA1.at, sq);
});

test('server: Automodus gaat door en wie online kiest houdt de keuze', async () => {
  const { host, players: [a], rightReveal, advance } = await serverRoom({ autoPlay: true });
  await advance(5000);
  await rightReveal();
  assert.ok(a.view().game.disco.nextAt);
  await advance(AUTO_NEXT_MS);
  assert.equal(a.view().phase, 'answering');
  assert.equal(a.view().game.mine.stamped, 0);
  assert.ok(a.view().game.disco.late);
  await advance(5000 + AUTO_REVEAL_MS);
  assert.equal(a.view().phase, 'answering', 'het automatische resultaat wacht op haar');
  assert.equal(host.last('error'), null);
});

test('server: `keep: true` bewaart de joker, nu en als late keuze', async () => {
  for (const late of [false, true]) {
    const { hub, host, players: [a], rightReveal } = await serverRoom({ win: 'full' });
    const g = hub.state.room.game;
    const s = g.per.playerA1;
    const marks = s.marks.map((m, i) => (s.card[i] === g.disco.cat ? '*' : m));
    hub.state.room = { ...hub.state.room, game: { ...g, per: { ...g.per, playerA1: { ...s, marks, jokers: 1 } } } };
    await rightReveal();
    assert.equal(a.view().game.disco.canKeep, true);
    if (late) {
      await host.send({ t: 'next' });
      assert.equal(a.view().game.disco.late.jokerOnly, true);
    }
    await a.send({ t: 'stamp', round: 1, index: null, keep: true });
    await a.send({ t: 'stamp', round: 1, index: null, keep: true });
    assert.equal(a.last('error'), null);
    assert.equal(a.view().game.mine.jokers, 1);
    assert.equal(a.view().game.disco.canKeep, false);
    assert.equal(a.view().game.disco.late, null);
  }
});

/* ---------- random games ---------- */

test('willekeurige potjes: kamer blijft geldig, geen fiche kwijt of dubbel, kiezen en antwoorden gaan niet samen', () => {
  const seen = { late: 0, lateStamp: 0, keep: 0, lateKeep: 0, joker: 0, lateStop: 0, won: 0, only: 0 };
  for (let run = 0; run < 200; run++) {
    const rand = seededRandom(run * 6151 + 5);
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    let r = discoRoom({ win: pick(['line1', 'line2', 'full', 'full']) }, cards, run + 1);
    for (let step = 0; step < 500 && r.phase !== 'won'; step++) {
      const ids = Object.keys(r.game.per);
      const id = pick(ids);
      const online = rand() < 0.1 ? null : Object.fromEntries(ids.filter(() => rand() < 0.8).map((x) => [x, true]));
      // now and then a colour is full but there is a joker (else "only a joker" hardly happens)
      if (r.phase === 'answering' && rand() < 0.06 && !lateOf(r.game, id)) {
        const marks = marksOf(r, id).slice();
        for (const i of catSquares(r, id)) marks[i] ??= '*';
        r = setPer(r, id, { marks, jokers: 1 });
      }
      const before = r;
      const act = rand();
      try {
        if (act < 0.15 && lateOf(r.game, id)) {
          const c = lateChoices(r.game, id);
          const joker = !c.choosable.length || rand() < 0.3;
          r = lateStamp(r, id, pick(joker && c.jokerSquares.length ? c.jokerSquares : c.choosable), { joker });
          seen.lateStamp++;
          if (r.game.disco.late[id].joker) seen.joker++;
          if (!inBingoStop(before) && inBingoStop(r)) seen.lateStop++;
        } else if (act < 0.2) {
          r = keepJoker(r, id);
          if (r !== before) seen[lateOf(before.game, id) ? 'lateKeep' : 'keep']++;
        } else if (r.phase === 'answering') {
          if (act < 0.7) r = submitAnswer(r, id, answerOf(r, pick(['right', 'right', 'right', 'wrong', 'pass'])), { now: step });
          else if (act < 0.73) r = withdrawAnswer(r, id);
          else r = reveal(r, { now: step });
        } else if (act < 0.3) r = judgeResult(r, id, rand() < 0.7);
        else if (act < 0.55) {
          const other = jokerSquares(r.game, id);
          const own = choosableSquares(r.game, id);
          r = stampSquare(r, id, rand() < 0.1 ? null : pick(own.length && rand() < 0.7 ? own : other), { joker: true });
        } else if (act < 0.555 && ids.length > 2) r = removePlayer(r, id);
        else if (inBingoStop(r)) {
          const goals = nextGoals(r.game.disco.win);
          r = goals.length && rand() < 0.7 ? continueGame(r, pick(goals), { now: step, online }) : finishGame(r);
        } else r = nextRound(r, { now: step, online });
      } catch (e) {
        if (!(e instanceof GameError)) throw e;
      }
      const where = `potje ${run}, stap ${step}`;
      assert.ok(isValidRoom(r), where);
      assert.equal(undecided(r.game).length, 0, where);
      for (const [pid, s] of Object.entries(r.game.per)) {
        const chips = s.marks.filter((m) => m && m !== '*');
        assert.equal(new Set(chips).size, chips.length, `${where}: dubbel`);
        for (const m of before.game.per[pid].marks) {
          // this round's chip may still move or go; an earlier one never
          if (m && m !== '*' && !(r.game.round === before.game.round && m === before.game.current)) assert.ok(chips.includes(m), `${where}: kwijt`);
        }
        const e = r.game.disco.late?.[pid];
        if (e?.at != null) assert.equal(s.marks[e.at], e.song, where);
        for (const x of [s, r.game.prev?.[pid]]) if (x) assert.ok((x.jokers || 0) >= 0 && (x.jokers || 0) <= JOKER_CAP, `${where}: jokers`);
        if (lateOf(r.game, pid)) {
          seen.late++;
          if (lateOf(r.game, pid).jokerOnly) seen.only++;
          if (r.phase === 'answering') assert.equal(r.game.answers[pid], undefined, where);
          if (r.phase === 'revealed' && r.game.results[pid]) assert.equal(r.game.results[pid].none, true, where);
        }
      }
      if (r.phase !== 'won') for (const pid of Object.keys(r.game.per)) viewFor(r, pid, online || {});
    }
    if (r.phase === 'won') seen.won++;
  }
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `${k} kwam nooit voor`);
});
