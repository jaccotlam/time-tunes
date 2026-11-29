// Pure logic for TimeTunesr Bingo. No DOM access: shared between the browser
// (app and print page) and the Node test runner (`npm test`).
import { seededRandom, shuffle, MIN_PLAYERS, MAX_PLAYERS } from './logic.js';
import { normalizeTitle } from './spotify-match.js';

export { MIN_PLAYERS, MAX_PLAYERS };
export const SIZES = [3, 4];
export const DEFAULT_SIZE = 4;
export const YEAR_MARGIN = 2;

/**
 * All square types. `tier`: 1 = makkelijk (ruime periode), 2 = gemiddeld,
 * 3 = moeilijk. `check(year, guess)` returns true/false, or null when the group
 * has to judge (artist / title).
 */
export const SQUARES = {
  d60: { kind: 'decade', label: 'Jaren 60 of ouder', short: 'Jaren 60', sub: 'of ouder', range: 't/m 1969', tier: 2, check: (y) => y < 1970 },
  d70: { kind: 'decade', label: 'Jaren 70', sub: '1970–1979', tier: 2, check: (y) => y >= 1970 && y < 1980 },
  d80: { kind: 'decade', label: 'Jaren 80', sub: '1980–1989', tier: 2, check: (y) => y >= 1980 && y < 1990 },
  d90: { kind: 'decade', label: 'Jaren 90', sub: '1990–1999', tier: 2, check: (y) => y >= 1990 && y < 2000 },
  d00: { kind: 'decade', label: 'Jaren 00', sub: '2000–2009', tier: 2, check: (y) => y >= 2000 && y < 2010 },
  d10: { kind: 'decade', label: 'Jaren 10 of nieuwer', short: 'Jaren 10', sub: 'of nieuwer', range: 'vanaf 2010', tier: 2, check: (y) => y >= 2010 },
  pre80: { kind: 'period', label: 'Vóór 1980', sub: 't/m 1979', tier: 1, check: (y) => y < 1980 },
  pre00: { kind: 'period', label: 'Vóór 2000', sub: 't/m 1999', tier: 1, check: (y) => y < 2000 },
  from90: { kind: 'period', label: 'Vanaf 1990', sub: '1990 of later', tier: 1, check: (y) => y >= 1990 },
  from00: { kind: 'period', label: 'Vanaf 2000', sub: '2000 of later', tier: 1, check: (y) => y >= 2000 },
  year: { kind: 'year', label: 'Jaar ±2', sub: 'noem het jaartal', tier: 3, check: (y, g) => Number.isInteger(g) && Math.abs(g - y) <= YEAR_MARGIN },
  artist: { kind: 'artist', label: 'Artiest', sub: 'noem de artiest', tier: 2, check: () => null },
  title: { kind: 'title', label: 'Titel', sub: 'noem de titel', tier: 2, check: () => null },
};
export const DECADES = ['d60', 'd70', 'd80', 'd90', 'd00', 'd10'];
export const PERIODS = ['pre80', 'pre00', 'from90', 'from00'];

/* ---------- more categories ("Samen spelen": the spelleider picks them in the room) ---------- */

const yy = (year) => String(year).slice(2);
/** Number of words in the core of a title ("Song (Live) - Remaster" = 1). */
export const titleWords = (title) => normalizeTitle(String(title || '')).split(' ').filter(Boolean).length;

// The newest decades apart (the classic `d10` = "Jaren 10 of nieuwer" stays for printed cards).
SQUARES.d10s = { kind: 'decade', label: 'Jaren 10', sub: '2010–2019', tier: 2, check: (y) => y >= 2010 && y < 2020 };
SQUARES.d20 = { kind: 'decade', label: 'Jaren 20 of nieuwer', short: 'Jaren 20', sub: 'of nieuwer', range: 'vanaf 2020', tier: 2, check: (y) => y >= 2020 };
/** Every decade, oldest first: the choices of "Raad het decennium" (always all of them). */
export const DECADE_CHOICES = ['d60', 'd70', 'd80', 'd90', 'd00', 'd10s', 'd20'];

// Wide periods on every five years ("Vóór 2015", "Vanaf 2020").
for (let y = 1970; y <= 2025; y += 5) {
  if (!SQUARES[`pre${yy(y)}`]) SQUARES[`pre${yy(y)}`] = { kind: 'period', label: `Vóór ${y}`, sub: `t/m ${y - 1}`, tier: 1, check: (v) => v < y };
  if (!SQUARES[`from${yy(y)}`]) SQUARES[`from${yy(y)}`] = { kind: 'period', label: `Vanaf ${y}`, sub: `${y} of later`, tier: 1, check: (v) => v >= y };
}
/** Period squares on a decade border, and the ones halfway a decade. */
export const PERIODS_WHOLE = [];
export const PERIODS_HALF = [];
for (let y = 1970; y <= 2025; y += 5) (y % 10 === 0 ? PERIODS_WHOLE : PERIODS_HALF).push(`pre${yy(y)}`, `from${yy(y)}`);

// Five years ("2015–2019").
export const HALVES = [];
for (let y = 1960; y <= 2025; y += 5) {
  SQUARES[`h${yy(y)}`] = { kind: 'half', label: `${y}–${y + 4}`, sub: 'vijf jaar', range: `${y} t/m ${y + 4}`, tier: 2, check: (v) => v >= y && v < y + 5 };
  HALVES.push(`h${yy(y)}`);
}

Object.assign(SQUARES, {
  // the player picks the decade from all decades
  dguess: { kind: 'dguess', label: 'Decennium', sub: 'kies het decennium', tier: 2, input: 'decade', check: (y, g) => DECADE_CHOICES.includes(g) && SQUARES[g].check(y) },
  yearx: { kind: 'year', label: 'Exact jaar', sub: 'precies goed', tier: 3, input: 'year', check: (y, g) => Number.isInteger(g) && g === y },
  older: { kind: 'order', label: 'Ouder dan vorige', short: 'Ouder', sub: 'dan het vorige nummer', range: 'ouder dan (of even oud als) het vorige nummer', tier: 2, needsPrev: true, check: (y, g, c) => Number.isFinite(c?.prevYear) && y <= c.prevYear },
  newer: { kind: 'order', label: 'Nieuwer dan vorige', short: 'Nieuwer', sub: 'dan het vorige nummer', range: 'nieuwer dan (of even oud als) het vorige nummer', tier: 2, needsPrev: true, check: (y, g, c) => Number.isFinite(c?.prevYear) && y >= c.prevYear },
  even: { kind: 'parity', label: 'Even jaar', sub: 'bv. 2018', range: 'een even jaartal', tier: 2, check: (y) => y % 2 === 0 },
  odd: { kind: 'parity', label: 'Oneven jaar', sub: 'bv. 2019', range: 'een oneven jaartal', tier: 2, check: (y) => Math.abs(y % 2) === 1 },
  w1: { kind: 'words', label: 'Titel: 1 woord', short: 'Titel', sub: 'van 1 woord', range: 'de titel is één woord', tier: 2, check: (y, g, c) => titleWords(c?.title) === 1 },
  w3: { kind: 'words', label: 'Titel: 3+ woorden', short: 'Titel', sub: '3 woorden of meer', range: 'de titel heeft drie woorden of meer', tier: 2, check: (y, g, c) => titleWords(c?.title) >= 3 },
});
SQUARES.year.input = 'year';
SQUARES.artist.input = 'text';
SQUARES.title.input = 'text';

/**
 * The categories a spelleider can put on the cards. `weight`: share of a card (the classic
 * five add up to a 4×4 card); `max`: most squares of this category on a 3×3 / 4×4 card.
 */
export const CATEGORIES = [
  { id: 'period', label: 'Ruime periode', hint: 'Vóór 2000, Vanaf 2015', weight: 4, max: { 3: 2, 4: 4 } },
  { id: 'decade', label: 'Vast decennium', hint: 'Jaren 90, Jaren 20', weight: 6, max: { 3: 4, 4: 6 } },
  { id: 'half', label: 'Vijf jaar', hint: '2015–2019', weight: 2, max: { 3: 2, 4: 3 } },
  { id: 'dguess', label: 'Raad het decennium', hint: 'kies uit alle decennia', weight: 2, max: { 3: 2, 4: 3 } },
  { id: 'year', label: 'Jaar ±2', hint: 'noem het jaartal', weight: 2, max: { 3: 1, 4: 2 } },
  { id: 'yearx', label: 'Exact jaar', hint: 'precies het jaartal', weight: 1, max: { 3: 1, 4: 1 } },
  { id: 'artist', label: 'Artiest', hint: 'typ de artiest', weight: 2, max: { 3: 1, 4: 2 } },
  { id: 'title', label: 'Titel', hint: 'typ de titel', weight: 2, max: { 3: 1, 4: 2 } },
  { id: 'order', label: 'Ouder of nieuwer', hint: 'dan het vorige nummer', weight: 2, max: { 3: 2, 4: 2 } },
  { id: 'parity', label: 'Even of oneven jaar', hint: 'gokje', weight: 1, max: { 3: 1, 4: 2 } },
  { id: 'words', label: 'Lengte van de titel', hint: '1 woord, of 3 en meer', weight: 1, max: { 3: 1, 4: 2 } },
];
export const CATEGORY_IDS = CATEGORIES.map((c) => c.id);
/** The five of the printed cards. */
export const CLASSIC_CATEGORIES = ['period', 'decade', 'year', 'artist', 'title'];
export const DEFAULT_CATEGORIES = ['period', 'decade', 'half', 'dguess', 'year', 'artist', 'title', 'order'];

/** A clean list of category ids (known ones, in the fixed order); the default when nothing is left. */
export function normalizeCategories(list) {
  const want = Array.isArray(list) ? list : [];
  const out = CATEGORY_IDS.filter((id) => want.includes(id));
  return out.length ? out : DEFAULT_CATEGORIES.slice();
}

const share = (years, key) => years.filter((y) => SQUARES[key].check(y)).length / Math.max(1, years.length);

/** Keys whose share of the songs lies in [lo, hi]; never fewer than `min` (then the ones closest to `mid`). */
function liveKeys(keys, years, { lo, hi, min, mid }) {
  if (!years.length) return keys.slice();
  const live = keys.filter((k) => share(years, k) >= lo && share(years, k) <= hi);
  if (live.length >= min) return live;
  const rest = keys.filter((k) => !live.includes(k) && share(years, k) > 0 && share(years, k) < 1)
    .sort((a, b) => Math.abs(share(years, a) - mid) - Math.abs(share(years, b) - mid));
  return [...live, ...rest.slice(0, min - live.length)];
}

/**
 * Which squares fit this music, per category. Squares for years that hardly occur in the songs
 * are left out, so a list with mostly recent songs gets "Jaren 10", "Jaren 20", "2015–2019",
 * "Vanaf 2020" instead of squares nobody can ever stamp. `songs`: [{year, title}].
 */
export function buildPalette(cats, songs = []) {
  const years = songs.map((c) => Number(c.year)).filter(Number.isFinite);
  const out = {};
  for (const id of normalizeCategories(cats)) {
    let keys;
    if (id === 'period') {
      keys = liveKeys(PERIODS_WHOLE, years, { lo: 0.2, hi: 0.8, min: 0, mid: 0.5 });
      if (keys.length < 3) keys = liveKeys([...PERIODS_WHOLE, ...PERIODS_HALF], years, { lo: 0.2, hi: 0.8, min: 2, mid: 0.5 });
    } else if (id === 'decade') keys = liveKeys(DECADE_CHOICES, years, { lo: 0.06, hi: 1, min: 1, mid: 1 });
    else if (id === 'half') keys = liveKeys(HALVES, years, { lo: 0.06, hi: 1, min: 1, mid: 1 });
    else if (id === 'order') keys = ['older', 'newer'];
    else if (id === 'parity') keys = ['even', 'odd'];
    else if (id === 'words') {
      const n = Math.max(1, songs.length);
      keys = songs.length ? ['w1', 'w3'].filter((k) => { const f = songs.filter((c) => SQUARES[k].check(0, null, c)).length / n; return f >= 0.1 && f <= 0.9; }) : ['w1', 'w3'];
    } else keys = [id];
    if (keys.length) out[id] = keys;
  }
  if (!Object.keys(out).length) out.dguess = ['dguess'];
  return out;
}

/**
 * How many squares of each category on a card of `size`: every chosen category at least once,
 * the rest by weight within each maximum. More categories than squares: a random pick per card.
 */
export function categoryCounts(palette, size, rand = Math.random) {
  const cells = size * size;
  let ids = CATEGORY_IDS.filter((id) => palette[id]?.length);
  if (ids.length > cells) { const keep = shuffle(ids, rand).slice(0, cells); ids = ids.filter((id) => keep.includes(id)); }
  const meta = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
  // a category with one or two squares to choose from does not fill half the card
  const cap = (id) => Math.max(1, Math.min(meta[id].max[size], ['period', 'decade', 'half'].includes(id) ? palette[id].length * (size === 4 ? 2 : 1) : Infinity));
  const total = ids.reduce((a, id) => a + meta[id].weight, 0);
  const ideal = Object.fromEntries(ids.map((id) => [id, (cells * meta[id].weight) / total]));
  const counts = Object.fromEntries(ids.map((id) => [id, Math.max(1, Math.min(cap(id), Math.floor(ideal[id])))]));
  const sum = () => ids.reduce((a, id) => a + counts[id], 0);
  const byGap = (sign) => ids.slice().sort((a, b) => sign * ((ideal[b] - counts[b]) - (ideal[a] - counts[a])) || meta[b].weight - meta[a].weight);
  while (sum() < cells) {
    const id = byGap(1).find((x) => counts[x] < cap(x));
    if (!id) break;
    counts[id]++;
  }
  while (sum() > cells) counts[byGap(-1).find((x) => counts[x] > 1)]--;
  // every maximum reached (few categories chosen): the rest goes round by weight
  const order = ids.slice().sort((a, b) => meta[b].weight - meta[a].weight);
  for (let i = 0; sum() < cells; i++) counts[order[i % order.length]]++;
  return counts;
}

/**
 * One random card from the chosen categories (see buildPalette). Lines mix easy and hard
 * squares as on the classic card where that is possible; with few categories the limits widen.
 */
export function generateCardFrom(palette, size = DEFAULT_SIZE, rand = Math.random) {
  if (!SIZES.includes(size)) throw new Error('Kies 3×3 of 4×4.');
  const counts = categoryCounts(palette, size, rand);
  const keys = [];
  for (const [id, n] of Object.entries(counts)) {
    const pool = [];
    while (pool.length < n) pool.push(...shuffle(palette[id], rand));
    keys.push(...pool.slice(0, n));
  }
  const group = (key) => (SQUARES[key].tier === 1 ? 'easy' : SQUARES[key].tier === 3 ? 'hard' : SQUARES[key].kind);
  const allLines = lines(size);
  const cellLines = Array.from({ length: size * size }, (_, i) => allLines.filter((l) => l.includes(i)));
  for (let extra = 0; extra <= size; extra++) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const card = Array(size * size).fill(null);
      let ok = true;
      // squares of the biggest groups first: they are the hardest to spread
      const order = shuffle(keys, rand).sort((a, b) => keys.filter((k) => group(k) === group(b)).length - keys.filter((k) => group(k) === group(a)).length);
      for (const key of order) {
        const g = group(key);
        const total = keys.filter((k) => group(k) === g).length;
        // spread every group over the lines; never the same square twice in a line while that can be avoided
        const limit = Math.max(1, Math.ceil(total / size)) + extra;
        const options = card.map((k, i) => i).filter((i) => card[i] == null && cellLines[i].every((l) => {
          const inLine = l.filter((j) => card[j]);
          return inLine.filter((j) => group(card[j]) === g).length < limit && (extra > 0 || !inLine.some((j) => card[j] === key));
        }));
        if (!options.length) { ok = false; break; }
        card[options[Math.floor(rand() * options.length)]] = key;
      }
      if (ok) return card;
    }
  }
  return shuffle(keys, rand);
}

/**
 * How many squares of each kind a card gets. Tuned with a simulation against
 * app/data/deck.json (players who place ~60% of the songs in the right decade):
 * a 4-player game on 4×4 ends after 8 rounds on average (10% of games within
 * 6, 90% within 10, never before round 4); 3×3 after about 4 rounds.
 */
export const MIX = {
  3: { period: 2, decade: 4, year: 1, artist: 1, title: 1 },
  4: { period: 4, decade: 6, year: 2, artist: 2, title: 2 },
};

/** Row, column and diagonal index lists of an n×n grid. */
export function lines(size) {
  const out = [];
  for (let r = 0; r < size; r++) out.push(Array.from({ length: size }, (_, c) => r * size + c));
  for (let c = 0; c < size; c++) out.push(Array.from({ length: size }, (_, r) => r * size + c));
  out.push(Array.from({ length: size }, (_, i) => i * size + i));
  out.push(Array.from({ length: size }, (_, i) => i * size + (size - 1 - i)));
  return out;
}

/** Max. easy (period) squares per row/column/diagonal. */
export const MAX_EASY_PER_LINE = { 3: 1, 4: 1 };

/**
 * A layout is fair when every row, column and diagonal mixes easy and harder
 * squares: at most MAX_EASY_PER_LINE period squares, at most one "Jaar ±2",
 * and never the same group-judged square (Artiest/Titel) twice.
 */
export function isBalanced(card, size) {
  return lines(size).every((line) => {
    const keys = line.map((i) => card[i]);
    const tier = (t) => keys.filter((k) => SQUARES[k].tier === t).length;
    const count = (k) => keys.filter((x) => x === k).length;
    return tier(1) <= MAX_EASY_PER_LINE[size] && tier(3) <= 1 && count('artist') <= 1 && count('title') <= 1;
  });
}

function pickKeys(size, rand) {
  const mix = MIX[size];
  const keys = [];
  keys.push(...shuffle(PERIODS, rand).slice(0, mix.period));
  const decades = [];
  while (decades.length < mix.decade) decades.push(...shuffle(DECADES, rand));
  keys.push(...decades.slice(0, mix.decade));
  for (const k of ['year', 'artist', 'title']) for (let i = 0; i < mix[k]; i++) keys.push(k);
  return keys;
}

/** Which limit group a square counts towards inside one line. */
const groupOf = (key) => (SQUARES[key].tier === 1 ? 'easy' : SQUARES[key].tier === 3 ? 'hard' : key === 'artist' || key === 'title' ? key : null);

/** One random, balanced bingo card (array of square keys, row by row). */
export function generateCard(size = DEFAULT_SIZE, rand = Math.random) {
  if (!SIZES.includes(size)) throw new Error('Kies 3×3 of 4×4.');
  const keys = pickKeys(size, rand);
  const limits = { easy: MAX_EASY_PER_LINE[size], hard: 1, artist: 1, title: 1 };
  const allLines = lines(size);
  const cellLines = Array.from({ length: size * size }, (_, i) => allLines.filter((l) => l.includes(i)));
  // Constrained squares first (random cell that keeps every line within its limit), decades fill the rest.
  const constrained = keys.filter((k) => groupOf(k));
  const free = keys.filter((k) => !groupOf(k));
  for (let attempt = 0; attempt < 500; attempt++) {
    const card = Array(size * size).fill(null);
    let ok = true;
    for (const key of shuffle(constrained, rand)) {
      const g = groupOf(key);
      const options = card.map((k, i) => i).filter((i) => card[i] == null &&
        cellLines[i].every((l) => l.filter((j) => card[j] && groupOf(card[j]) === g).length < limits[g]));
      if (!options.length) { ok = false; break; }
      card[options[Math.floor(rand() * options.length)]] = key;
    }
    if (!ok) continue;
    const rest = shuffle(free, rand);
    for (let i = 0; i < card.length; i++) if (card[i] == null) card[i] = rest.pop();
    if (isBalanced(card, size)) return card;
  }
  throw new Error('Kon geen evenwichtige bingokaart maken.');
}

export const cardSignature = (card) => card.join(',');

/** `count` different cards from one seed (same seed -> same cards). */
export function generateCards(count, size = DEFAULT_SIZE, seed = Date.now()) {
  const rand = seededRandom(seed);
  const out = [];
  const seen = new Set();
  let guard = 0;
  while (out.length < count && guard++ < count * 200) {
    const card = generateCard(size, rand);
    const sig = cardSignature(card);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(card);
  }
  if (out.length < count) throw new Error('Kon niet genoeg verschillende bingokaarten maken.');
  return out;
}

/** Does a claim on square `key` hold for a song from `year`? null = group decides. */
export function checkSquare(key, year, guess, ctx = null) {
  const sq = SQUARES[key];
  if (!sq) return false;
  const g = guess == null || guess === '' ? null : sq.input === 'decade' ? String(guess) : Number(guess);
  return sq.check(Number(year), g, ctx);
}

/** A typed year is usable when it is a whole number between 1900 and 2100. */
export function parseYearGuess(value) {
  const s = String(value ?? '').trim();
  if (!/^\d{4}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1900 && n <= 2100 ? n : null;
}

/** First complete line on `marks` (array of stamped card ids / null), or null. */
export function findBingo(marks, size) {
  return lines(size).find((line) => line.every((i) => marks[i] != null)) || null;
}

export const markCount = (marks) => marks.filter((m) => m != null).length;

/** Most squares stamped in any single line (for the progress overview). */
export function bestLine(marks, size) {
  return Math.max(...lines(size).map((line) => line.filter((i) => marks[i] != null).length));
}

/**
 * Create a new bingo game.
 * @param {{names: string[], size?: number, cards: {id:string, year:number}[], seed?: number}} opts
 */
export function createBingo({ names, size = DEFAULT_SIZE, cards, seed = Date.now() }) {
  const cleanNames = (names || []).map((n, i) => (String(n || '').trim() || `Speler ${i + 1}`).slice(0, 24));
  if (cleanNames.length < MIN_PLAYERS || cleanNames.length > MAX_PLAYERS) {
    throw new Error(`Kies ${MIN_PLAYERS} tot ${MAX_PLAYERS} spelers.`);
  }
  const n = SIZES.includes(Number(size)) ? Number(size) : DEFAULT_SIZE;
  const valid = (cards || []).filter((c) => c && c.id != null && Number.isFinite(c.year));
  if (valid.length < cleanNames.length) throw new Error('Er staan te weinig kaarten in het deck.');
  const rand = seededRandom(seed);
  const grids = [];
  const seen = new Set();
  for (let guard = 0; grids.length < cleanNames.length && guard < 1000; guard++) {
    const g = generateCard(n, rand);
    if (seen.has(cardSignature(g))) continue;
    seen.add(cardSignature(g));
    grids.push(g);
  }
  return {
    v: 1,
    game: 'bingo',
    size: n,
    seed,
    players: cleanNames.map((name, i) => ({ name, card: grids[i], marks: Array(n * n).fill(null) })),
    current: 0,
    round: 1,
    pile: shuffle(valid.map((c) => c.id), rand),
    years: Object.fromEntries(valid.map((c) => [c.id, c.year])),
    phase: 'turn', // 'turn' -> 'reveal' (-> 'judge' -> 'reveal') -> 'turn' | 'won'
    currentCard: null,
    last: null,
    winners: [],
    winLine: null,
  };
}

/** Draw the next song for the current player. */
export function startBingoTurn(state) {
  if (state.phase === 'won' || state.currentCard) return state;
  if (state.pile.length === 0) return finishBingoByEmptyPile(state);
  const pile = state.pile.slice();
  const currentCard = pile.shift();
  return { ...state, pile, currentCard, phase: 'turn', last: null };
}

/** Can the current player claim square `index` (open, and a valid guess for "Jaar ±2")? */
export function canClaim(state, index, guess) {
  if (state.phase !== 'turn' || !state.currentCard) return false;
  const p = state.players[state.current];
  if (!Number.isInteger(index) || index < 0 || index >= p.card.length) return false;
  if (p.marks[index] != null) return false;
  if (p.card[index] === 'year' && parseYearGuess(guess) == null) return false;
  return true;
}

function applyResult(state, correct) {
  const last = { ...state.last, correct };
  let players = state.players;
  let { phase, winners, winLine } = state;
  phase = 'reveal';
  if (correct) {
    players = state.players.map((pl, i) => {
      if (i !== last.player) return pl;
      const marks = pl.marks.slice();
      marks[last.index] = last.cardId;
      return { ...pl, marks };
    });
    const line = findBingo(players[last.player].marks, state.size);
    if (line) { phase = 'won'; winners = [last.player]; winLine = line; }
  }
  return { ...state, players, last, phase, winners, winLine };
}

/**
 * Claim square `index` for the current song. Year-based squares are decided at
 * once; artist/title squares go to phase 'judge' until the group decides.
 */
export function claimSquare(state, index, guess) {
  if (!canClaim(state, index, guess)) throw new Error('Dit vakje kun je nu niet kiezen.');
  const p = state.players[state.current];
  const key = p.card[index];
  const year = state.years[state.currentCard];
  const g = key === 'year' ? parseYearGuess(guess) : null;
  const last = { player: state.current, cardId: state.currentCard, index, key, guess: g, correct: null };
  const base = { ...state, currentCard: null, last };
  const verdict = checkSquare(key, year, g);
  if (verdict === null) return { ...base, phase: 'judge' };
  return applyResult(base, verdict);
}

/** The group's verdict on an artist/title claim. */
export function judgeClaim(state, ok) {
  if (state.phase !== 'judge' || !state.last) throw new Error('Er valt niets te beoordelen.');
  return applyResult(state, !!ok);
}

/** Next player after a reveal; ends the game when the songs are used up. */
export function nextBingoPlayer(state) {
  if (state.phase === 'won') return state;
  const current = (state.current + 1) % state.players.length;
  const round = current === 0 ? state.round + 1 : state.round;
  const s = { ...state, current, round, phase: 'turn', last: null, currentCard: null };
  if (s.pile.length === 0) return finishBingoByEmptyPile(s);
  return s;
}

/** Songs ran out: most stamped squares wins (ties share). */
export function finishBingoByEmptyPile(state) {
  const counts = state.players.map((p) => markCount(p.marks));
  const best = Math.max(...counts);
  const winners = counts.map((c, i) => (c === best ? i : -1)).filter((i) => i >= 0);
  return { ...state, phase: 'won', winners, winLine: null, currentCard: null, endedBy: 'pile' };
}

/** Shape check for a state restored from storage. */
export function isValidBingoState(s) {
  return !!(
    s && s.v === 1 && s.game === 'bingo' && SIZES.includes(s.size) &&
    Array.isArray(s.players) && s.players.length >= MIN_PLAYERS && s.players.length <= MAX_PLAYERS &&
    s.players.every((p) => p && typeof p.name === 'string' && Array.isArray(p.card) && Array.isArray(p.marks) &&
      p.card.length === s.size * s.size && p.marks.length === p.card.length && p.card.every((k) => SQUARES[k])) &&
    Array.isArray(s.pile) && s.years && typeof s.years === 'object' &&
    Number.isInteger(s.current) && s.current >= 0 && s.current < s.players.length &&
    ['turn', 'judge', 'reveal', 'won'].includes(s.phase) &&
    (s.phase !== 'judge' && s.phase !== 'reveal' ? true : !!s.last)
  );
}
