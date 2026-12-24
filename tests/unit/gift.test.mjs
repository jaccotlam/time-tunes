// The "troostvakje": every 5th "Weet ik niet" of a Discobingo game gives a free square of any
// colour (game.js), what the views say about it (protocol.js), going back a step (undo.js) and
// a round through the room server (server/room.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../../app/js/multi/game.js';
import { viewFor } from '../../app/js/multi/protocol.js';
import { makeUndo, applyUndo } from '../../app/js/multi/undo.js';
import { PASS_GIFT_EVERY } from '../../app/js/multi/party.js';
import { openSquares, bestSquare, ANY_CAT, LINES, CENTER } from '../../app/js/multi/disco.js';
import { createRoomServer } from '../../server/core.mjs';
import { SERVER_PROTOCOL_VERSION, cardsForServer } from '../../app/js/multi/server-protocol.js';

const cards = Array.from({ length: 80 }, (_, i) => ({ id: `c${i + 1}`, year: 1961 + (i % 58), title: `Titel ${i + 1}`, artist: `Artiest ${i + 1}` }));
const CATS = ['exact', 'artist', 'year', 'title'];

function room(seed = 3) {
  let r = G.createRoom({ code: 'KMRT', settings: { game: 'disco', cats: CATS } });
  r = G.addPlayer(r, { id: 'p0', name: 'Anouk' });
  r = G.addPlayer(r, { id: 'p1', name: 'Bram' });
  return G.startGame(r, { cards, seed, now: 1000 });
}
const rightAnswer = (r) => {
  const song = r.game.songs[r.game.current];
  const cat = r.game.disco.cat;
  return cat === 'exact' || cat === 'year' ? { guess: song.year } : { text: cat === 'artist' ? song.artist : song.title };
};
/** One round: `answer` for p0 ('pass' | 'right' | 'wrong' | null) up to the reveal. */
function play(r, answer) {
  const a = answer === 'pass' ? { pass: true } : answer === 'right' ? rightAnswer(r)
    : answer === 'wrong' ? (['exact', 'year'].includes(r.game.disco.cat) ? { guess: 1900 } : { text: 'zzzz' }) : null;
  return G.reveal(a ? G.submitAnswer(r, 'p0', a, { now: 1 }) : r);
}
const next = (r) => G.nextRound(r, { now: 2000 });
/** `n` rounds of "weet ik niet", ending after the reveal of the last. */
function passes(r, n) {
  for (let i = 0; i < n; i++) r = play(i ? next(r) : r, 'pass');
  return r;
}
const stamped = (r) => r.game.per.p0.marks.filter((m) => m != null).length - 1;

test('troostvakje: telt over het hele potje; geen antwoord, fout en goed tellen niet en zetten niets terug', () => {
  assert.equal(PASS_GIFT_EVERY, 5);
  let r = room();
  for (const [i, a] of ['pass', null, 'pass', 'wrong', 'right', 'pass', 'pass'].entries()) r = play(i ? next(r) : r, a);
  assert.equal(r.game.per.p0.passes, 4);
  assert.equal(G.isGift(r.game, 'p0'), false);
  assert.deepEqual(G.choosableSquares(r.game, 'p0'), []);
  r = play(next(r), 'pass');
  assert.equal(r.game.per.p0.passes, 5);
  assert.equal(G.isGift(r.game, 'p0'), true);
  assert.deepEqual(G.stillChoosing(r.game), ['p0']);
  // the 10th time again, the ones in between not
  r = next(r);
  for (let n = 6; n <= 10; n++) {
    r = play(n === 6 ? r : next(r), 'pass');
    assert.equal(G.isGift(r.game, 'p0'), n === 10, `keer ${n}`);
  }
});

test('troostvakje: elk open vakje van elke kleur, verplaatsen en terugnemen; geen reeks, joker of snelste', () => {
  let r = passes(room(), 5);
  const before = r.game.prev.p0;
  const open = G.choosableSquares(r.game, 'p0');
  assert.deepEqual(open, openSquares(before.card, before.marks, ANY_CAT));
  assert.equal(open.length, 24);
  assert.ok(new Set(open.map((i) => before.card[i])).size > 1, 'meer dan één kleur');
  assert.deepEqual(G.jokerSquares(r.game, 'p0'), []);
  const other = open.find((i) => before.card[i] !== r.game.disco.cat);
  r = G.stampSquare(r, 'p0', other);
  assert.equal(r.game.per.p0.marks[other], r.game.current);
  assert.equal(stamped(r), 1);
  assert.equal(r.game.per.p0.jokers, 0);
  assert.equal(r.game.per.p0.streak, 0);
  assert.equal(r.game.per.p0.stats.right, 0);
  assert.equal(r.game.per.p0.stats.jokersUsed, 0);
  assert.equal(r.game.disco.fastest, null);
  r = G.stampSquare(r, 'p0', open.at(-1));
  assert.equal(r.game.per.p0.marks[other], null, 'verplaatst');
  assert.equal(stamped(r), 1);
  r = G.stampSquare(r, 'p0', null);
  assert.equal(stamped(r), 0);
  assert.throws(() => G.stampSquare(r, 'p0', CENTER), /open vakje/);
  assert.throws(() => G.stampSquare(r, 'p1', open[0]), /goed antwoord/);
});

test('troostvakje: niet gekozen = het beste open vakje van alle kleuren bij Volgende', () => {
  const r = passes(room(), 5);
  const { card, marks } = r.game.prev.p0;
  const best = bestSquare(card, marks, ANY_CAT, r.game.disco.win);
  const song = r.game.current;
  const n = next(r);
  assert.equal(n.phase, 'answering');
  assert.equal(n.game.per.p0.marks[best], song);
  assert.equal(n.game.per.p0.passes, 5);
});

test('troostvakje: telt voor bingo (bingostop); volle kaart: niets', () => {
  let r = passes(room(), 4);
  r = next(r);
  const card = r.game.per.p0.card;
  const line = LINES.find((l) => !l.includes(CENTER));
  const marks = r.game.per.p0.marks.map((m, i) => (line.includes(i) && i !== line[0] ? '*' : m));
  r = { ...r, game: { ...r.game, per: { ...r.game.per, p0: { ...r.game.per.p0, marks } } } };
  r = play(r, 'pass');
  r = G.stampSquare(r, 'p0', line[0]);
  assert.ok(G.inBingoStop(r));
  assert.deepEqual(r.game.roundWinners, ['p0']);
  assert.throws(() => G.stampSquare(r, 'p0', null), /ligt vast/);
  // the best square does it too
  assert.ok(card);
  let full = passes(room(), 4);
  full = next(full);
  full = { ...full, game: { ...full.game, per: { ...full.game.per, p0: { ...full.game.per.p0, marks: full.game.per.p0.marks.map(() => '*') } } } };
  full = play(full, 'pass');
  assert.equal(G.isGift(full.game, 'p0'), false);
  assert.deepEqual(G.choosableSquares(full.game, 'p0'), []);
  assert.deepEqual(G.stillChoosing(full.game), []);
});

test('troostvakje: de weergave; tijdens een vraag niets over deze ronde of een ander', () => {
  let r = passes(room(), 4);
  r = next(r);
  r = G.submitAnswer(r, 'p0', { pass: true });
  let v = viewFor(r, 'p0');
  assert.deepEqual(v.game.mine.passes, { count: 4, every: 5, left: 1 });
  assert.equal(v.game.disco.gift, false);
  assert.equal(v.game.reveal, null);
  const other = JSON.stringify(viewFor(r, 'p1'));
  assert.ok(!other.includes('"count":4') && !other.includes('"gift":true'));
  r = G.reveal(r);
  v = viewFor(r, 'p0');
  assert.deepEqual(v.game.mine.passes, { count: 5, every: 5, left: 5 });
  assert.equal(v.game.disco.gift, true);
  assert.equal(v.game.disco.mustChoose, true);
  assert.equal(v.game.disco.choosable.length, 24);
  assert.deepEqual(v.game.disco.chips.map((c) => [c.id, c.state]), [['p0', 'away']]);
  assert.equal(viewFor(r, 'p0', { p0: true }).game.disco.chips[0].state, 'choosing');
  const b = viewFor(r, 'p1');
  assert.equal(b.game.disco.gift, false);
  assert.equal(b.game.reveal.results.find((x) => x.id === 'p0').gift, true);
  assert.equal(b.game.reveal.results.find((x) => x.id === 'p1').gift, false);
  r = G.stampSquare(r, 'p0', v.game.disco.choosable[0]);
  const res = viewFor(r, 'p1', { p0: true });
  assert.equal(res.game.reveal.results.find((x) => x.id === 'p0').stamped, v.game.disco.choosable[0]);
  assert.equal(res.game.disco.chips[0].state, 'placed');
});

test('troostvakje: terug na "Volgende" en een opgeslagen kamer zonder passes', () => {
  const r = passes(room(), 5);
  const n = next(r);
  const back = applyUndo(makeUndo(r, 'next', 10), n, 20);
  assert.equal(back.game.per.p0.passes, 5);
  assert.deepEqual(G.stillChoosing(back.game), ['p0']);
  assert.equal(stamped(back), 0);
  const old = JSON.parse(JSON.stringify(room()));
  for (const s of Object.values(old.game.per)) delete s.passes;
  assert.ok(G.isValidRoom(old));
  assert.deepEqual(viewFor(old, 'p0').game.mine.passes, { count: 0, every: 5, left: 5 });
  assert.equal(play(old, 'pass').game.per.p0.passes, 1);
});

test('troostvakje via de server: vijf keer "weet ik niet", zelf kiezen, het grote scherm ziet het', async () => {
  const V = SERVER_PROTOCOL_VERSION;
  const flush = () => new Promise((res) => setTimeout(res, 15));
  const core = createRoomServer({ now: () => 5_000_000 });
  const res = core.http({ method: 'POST', path: '/rooms', origin: 'http://localhost:8080', ip: '1', body: JSON.stringify({ v: V, id: 'owner01', name: 'Ilse', settings: { game: 'disco', cats: CATS } }) });
  const { code, token } = res.body;
  const connect = (hello) => {
    const p = { msgs: [] };
    const conn = core.upgrade({ path: `/rooms/${code}/ws`, origin: 'http://localhost:8080', ip: '2' }).attach({ send: (t) => p.msgs.push(JSON.parse(t)), close: () => {} });
    p.send = async (m) => { conn.message(JSON.stringify(m)); await flush(); };
    p.view = () => [...p.msgs].reverse().find((m) => m.t === 'state').view;
    p.hello = () => p.send({ t: 'hello', v: V, code, ...hello });
    return p;
  };
  const host = connect({ id: 'owner01', token });
  const anouk = connect({ id: 'playerA1', name: 'Anouk' });
  const tv = connect({ screen: true });
  for (const p of [host, anouk, tv]) await p.hello();
  await host.send({ t: 'start', cards: cardsForServer(cards), seed: 7 });
  for (let round = 1; round <= 5; round++) {
    await anouk.send({ t: 'answer', round, answer: { pass: true } });
    await host.send({ t: 'reveal' });
    if (round < 5) await host.send({ t: 'next' });
  }
  const d = anouk.view().game.disco;
  assert.equal(d.gift, true);
  assert.equal(tv.view().game.reveal.results[0].gift, true);
  await anouk.send({ t: 'stamp', round: 5, index: d.choosable.at(-1) });
  assert.equal(anouk.view().game.mine.stamped, 1);
  assert.equal(tv.view().game.reveal.results[0].stamped, d.choosable.at(-1));
});
