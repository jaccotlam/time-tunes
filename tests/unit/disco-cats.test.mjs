// Discobingo's categories chosen by the spelleider: the catalogue and its normalisation, cards
// for 2, 3, 5 and all categories (counts, spread, determinism), the ball for a chosen set (and
// Ouder of nieuwer never in round 1), the judging of every new category, the views (nothing of
// the running song before the reveal) and games stored before the categories could be chosen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES, CATEGORY_KEYS, CLASSIC_KEYS, DEFAULT_CATS, MIN_CATS, LINES, CENTER, CENTER_KEY, normalizeCats, isCatList,
  generateDiscoCard, uniqueDiscoCard, discoSignature, isValidCard, maxPerLine, squareCounts, drawCategory, freshBag,
  DECADES, decadeOf, pivotYear, titleWords, pickOptions, pickRight, pickLabel, pickTruth, year5Right, OLD_CATEGORY_KEYS,
} from '../../app/js/multi/disco.js';
import {
  createRoom, addPlayer, setSettings, startGame, submitAnswer, reveal, nextRound, judgeResult, isValidRoom, migrateRoom,
  normalizeSettings, legacySettings, gameCats, describeAnswer, lateStart, GameError,
} from '../../app/js/multi/game.js';
import { viewFor } from '../../app/js/multi/protocol.js';
import { seededRandom } from '../../app/js/logic.js';
import { migrateState } from '../../server/room.mjs';

const ALL = CATEGORY_KEYS;
const cards = Array.from({ length: 40 }, (_, i) => ({
  id: `s${String(i + 1).padStart(2, '0')}`, year: 1961 + i, title: `Geheime titel nummer ${i + 1}`, artist: `Geheime artiest ${i + 1}`,
}));

function room(cats, names = ['Anouk', 'Bram', 'Cas'], seed = 11) {
  let r = createRoom({ code: 'ABCD', settings: { game: 'disco', cats } });
  names.forEach((n, i) => { r = addPlayer(r, { id: `p${i}`, name: n }); });
  return startGame(r, { cards, seed, now: Date.UTC(2026, 10, 29) });
}
/** Go on until the round's category is `cat` (reveal, next). */
function until(r, cat, max = 60) {
  for (let i = 0; i < max && r.game.disco.cat !== cat; i++) r = nextRound(reveal(r), { now: Date.UTC(2026, 10, 29) + i });
  assert.equal(r.game.disco.cat, cat, `${cat} komt aan de beurt`);
  return r;
}
const songOf = (r) => r.game.songs[r.game.current];

test('catalogus: tien categorieën, geen genre, elk met eigen kleur, figuur-sleutel, vraag en soort', () => {
  assert.equal(CATEGORIES.length, 10);
  assert.ok(!ALL.includes('genre'), 'geen genre: die gegevens kloppen te vaak niet');
  for (const c of CATEGORIES) {
    assert.ok(c.label && c.short && c.question && c.hint && c.instruction, c.key);
    assert.match(c.color, /^#[0-9a-f]{6}$/);
    assert.equal(c.cssVar, `--cat-${c.key}`);
    assert.ok(['year', 'text', 'pick'].includes(c.kind));
  }
  assert.deepEqual(CATEGORIES.filter((c) => c.kind === 'pick').map((c) => c.key), ['decade', 'pivot', 'order', 'words', 'parity']);
  assert.deepEqual(DEFAULT_CATS, ['exact', 'artist', 'year', 'title', 'decade']);
  assert.equal(MIN_CATS, 2);
  assert.deepEqual(OLD_CATEGORY_KEYS, ['decade']);
});

test('normaliseren: bekende sleutels, elk één keer, in catalogusvolgorde; te weinig = standaard', () => {
  assert.deepEqual(normalizeCats(['parity', 'exact', 'parity', 'genre', 'decade']), ['exact', 'decade', 'parity']);
  assert.deepEqual(normalizeCats(['title']), DEFAULT_CATS, 'één is te weinig');
  assert.deepEqual(normalizeCats(undefined), DEFAULT_CATS);
  assert.deepEqual(normalizeCats('exact,title'), DEFAULT_CATS);
  assert.deepEqual(normalizeCats(ALL), ALL, 'geen maximum');
  assert.ok(isCatList(['exact', 'title']) && !isCatList(['title', 'exact']) && !isCatList(['exact']) && !isCatList(['exact', 'genre']));
  // the room settings
  assert.deepEqual(normalizeSettings({}).cats, DEFAULT_CATS, 'een nieuwe kamer: de standaard');
  assert.deepEqual(normalizeSettings({ cats: ['words', 'order'] }).cats, ['order', 'words']);
  let r = createRoom({ code: 'ABCD', settings: { game: 'disco' } });
  r = setSettings(r, { cats: ['decade', 'pivot', 'exact'] });
  assert.deepEqual(r.settings.cats, ['exact', 'decade', 'pivot']);
  assert.throws(() => setSettings(r, { cats: ['decade'] }), (e) => e instanceof GameError && e.code === 'cats');
  assert.throws(() => setSettings(r, { cats: [] }), GameError);
  // only between games
  r = addPlayer(r, { id: 'p0', name: 'Anouk' });
  r = startGame(r, { cards, seed: 3 });
  assert.throws(() => setSettings(r, { cats: ['exact', 'title'] }), (e) => e.code === 'busy');
  // settings stored before the choice: the four classic ones; with cats: as they are
  assert.deepEqual(legacySettings({ game: 'disco' }).cats, CLASSIC_KEYS);
  assert.deepEqual(legacySettings({ game: 'disco', cats: ['words', 'order'] }).cats, ['words', 'order']);
});

test('kaart voor 2, 3, 5 en alle categorieën: tellingen, spreiding, ster in het midden, deterministisch', () => {
  const sets = [['exact', 'title'], ['artist', 'decade', 'parity'], DEFAULT_CATS, ALL, ['decade', 'year5', 'pivot', 'order', 'words', 'parity'], ['title', 'words', 'order', 'year5']];
  for (const cats of sets) {
    const { base, extra } = squareCounts(cats.length);
    assert.equal(base * cats.length + extra, 24);
    const max = maxPerLine(cats.length);
    assert.equal(max, cats.length <= 3 ? 3 : 2);
    const t0 = Date.now();
    for (let seed = 1; seed <= 300; seed++) {
      const card = generateDiscoCard(seededRandom(seed), cats);
      assert.equal(card.length, 25);
      assert.equal(card[CENTER], CENTER_KEY);
      const n = cats.map((k) => card.filter((x) => x === k).length);
      assert.ok(n.every((x) => x === base || x === base + 1), `${cats}: ${n}`);
      assert.equal(n.filter((x) => x === base + 1).length, extra, `${cats} seed ${seed}: de rest eerlijk verdeeld`);
      assert.ok(card.every((k, i) => i === CENTER || cats.includes(k)));
      for (const l of LINES) for (const k of cats) assert.ok(l.filter((i) => card[i] === k).length <= max, `${cats} seed ${seed}: spreiding`);
      assert.ok(isValidCard(card, cats));
    }
    assert.ok(Date.now() - t0 < 3000, `${cats}: snel (${Date.now() - t0} ms voor 300 kaarten)`);
    assert.deepEqual(generateDiscoCard(seededRandom(5), cats), generateDiscoCard(seededRandom(5), cats), 'zelfde seed = zelfde kaart');
    // with a remainder the extra squares do not always go to the same categories
    if (extra) {
      const firsts = new Set(Array.from({ length: 30 }, (_, s) => cats.filter((k) => generateDiscoCard(seededRandom(s + 1), cats).filter((x) => x === k).length === base + 1).join()));
      assert.ok(firsts.size > 1, `${cats}: wisselende extra vakjes`);
    }
  }
  // the classic four: the same cards as before the catalogue (no extra draw for a remainder)
  assert.deepEqual(generateDiscoCard(seededRandom(9)), generateDiscoCard(seededRandom(9), CLASSIC_KEYS));
  // a card of another set is not valid for this one
  const five = generateDiscoCard(seededRandom(2), DEFAULT_CATS);
  assert.equal(isValidCard(five, CLASSIC_KEYS), false);
  assert.equal(isValidCard(five, ALL), false);
  // twelve players: all different
  const rand = seededRandom(4);
  const seen = new Set();
  for (let i = 0; i < 12; i++) seen.add(discoSignature(uniqueDiscoCard(rand, seen, ['exact', 'title'])));
  assert.equal(seen.size, 12);
});

test('zak voor een gekozen set: alleen die categorieën, in balans, nooit twee keer achter elkaar', () => {
  for (const cats of [['exact', 'title'], ['artist', 'decade', 'parity'], ALL]) {
    for (let seed = 1; seed <= 50; seed++) {
      let st = freshBag();
      const out = [];
      for (let i = 0; i < cats.length * 4; i++) { const d = drawCategory(st, seed, () => true, cats); out.push(d.cat); st = d.state; }
      assert.ok(out.every((k) => cats.includes(k)));
      for (let i = 1; i < out.length; i++) assert.notEqual(out[i], out[i - 1]);
      for (const k of cats) assert.equal(out.filter((x) => x === k).length, 4, `${cats} seed ${seed}`);
    }
  }
});

test('de bal: "Ouder of nieuwer" nooit in ronde 1 (geen vorig nummer), daarna wel', () => {
  let sawLater = false;
  for (let seed = 1; seed <= 60; seed++) {
    let r = room(['order', 'parity'], ['Anouk'], seed);
    assert.equal(r.game.disco.cat, 'parity', `seed ${seed}: ronde 1 slaat ouder/nieuwer over`);
    assert.equal(r.game.disco.prevYear, null);
    r = nextRound(reveal(r), { now: 5 });
    if (r.game.disco.cat === 'order') sawLater = true;
  }
  assert.ok(sawLater, 'in ronde 2 komt hij aan de beurt (hij bleef in de zak)');
  // round 2 with order: the previous year is that of the song of round 1
  let r = room(['order', 'parity'], ['Anouk'], 3);
  const first = songOf(r);
  r = nextRound(reveal(r), { now: 5 });
  assert.equal(r.game.disco.cat, 'order');
  assert.equal(r.game.disco.prevYear, first.year);
});

test('beoordelen: Decennium (alle zeven), ±5, Vóór of na, Ouder of nieuwer (even oud = goed), Woorden, Even of oneven', () => {
  assert.equal(DECADES.length, 7);
  assert.deepEqual(DECADES.map((d) => d.label), ['Jaren 60 of ouder', 'Jaren 70', 'Jaren 80', 'Jaren 90', 'Jaren 00', 'Jaren 10', 'Jaren 20 (2020+)']);
  assert.deepEqual(pickOptions('decade').map((o) => o.value), ['60', '70', '80', '90', '00', '10', '20'], 'altijd alle decennia, wat de muziek ook is');
  assert.deepEqual([1950, 1969, 1970, 1987, 1999, 2000, 2009, 2010, 2019, 2020, 2026].map(decadeOf), ['60', '60', '70', '80', '90', '00', '00', '10', '10', '20', '20']);
  assert.ok(pickRight('decade', '80', { year: 1987 }) && !pickRight('decade', '90', { year: 1987 }));
  assert.ok(year5Right(1982, 1987) && year5Right(1992, 1987) && !year5Right(1981, 1987) && !year5Right(1993, 1987));
  assert.ok(pickRight('pivot', 'before', { year: 1987 }, { pivot: 1988 }) && !pickRight('pivot', 'later', { year: 1987 }, { pivot: 1988 }));
  assert.ok(pickRight('pivot', 'later', { year: 1987 }, { pivot: 1987 }), 'van dat jaar = "of later"');
  assert.ok(pickRight('order', 'older', { year: 1980 }, { prevYear: 1990 }) && !pickRight('order', 'newer', { year: 1980 }, { prevYear: 1990 }));
  assert.ok(pickRight('order', 'older', { year: 1990 }, { prevYear: 1990 }) && pickRight('order', 'newer', { year: 1990 }, { prevYear: 1990 }), 'even oud: allebei goed');
  assert.ok(!pickRight('order', 'older', { year: 1990 }, {}), 'zonder vorig jaar nooit goed');
  assert.ok(pickRight('parity', 'odd', { year: 1987 }) && pickRight('parity', 'even', { year: 2000 }) && !pickRight('parity', 'even', { year: 1987 }));
  // words: the title core (no brackets, no feat., no " - Remaster")
  const w = (t) => titleWords(t);
  assert.equal(w('Hello'), 1);
  assert.equal(w('Bohemian Rhapsody - 2011 Remaster'), 2);
  assert.equal(w('Shape of You (feat. Somebody)'), 3);
  assert.equal(w("Don't Stop Me Now"), 4);
  assert.equal(w('Y.M.C.A.'), 1, 'met puntjes één woord');
  assert.equal(w('Rock-a-Bye'), 1);
  assert.equal(w('Rock & Roll'), 3);
  assert.equal(w('Mr. Brightside'), 2);
  assert.ok(pickRight('words', '4', { title: 'I Want To Break Free Now' }), '4 of meer');
  assert.ok(pickRight('words', '2', { title: 'Billie Jean (Single Version)' }));
  assert.equal(pickLabel('decade', '90'), 'Jaren 90');
  assert.equal(pickLabel('pivot', 'before', { pivot: 1990 }), 'Vóór 1990');
  assert.equal(pickLabel('pivot', 'later', { pivot: 1990 }), '1990 of later');
  assert.equal(pickTruth('decade', { year: 1987 }), 'Jaren 80');
  assert.equal(pickTruth('words', { title: 'Billie Jean' }), '2 woorden');
});

test('vóór of na: het jaartal komt uit de seed en de ronde, 1–4 jaar ervoor of 0–3 erna, nooit in de toekomst', () => {
  const sides = { before: 0, later: 0 };
  for (let seed = 1; seed <= 40; seed++) {
    for (let round = 1; round <= 40; round++) {
      const p = pivotYear(seed, round, 1990, 2026);
      assert.equal(p, pivotYear(seed, round, 1990, 2026), 'deterministisch');
      assert.ok(p >= 1986 && p <= 1993, `${p}`);
      sides[1990 < p ? 'before' : 'later']++;
      const now = pivotYear(seed, round, 2026, 2026);
      assert.ok(now <= 2026 && now >= 2022, 'nooit na dit jaar');
    }
  }
  assert.ok(sides.before > 600 && sides.later > 600, `ongeveer half om half: ${JSON.stringify(sides)}`);
  // in a game: stored per round, the same game (seed) gives the same years
  const a = until(room(['pivot', 'parity'], ['Anouk'], 21), 'pivot');
  const b = until(room(['pivot', 'parity'], ['Anouk'], 21), 'pivot');
  assert.equal(a.game.disco.pivot, b.game.disco.pivot);
  assert.ok(Number.isInteger(a.game.disco.pivot));
});

test('vóór of na in een heel spel: allebei even vaak goed, nooit 3 keer achter elkaar hetzelfde antwoord', () => {
  const patterns = new Set();
  for (let seed = 1; seed <= 25; seed++) {
    let r = room(['pivot', 'parity'], ['Anouk'], seed);
    const sides = [];
    for (let i = 0; i < 30; i++) {
      if (r.game.disco.cat === 'pivot') sides.push(songOf(r).year < r.game.disco.pivot ? 'before' : 'later');
      r = nextRound(reveal(r), { now: Date.UTC(2026, 10, 29) + i });
    }
    const n = sides.length - (sides.length % 4);
    assert.ok(n >= 12, `seed ${seed}: genoeg rondes`);
    assert.equal(sides.slice(0, n).filter((x) => x === 'before').length, n / 2, `seed ${seed}: ${sides}`);
    for (let i = 2; i < sides.length; i++) assert.ok(!(sides[i] === sides[i - 1] && sides[i] === sides[i - 2]), `seed ${seed}: ${sides}`);
    patterns.add(sides.join());
  }
  assert.ok(patterns.size > 20, `blijft een verrassing: ${patterns.size}`);
  // a game stored without the counter goes on and starts counting
  let r = until(room(['pivot', 'parity'], ['Anouk'], 2), 'pivot');
  const { pivots: _p, recent: _r, ...stored } = r.game.disco;
  r = { ...r, game: { ...r.game, disco: stored } };
  assert.ok(isValidRoom(r));
  r = nextRound(reveal(r), { now: 5 });
  r = until(r, 'pivot');
  assert.equal(r.game.disco.pivots, 1);
  // the side can be chosen by the caller, the rule "never after this year" stays
  for (let seed = 1; seed <= 50; seed++) {
    assert.ok(pivotYear(seed, 3, 1990, 2026, true) > 1990);
    assert.ok(pivotYear(seed, 3, 1990, 2026, false) <= 1990);
    assert.ok(pivotYear(seed, 3, 2026, 2026, true) <= 2026);
  }
});

test('in het spel: knopantwoorden zijn nooit twijfel; de spelleider kan ze toch omdraaien; de beschrijving', () => {
  const now = Date.UTC(2026, 10, 29);
  for (const cat of ['decade', 'pivot', 'order', 'words', 'parity']) {
    let r = until(room([cat, 'year5'], ['Anouk', 'Bram'], 7), cat);
    const song = songOf(r);
    const opts = pickOptions(cat, r.game.disco);
    const right = opts.find((o) => pickRight(cat, o.value, song, r.game.disco));
    const wrong = opts.find((o) => !pickRight(cat, o.value, song, r.game.disco));
    assert.ok(right, cat);
    assert.throws(() => submitAnswer(r, 'p0', { pick: 'onzin' }), (e) => e.code === 'answer');
    assert.throws(() => submitAnswer(r, 'p0', { guess: 1987 }), (e) => e.code === 'answer', 'een jaartal is geen knop');
    r = submitAnswer(r, 'p0', { pick: right.value, text: 'genegeerd' });
    assert.deepEqual(r.game.answers.p0, { pick: right.value });
    if (wrong) r = submitAnswer(r, 'p1', { pick: wrong.value });
    r = reveal(r, { now });
    assert.equal(r.game.results.p0.verdict, 'right');
    assert.equal(r.game.results.p0.doubt, false);
    if (wrong) assert.equal(r.game.results.p1.verdict, 'wrong');
    assert.match(describeAnswer(r.game, 'p0', { pick: right.value }), new RegExp(right.label.replace(/[()+]/g, '.')));
    if (wrong) {
      r = judgeResult(r, 'p1', true);
      assert.equal(r.game.results.p1.verdict, 'right', 'de spelleider draait om');
      assert.equal(r.game.results.p1.overridden, true);
    }
    // the reveal: the own pick in words and the right answer
    const v = viewFor(r, 'p0');
    assert.equal(v.game.reveal.mine.pickText, right.label);
    assert.equal(v.game.disco.truth, pickTruth(cat, song, r.game.disco));
    assert.equal(v.game.reveal.results.find((x) => x.id === 'p0').pickText, right.label);
  }
  // Jaartal ±5 is typed, judged with 5 years either way
  let r = until(room(['year5', 'parity'], ['Anouk'], 4), 'year5');
  const y = songOf(r).year;
  r = submitAnswer(r, 'p0', { guess: String(y - 5) });
  assert.equal(reveal(r).game.results.p0.correct, true);
  r = submitAnswer(r, 'p0', { guess: String(y + 6) });
  assert.equal(reveal(r).game.results.p0.correct, false);
});

test('weergave: de categorieën, het jaartal van vóór of na en het vorige jaar; niets van het lopende nummer', () => {
  for (const cat of ['decade', 'pivot', 'order', 'words', 'parity', 'year5']) {
    const r = until(room(ALL, ['Anouk', 'Bram'], 13), cat);
    const song = songOf(r);
    for (const pid of ['p0', 'p1', '!spectator']) {
      const v = viewFor(r, pid);
      const d = v.game.disco;
      assert.deepEqual(d.cats, ALL);
      assert.equal(d.cat, cat);
      assert.equal(d.truth, null, 'het goede antwoord pas na de onthulling');
      assert.equal(d.pivot, cat === 'pivot' ? r.game.disco.pivot : null);
      assert.equal(d.prevYear, cat === 'order' ? r.game.disco.prevYear : null);
      const text = JSON.stringify({ ...v, game: { ...v.game, disco: { ...d, pivot: null } } });
      assert.ok(!text.includes(song.title) && !text.includes(song.artist) && !text.includes(song.id), `${cat}: geen titel, artiest of id`);
      // the year: only stamped squares of earlier rounds and the previous song carry years
      if (cat !== 'order') assert.ok(!new RegExp(`\\b${song.year}\\b`).test(text.replace(/"marks":\[[^\]]*\]/g, '')), `${cat}: geen jaartal van het lopende nummer`);
      assert.equal(v.game.reveal, null);
    }
  }
});

test('laat instappen en terugzetten: dezelfde categorieën als bij de start', () => {
  let r = room(['exact', 'decade', 'words'], ['Anouk', 'Bram'], 5);
  r = setSettings({ ...r, phase: 'won' }, { cats: ['title', 'artist'] });
  r = { ...r, phase: 'answering' };
  assert.deepEqual(r.game.disco.cats, ['exact', 'decade', 'words'], 'de instelling verandert het lopende spel niet');
  r = addPlayer(r, { id: 'p9', name: 'Later' });
  r = lateStart(r, 'p9');
  assert.ok(isValidCard(r.game.per.p9.card, ['exact', 'decade', 'words']));
  assert.ok(isValidRoom(r));
  // a stored game with a card of another set is refused
  const bad = { ...r, game: { ...r.game, disco: { ...r.game.disco, cats: ['exact', 'decade', 'parity'] } } };
  assert.equal(isValidRoom(bad), false);
  assert.equal(isValidRoom({ ...r, game: { ...r.game, disco: { ...r.game.disco, cats: ['decade', 'exact', 'words'] } } }), false, 'niet genormaliseerd');
});

test('oude opgeslagen spellen: zonder cats de klassieke vier; met "decade" zonder cats terug naar de lobby; met cats speelt decade gewoon', () => {
  // a game stored by protocol 5: no disco.cats, no settings.cats, classic cards
  let r = room(CLASSIC_KEYS, ['Anouk', 'Bram'], 9);
  const { cats: _c, ...oldDisco } = r.game.disco;
  const { cats: _s, ...oldSettings } = r.settings;
  const old = { ...r, settings: oldSettings, game: { ...r.game, disco: oldDisco } };
  assert.deepEqual(gameCats(old.game), CLASSIC_KEYS);
  assert.equal(migrateRoom(old), old, 'een spel met de vier blijft gewoon lopen');
  assert.ok(isValidRoom(old));
  // it plays on: rounds, a late joiner, the ball
  let g = old;
  for (let i = 0; i < 6; i++) {
    assert.ok(CLASSIC_KEYS.includes(g.game.disco.cat));
    g = nextRound(reveal(g), { now: 10 + i });
  }
  g = lateStart(addPlayer(g, { id: 'p7', name: 'Laat' }), 'p7');
  assert.ok(isValidCard(g.game.per.p7.card, CLASSIC_KEYS));
  // the server's stored state: settings without cats keep the four
  const state = migrateState({ v: 1, code: 'ABCD', createdAt: 1, lastActive: 1, claimed: true, ownerId: 'o1', ownerName: 'X', leaderId: 'o1', leaderAwaySince: 1, members: {}, room: old });
  assert.deepEqual(state.room.settings.cats, CLASSIC_KEYS);
  assert.equal(state.room.phase, 'answering');
  const lobbyState = migrateState({ v: 1, code: 'ABCD', createdAt: 1, lastActive: 1, claimed: true, ownerId: 'o1', ownerName: 'X', leaderId: 'o1', leaderAwaySince: 1, members: {}, room: { ...createRoom({ code: 'ABCD' }), settings: { game: 'disco', win: 'line1' } } });
  assert.deepEqual(lobbyState.room.settings.cats, CLASSIC_KEYS, 'een opgeslagen lobby zonder cats: de vier');
  // the Decennium of protocol 4 (no cats, a decade square): to the lobby
  const p0 = old.game.per.p0;
  const ancient = { ...old, game: { ...old.game, per: { ...old.game.per, p0: { ...p0, card: p0.card.map((k) => (k === 'exact' ? 'decade' : k)) } } } };
  assert.equal(migrateRoom(ancient).phase, 'lobby');
  // a new game with Decennium: decade is a real category, nothing happens
  const fresh = until(room(['decade', 'title'], ['Anouk'], 2), 'decade');
  assert.equal(migrateRoom(fresh), fresh);
  assert.ok(isValidRoom(fresh));
});
