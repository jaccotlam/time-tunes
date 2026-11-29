// More bingo categories and kinds of quiz question, chosen by the spelleider in the room.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SQUARES, CATEGORIES, CATEGORY_IDS, DEFAULT_CATEGORIES, CLASSIC_CATEGORIES, DECADE_CHOICES,
  normalizeCategories, buildPalette, categoryCounts, generateCardFrom, checkSquare, titleWords, lines,
} from '../../app/js/bingo.js';
import { seededRandom } from '../../app/js/logic.js';
import {
  createRoom, addPlayer, setSettings, startGame, submitAnswer, reveal, nextRound, normalizeSettings, prevYearOf,
  describeAnswer, isValidRoom, GameError,
} from '../../app/js/multi/game.js';
import { viewFor } from '../../app/js/multi/protocol.js';
import { makeQuestion, questionTypes, quizKinds, quizTypesFor, normalizeQuizSettings, QUIZ_DECADES, LETTERS } from '../../app/js/multi/quiz.js';

const old = Array.from({ length: 60 }, (_, i) => ({ id: `o${i}`, year: 1962 + i, title: i % 3 ? `Liedje nummer ${i}` : `Woord${i}`, artist: `Band ${i}` }));
const recent = Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, year: 2014 + (i % 12), title: i % 3 ? `Nieuw liedje ${i}` : `Hit${i}`, artist: `Act ${i}` }));

test('categorieën: lijst, standaard en opschonen', () => {
  assert.equal(CATEGORIES.length, 11);
  assert.deepEqual(normalizeCategories(['title', 'x', 'dguess']), ['dguess', 'title'], 'bekende, in vaste volgorde');
  assert.deepEqual(normalizeCategories([]), DEFAULT_CATEGORIES);
  assert.deepEqual(normalizeCategories('nee'), DEFAULT_CATEGORIES);
  assert.ok(CLASSIC_CATEGORIES.every((c) => DEFAULT_CATEGORIES.includes(c)), 'de klassieke vijf staan standaard aan');
  assert.deepEqual(normalizeSettings({ cats: ['order'] }).cats, ['order']);
  assert.deepEqual(normalizeSettings({}).cats, DEFAULT_CATEGORIES);
});

test('nieuwe vakjes: decennia apart, vijf jaar, periodes, exact jaar, even/oneven, titel, ouder/nieuwer', () => {
  assert.equal(checkSquare('d10s', 2019), true);
  assert.equal(checkSquare('d10s', 2020), false);
  assert.equal(checkSquare('d20', 2020), true);
  assert.equal(checkSquare('d10', 2023), true, 'het klassieke vakje (geprinte kaarten) blijft "Jaren 10 of nieuwer"');
  assert.equal(checkSquare('h15', 2015), true);
  assert.equal(checkSquare('h15', 2020), false);
  assert.equal(SQUARES.h15.label, '2015–2019');
  assert.equal(checkSquare('pre15', 2014), true);
  assert.equal(checkSquare('from20', 2019), false);
  assert.equal(SQUARES.pre80.label, 'Vóór 1980', 'bestaande periodes ongewijzigd');
  assert.equal(checkSquare('yearx', 1987, 1987), true);
  assert.equal(checkSquare('yearx', 1987, 1988), false);
  assert.equal(checkSquare('year', 1987, 1989), true);
  assert.equal(checkSquare('even', 2018), true);
  assert.equal(checkSquare('odd', 2018), false);
  assert.equal(titleWords('Africa (Remastered) - 2011'), 1);
  assert.equal(checkSquare('w1', 1982, null, { title: 'Africa' }), true);
  assert.equal(checkSquare('w3', 1982, null, { title: 'Zij gelooft in mij' }), true);
  assert.equal(checkSquare('w3', 1982, null, { title: 'Dancing Queen' }), false);
  assert.equal(checkSquare('older', 1990, null, { prevYear: 2000 }), true);
  assert.equal(checkSquare('newer', 1990, null, { prevYear: 2000 }), false);
  assert.equal(checkSquare('older', 2000, null, { prevYear: 2000 }), true, 'even oud telt');
  assert.equal(checkSquare('newer', 2000, null, { prevYear: 2000 }), true);
  assert.equal(checkSquare('older', 1990, null, { prevYear: null }), false, 'zonder vorig nummer nooit goed');
});

test('raad het decennium: altijd alle decennia, precies één is goed', () => {
  assert.deepEqual(DECADE_CHOICES, ['d60', 'd70', 'd80', 'd90', 'd00', 'd10s', 'd20']);
  for (const y of [1955, 1969, 1970, 1999, 2000, 2010, 2019, 2020, 2026]) {
    assert.equal(DECADE_CHOICES.filter((k) => checkSquare('dguess', y, k) === true).length, 1, `${y}`);
  }
  assert.equal(checkSquare('dguess', 2021, 'd20'), true);
  assert.equal(checkSquare('dguess', 2021, 'd10s'), false);
  assert.equal(checkSquare('dguess', 2021, 'd10'), false, 'alleen de zeven keuzes tellen');
  assert.equal(checkSquare('dguess', 2021, null), false);
});

test('vakjes passen bij de muziek: recente nummers krijgen geen Jaren 70', () => {
  const p = buildPalette(DEFAULT_CATEGORIES, recent);
  assert.deepEqual(p.decade, ['d10s', 'd20']);
  assert.ok(p.half.every((k) => ['h10', 'h15', 'h20', 'h25'].includes(k)), p.half.join());
  assert.ok(p.period.length >= 2 && p.period.every((k) => { const f = recent.filter((c) => SQUARES[k].check(c.year)).length / recent.length; return f > 0.1 && f < 0.9; }), p.period.join());
  const q = buildPalette(DEFAULT_CATEGORIES, old);
  assert.ok(q.decade.includes('d70') && q.decade.includes('d90'));
  assert.ok(!q.period.includes('pre15'), 'bij brede muziek alleen periodes op een decenniumgrens');
  assert.deepEqual(buildPalette(['words'], [{ year: 2000, title: 'Een' }, { year: 2001, title: 'Twee' }]), { dguess: ['dguess'] }, 'niets bruikbaars: dan raad het decennium');
  assert.deepEqual(Object.keys(buildPalette(CATEGORY_IDS, old)), CATEGORY_IDS);
});

test('kaarten: elke gekozen categorie staat erop, alleen gekozen categorieën, zelfde zaaiwaarde = zelfde kaart', () => {
  const catOf = (key) => CATEGORIES.find((c) => (c.id === 'period' ? SQUARES[key].kind === 'period'
    : c.id === 'yearx' ? key === 'yearx' : c.id === 'year' ? key === 'year' : SQUARES[key].kind === c.id || key === c.id)).id;
  for (const songs of [old, recent]) {
    for (const cats of [DEFAULT_CATEGORIES, CLASSIC_CATEGORIES, CATEGORY_IDS, ['dguess'], ['artist', 'order'], ['half', 'yearx', 'parity']]) {
      const palette = buildPalette(cats, songs);
      for (const size of [3, 4]) {
        const rand = seededRandom(3);
        for (let n = 0; n < 40; n++) {
          const card = generateCardFrom(palette, size, rand);
          assert.equal(card.length, size * size);
          assert.ok(card.every((k) => SQUARES[k] && cats.includes(catOf(k))), `${cats} -> ${card}`);
          const on = new Set(card.map(catOf));
          if (cats.length <= size * size) assert.equal(on.size, Object.keys(palette).length, `elke categorie op de kaart (${cats}, ${size}): ${card}`);
          else assert.equal(on.size, size * size);
        }
        assert.deepEqual(generateCardFrom(palette, size, seededRandom(9)), generateCardFrom(palette, size, seededRandom(9)));
      }
    }
  }
  // the classic five give the classic mix
  assert.deepEqual(categoryCounts(buildPalette(CLASSIC_CATEGORIES, old), 4), { period: 4, decade: 6, year: 2, artist: 2, title: 2 });
  assert.deepEqual(categoryCounts(buildPalette(CLASSIC_CATEGORIES, old), 3), { period: 2, decade: 4, year: 1, artist: 1, title: 1 });
  // lines stay mixed: at most one "Jaar ±2" and one typed square of a kind per line on the classic card
  const rand = seededRandom(5);
  const palette = buildPalette(CLASSIC_CATEGORIES, old);
  for (let n = 0; n < 60; n++) {
    const card = generateCardFrom(palette, 4, rand);
    for (const line of lines(4)) {
      const keys = line.map((i) => card[i]);
      for (const k of ['year', 'artist', 'title']) assert.ok(keys.filter((x) => x === k).length <= 1, `${k} twice in a line: ${card}`);
      assert.ok(keys.filter((x) => SQUARES[x].kind === 'period').length <= 1, `two periods in a line: ${card}`);
    }
  }
});

function room(cats, songs = old, names = ['Anouk', 'Bram']) {
  let r = createRoom({ code: 'ABCD', settings: { game: 'bingo', size: 3, cats } });
  names.forEach((n, i) => { r = addPlayer(r, { id: `p${i}`, name: n }); });
  return startGame(r, { cards: songs, seed: 4 });
}
const cell = (r, pid, key) => r.game.per[pid].card.findIndex((k, i) => k === key && r.game.per[pid].marks[i] == null);

test('kamer: raad het decennium op de server beoordeeld; het antwoord heeft een keuze nodig', () => {
  let r = room(['dguess']);
  assert.ok(Object.values(r.game.per).every((s) => s.card.every((k) => k === 'dguess')));
  const song = r.game.songs[r.game.current];
  const right = DECADE_CHOICES.find((k) => SQUARES[k].check(song.year));
  const wrong = DECADE_CHOICES.find((k) => k !== right);
  assert.throws(() => submitAnswer(r, 'p0', { index: 0 }), GameError, 'zonder decennium geen antwoord');
  assert.throws(() => submitAnswer(r, 'p0', { index: 0, pick: 'd10' }), GameError);
  r = submitAnswer(r, 'p0', { index: 0, pick: right });
  r = submitAnswer(r, 'p1', { index: 0, pick: wrong });
  const before = viewFor(r, 'p0');
  assert.deepEqual(before.game.answer, { index: 0, pick: right });
  assert.deepEqual(before.settings.cats, ['dguess']);
  r = reveal(r);
  assert.equal(r.game.results.p0.correct, true);
  assert.equal(r.game.results.p1.correct, false);
  assert.equal(r.game.per.p0.marks[0], r.game.current);
  assert.equal(r.game.per.p1.marks[0], null);
  assert.match(viewFor(r, 'p1').game.reveal.results[0].label, /^Decennium: Jaren/);
  assert.equal(describeAnswer(r.game, 'p0', { index: 0, pick: 'd80' }), 'Decennium: Jaren 80');
  assert.ok(isValidRoom(JSON.parse(JSON.stringify(r))));
});

test('kamer: ouder / nieuwer dan vorige pas vanaf het tweede nummer, en het vorige jaar staat in het scherm', () => {
  let r = room(['order']);
  assert.equal(prevYearOf(r.game), null);
  assert.equal(viewFor(r, 'p0').game.prevYear, null);
  assert.throws(() => submitAnswer(r, 'p0', { index: 0 }), /tweede nummer/);
  r = submitAnswer(r, 'p0', { pass: true });
  r = nextRound(reveal(r));
  const first = Object.values(r.game.songs).find((s) => s.id === r.game.last).year;
  assert.equal(viewFor(r, 'p0').game.prevYear, first);
  const song = r.game.songs[r.game.current];
  const good = song.year <= first ? 'older' : 'newer';
  const bad = good === 'older' ? 'newer' : 'older';
  r = submitAnswer(r, 'p0', { index: cell(r, 'p0', good) });
  r = submitAnswer(r, 'p1', { index: cell(r, 'p1', bad) });
  r = reveal(r);
  assert.equal(r.game.results.p0.correct, true);
  assert.equal(r.game.results.p1.correct, song.year === first);
});

test('kamer: exact jaar, lengte van de titel; wie later instapt krijgt dezelfde categorieën', () => {
  let r = room(['yearx', 'words']);
  const song = r.game.songs[r.game.current];
  const x = cell(r, 'p0', 'yearx');
  assert.throws(() => submitAnswer(r, 'p0', { index: x }), /jaartal/);
  r = submitAnswer(r, 'p0', { index: x, guess: song.year });
  r = submitAnswer(r, 'p1', { index: cell(r, 'p1', 'yearx'), guess: song.year + 1 });
  r = reveal(r);
  assert.equal(r.game.results.p0.correct, true);
  assert.equal(r.game.results.p1.correct, false, 'één jaar ernaast is fout bij Exact jaar');
  r = nextRound(r);
  const s2 = r.game.songs[r.game.current];
  const w = titleWords(s2.title) === 1 ? 'w1' : 'w3';
  r = submitAnswer(r, 'p0', { index: cell(r, 'p0', w) });
  r = reveal(r);
  assert.equal(r.game.results.p0.correct, true);
  r = addPlayer(r, { id: 'late', name: 'Laat' });
  assert.ok(r.game.per.late.card.every((k) => ['yearx', 'w1', 'w3'].includes(k)), r.game.per.late.card.join());
  // settings can only change between games
  assert.throws(() => setSettings(r, { cats: ['artist'] }), GameError);
});

test('quiz: decenniumvraag met alle decennia, vóór-of-na, soorten kiezen', () => {
  for (const y of [1958, 1975, 1999, 2010, 2024]) {
    const q = makeQuestion(old, { id: 'x', year: y, title: 'T', artist: 'A' }, 'decade', seededRandom(1));
    assert.equal(q.options.length, 7);
    assert.deepEqual(q.options, QUIZ_DECADES.map((d) => d.label));
    assert.ok(QUIZ_DECADES[q.answer].has(y));
  }
  assert.ok(LETTERS.length >= 7);
  for (let seed = 1; seed < 80; seed++) {
    const y = 1990 + (seed % 36);
    const q = makeQuestion(old, { id: 'x', year: y, title: 'T', artist: 'A' }, 'pivot', seededRandom(seed), 2026);
    assert.equal(q.options.length, 2);
    const pivot = Number(q.options[1].slice(0, 4));
    assert.ok(pivot <= 2026 && Math.abs(pivot - y) <= 4, `${y} / ${pivot}`);
    assert.equal(q.answer, y < pivot ? 0 : 1);
    assert.match(q.prompt, new RegExp(String(pivot)));
  }
  assert.deepEqual(quizKinds({}), ['year', 'decade', 'artist', 'title']);
  assert.deepEqual(quizKinds({ qtype: 'mix' }), ['year', 'artist', 'title'], 'de oude Mix blijft jaar, artiest, titel');
  assert.deepEqual(quizKinds({ qtype: 'title' }), ['title']);
  assert.deepEqual(quizKinds({ qtype: 'mix', qcats: ['pivot', 'decade', 'x'] }), ['decade', 'pivot']);
  assert.deepEqual(normalizeQuizSettings({ qcats: [] }).qcats, ['year', 'decade', 'artist', 'title']);
  const types = questionTypes(['decade', 'pivot'], 10, quizTypesFor(old), seededRandom(2));
  assert.equal(types.filter((t) => t === 'decade').length, 5);
  assert.equal(types.filter((t) => t === 'pivot').length, 5);
  // in the room: a quiz with only decade questions
  let r = createRoom({ code: 'ABCD', settings: { game: 'quiz', qcats: ['decade'] } });
  r = addPlayer(r, { id: 'p0', name: 'Anouk' });
  r = startGame(r, { cards: old, seed: 3, now: 1000 });
  assert.equal(r.game.quiz.q.type, 'decade');
  const v = viewFor(r, 'p0');
  assert.equal(v.game.quiz.options.length, 7);
  assert.equal(v.game.quiz.prompt, 'Uit welk decennium is dit nummer?');
  let p = createRoom({ code: 'ABCD', settings: { game: 'quiz', qcats: ['pivot'] } });
  p = addPlayer(p, { id: 'p0', name: 'Anouk' });
  p = startGame(p, { cards: old, seed: 3, now: 1000 });
  assert.match(viewFor(p, 'p0').game.quiz.prompt, /^Is dit nummer van vóór \d{4}/);
});
