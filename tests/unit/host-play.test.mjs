// De spelleider die meespeelt: welke stap het is, en dat Onthul en Volgend er nooit zijn zolang
// die zelf nog moet antwoorden of kiezen (app/js/screens/host-play.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostStep, stripHtml, panelHtml, openDoubt, everyoneReady } from '../../app/js/screens/host-play.js';

const me = { id: 'h', name: 'Sanne', avatar: '🦉' };
const player = (id, name, answered) => ({ id, name, avatar: '🐶', playing: true, online: true, answered });

/** A round as the leader's phone knows it: the own view (hv) and the room (sv). */
function round({ phase = 'answering', answered = false, others = true, own = {}, disco = {}, results = [] } = {}) {
  const base = { cat: 'title', chips: [], doubts: [], bingo: null, lateIds: [], late: null, choosable: [], jokerSquares: [], choice: null, canKeep: false, mustChoose: false, autoAt: null, autoHeld: false, nextAt: null, nextHeld: false };
  const card = { card: Array(25).fill('title'), marks: Array(25).fill(null) };
  const hv = { phase, you: me, game: { kind: 'disco', round: 3, mine: card, answer: answered ? { text: 'x' } : null, disco: { ...base, ...disco }, reveal: phase === 'revealed' ? { mine: { correct: true }, results } : null, ...own } };
  const sv = {
    phase, you: me,
    players: [{ ...player('h', 'Sanne', answered), ...me }, player('a', 'Anouk', others), player('b', 'Bram', others)],
    game: { kind: 'disco', round: 3, disco: { ...base, ...disco }, reveal: phase === 'revealed' ? { results, song: { title: 'Dansen achter de maan', artist: 'Wilde Zeilers', year: 1966 } } : null },
  };
  return { hv, sv };
}
const step = (r, more = {}) => hostStep({ ...r, ...more });
const strip = (r, more = {}, ctx = {}) => stripHtml(step(r, more), { ...r, armed: '', drain: '', waiting: '', waitHtml: '', left: 10, settings: {}, now: 0, autoPlay: false, canHold: false, ...ctx });

const REVEAL = 'data-testid="room-reveal"';
const ON = /data-testid="(room-next|room-go-now|room-wait-all|disco-go-line2|disco-go-full|disco-finish)"/;
/** Nothing in the strip reveals or goes on. */
function stays(r, what, more = {}) {
  const html = strip(r, more);
  assert.ok(!html.includes(REVEAL), `${what}: geen Onthul`);
  assert.doesNotMatch(html, ON, `${what}: geen Volgend`);
}

const chip = (name, extra = {}) => ({ name, state: 'choosing', ...extra });
const right = (id, name) => ({ id, name, verdict: 'right', correct: true, text: 'x' });
const late = { round: 2, cat: 'title', spunAt: 0, gift: false, choosable: [1], jokerSquares: [] };

test('antwoorden: bal, eigen vraag, anderen bezig, iedereen klaar', () => {
  assert.equal(step(round(), { landed: false }), 'spin');
  assert.equal(strip(round(), { landed: false }), '');
  assert.equal(step(round()), 'answer');
  assert.equal(step(round({ answered: true, others: false })), 'others');
  assert.equal(step(round({ answered: true })), 'ready');
  assert.match(strip(round({ answered: true })), /data-testid="room-reveal" data-ready="true"/);
  assert.match(strip(round({ answered: true, others: false })), /Onthul toch/);
});

test('zolang de spelleider zelf moet antwoorden is er geen Onthul, ook niet als de rest klaar is', () => {
  stays(round(), 'nog niet geantwoord');
  stays(round({ others: false }), 'niemand klaar');
  stays(round(), 'bal draait', { landed: false });
  // "Wijzig" open: het antwoord staat weer open
  assert.equal(step(round({ answered: true }), { editing: true }), 'answer');
  stays(round({ answered: true }), 'Wijzig', { editing: true });
});

test('een vakje van een eerdere ronde gaat voor, ook alleen een joker en ook tijdens het draaien', () => {
  for (const [what, d] of [['late keuze', late], ['alleen joker', { ...late, choosable: [], jokerOnly: true }], ['troostvakje', { ...late, gift: true }]]) {
    for (const landed of [true, false]) {
      const r = round({ disco: { late: d, lateIds: ['h'] } });
      assert.equal(step(r, { landed }), 'choose', what);
      stays(r, what, { landed });
    }
  }
});

test('na de onthulling: eerst het eigen vakje, joker of troostvakje', () => {
  const cases = [
    ['goed antwoord', { mustChoose: true, choosable: [3], chips: [chip('Sanne')] }],
    ['alleen een joker', { canKeep: true, noSquare: true, jokerSquares: [4], chips: [chip('Sanne', { joker: true })] }],
    ['troostvakje', { gift: true, mustChoose: true, choosable: [1, 2], chips: [chip('Sanne')] }],
    ['bingostop, nog leggen', { mustChoose: true, choosable: [3], bingo: { win: 'line1', next: ['line2'], winners: [{ id: 'a', name: 'Anouk' }] } }],
  ];
  for (const [what, disco] of cases) {
    const r = round({ phase: 'revealed', disco, results: [right('h', 'Sanne')] });
    assert.equal(step(r), 'choose', what);
    stays(r, what);
  }
  const keep = strip(round({ phase: 'revealed', disco: { canKeep: true }, results: [right('h', 'Sanne')] }));
  assert.match(keep, /Joker inzetten of bewaren/);
});

test('twijfel gaat voor, ook over het eigen antwoord, één tegelijk', () => {
  const doubt = (id, name, typed) => ({ id, name, verdict: 'doubt', correct: false, text: typed });
  const results = [doubt('h', 'Sanne', 'Dansen achter de'), doubt('a', 'Anouk', 'achter de maan')];
  const r = round({ phase: 'revealed', disco: { doubts: ['h', 'a'] }, results });
  assert.equal(step(r), 'doubt');
  stays(r, 'twijfel over het eigen antwoord');
  assert.deepEqual([openDoubt(r.sv).r.name, openDoubt(r.sv).at, openDoubt(r.sv).of], ['Sanne', 1, 2]);
  const html = strip(r);
  assert.match(html, /Sanne \(jij\):/);
  assert.match(html, /Dansen achter de maan/);
  assert.equal(html.match(/data-testid="host-doubt-good"/g).length, 1);
  const half = round({ phase: 'revealed', disco: { doubts: ['a'] }, results: [{ ...results[0], verdict: 'right', decided: true, auto: 'doubt' }, results[1]] });
  assert.deepEqual([openDoubt(half.sv).r.name, openDoubt(half.sv).at, openDoubt(half.sv).of], ['Anouk', 2, 2]);
  // ook als de spelleider zelf al een vakje mag kiezen
  assert.equal(step(round({ phase: 'revealed', disco: { doubts: ['a'], mustChoose: true, choosable: [1] }, results })), 'doubt');
});

test('klaar met het eigen vakje: wachten op de rest, of door', () => {
  const results = [right('h', 'Sanne'), right('a', 'Anouk')];
  const waitFor = round({ phase: 'revealed', disco: { choice: 3, choosable: [3, 4], chips: [chip('Anouk')] }, results });
  assert.equal(step(waitFor), 'waitChoose');
  const html = strip(waitFor);
  assert.match(html, /Door zodra iedereen klaar is/);
  assert.match(html, /Nu door/);
  assert.match(html, /Anouk kiest nog/);
  assert.match(strip(waitFor, {}, { left: 0 }), /automatisch gelegd/);
  assert.equal(step(waitFor, { waiting: true }), 'wait');
  const all = round({ phase: 'revealed', disco: { choice: 3 }, results });
  assert.equal(step(all), 'next');
  assert.match(strip(all), /data-testid="room-next" data-state="spin"/);
  assert.match(strip(all, {}, { left: 0 }), /data-state="pile"/);
  const bingo = round({ phase: 'revealed', disco: { bingo: { win: 'line1', next: ['line2', 'full'], winners: [{ id: 'a', name: 'Anouk' }] } }, results });
  assert.equal(step(bingo), 'bingo');
  assert.match(strip(bingo), /disco-go-line2.*disco-go-full.*disco-finish/s);
});

test('het paneel Spelers: wie bezig is en "Nu onthullen"; iemand die weg is telt niet mee', () => {
  const r = round({ others: false });
  const html = panelHtml('players', { sv: r.sv });
  assert.match(html, /Nu onthullen/);
  assert.match(html, /nog bezig/);
  assert.equal(everyoneReady(r.sv), false);
  r.sv.players = [{ ...player('h', 'Sanne', true) }, { ...player('a', 'Anouk', false), online: false }];
  assert.equal(everyoneReady(r.sv), true);
});

/* ---------- Quiz, Bingo en Tijdlijn ---------- */

/** Een ronde van een ander spel; `sent`: de spelleider heeft geantwoord. */
function table(kind, { phase = 'answering', sent = false, others = true, results = [] } = {}) {
  const game = kind === 'quiz' ? { quiz: { choice: sent ? 2 : null } } : { answer: sent ? { pass: true } : null };
  const hv = { phase, you: me, game: { kind, round: 2, mine: {}, ...game } };
  const sv = {
    phase, you: me,
    players: [{ ...player('h', 'Sanne', sent), ...me }, player('a', 'Anouk', others), player('b', 'Bram', others)],
    game: { kind, round: 2, reveal: phase === 'revealed' ? { results } : null },
  };
  return { hv, sv };
}
const next = { nextHtml: '<button data-testid="room-next">Volgende</button>' };

for (const kind of ['quiz', 'bingo', 'timeline']) {
  test(`${kind}: antwoorden, anderen bezig, iedereen klaar, uitslag`, () => {
    assert.equal(step(table(kind)), 'answer');
    assert.equal(step(table(kind, { sent: true, others: false })), 'others');
    assert.equal(step(table(kind, { sent: true })), 'ready');
    assert.equal(step(table(kind, { phase: 'revealed' })), 'next');
    assert.match(strip(table(kind, { sent: true, others: false })), /Onthul toch/);
    assert.match(strip(table(kind, { sent: true })), /data-testid="room-reveal" data-ready="true"/);
    assert.match(strip(table(kind, { phase: 'revealed' }), {}, next), /data-testid="room-next"/);
  });

  test(`${kind}: zolang de spelleider moet antwoorden is er geen Onthul en geen Volgend`, () => {
    for (const others of [true, false]) stays(table(kind, { others }), `anderen ${others ? 'klaar' : 'bezig'}`);
    assert.match(strip(table(kind)), /2 van 3 klaar/);
    // een ander vakje of een andere plek gekozen: dat moet eerst verstuurd worden
    assert.equal(step(table(kind, { sent: true }), { editing: true }), 'answer');
    stays(table(kind, { sent: true }), 'wijzigen', { editing: true });
    // tijdens het antwoorden nooit "Volgend", ook niet met een knop bij de hand
    for (const r of [table(kind), table(kind, { sent: true }), table(kind, { sent: true, others: false })]) assert.doesNotMatch(strip(r, {}, next), ON);
  });
}

test('bingo en tijdlijn: een twijfelgeval staat op het hoofdscherm tot het omgedraaid is', () => {
  const doubt = { id: 'a', name: 'Anouk', correct: false, doubt: true, label: 'Artiest: “x”' };
  const r = table('bingo', { phase: 'revealed', results: [doubt] });
  assert.match(strip(r, {}, next), /data-testid="host-doubt-note"/);
  assert.match(strip(r, {}, next), /data-testid="room-next"/, 'Volgend blijft: oordelen mag, hoeft niet');
  const turned = table('bingo', { phase: 'revealed', results: [{ ...doubt, correct: true, overridden: true }] });
  assert.doesNotMatch(strip(turned, {}, next), /host-doubt-note/);
  assert.match(panelHtml('players', table('bingo', { sent: true, others: false })), /Nu onthullen/);
});
