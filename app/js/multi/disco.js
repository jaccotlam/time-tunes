// "Discobingo": the fourth game of "Samen spelen" (room server only). Pure, no DOM, no
// network: the rules the server uses (via game.js) and `npm test` checks.
//
// Every player has a 5×5 card of categories with a free star in the centre. Each round a
// disco ball picks one category (balanced, see drawCategory); everybody answers that
// question about the song; who is right stamps one open square of that category on their
// own card. Win with 1 line, 2 lines or a full card (lines: rows, columns, diagonals).
import { seededRandom, shuffle } from '../logic.js';
import { YEAR_MARGIN } from '../bingo.js';
import { normalizeTitle } from '../spotify-match.js';

/**
 * The catalogue of categories, in this order everywhere (lobby tiles, legend, the bag). `color`
 * is the single source of truth (CSS mirrors it as `cssVar`). `kind` is how a player answers:
 * 'year' (types a year: `guess`), 'text' (types a name: `text`, a near miss is a doubt for the
 * spelleider) or 'pick' (taps one of a few buttons: `pick`, see pickOptions; never a doubt).
 * `question` is the one question on the phone, `hint` the line under it, `instruction` the
 * short line on the big screen. No genre: the genre of a song in the music data is too often
 * wrong to judge an answer by.
 */
export const CATEGORIES = [
  // the year categories must never be confused: other colour, figure, name and hint
  {
    key: 'exact', label: 'Exact jaar', short: 'Exact jaar', color: '#4fb3ff', cssVar: '--cat-exact', kind: 'year',
    question: 'In welk jaar kwam dit uit? Precies goed!', hint: 'Precies het jaar: geen marge', instruction: 'Typ het jaartal: precies goed',
  },
  {
    key: 'artist', label: 'Artiest / band', short: 'Artiest', color: '#ff5fa8', cssVar: '--cat-artist', kind: 'text',
    question: 'Wie zingt of speelt dit?', hint: 'Kleine typefouten mogen', instruction: 'Typ de artiest of band',
  },
  {
    key: 'year', label: 'Jaartal (±2)', short: 'Jaartal', color: '#ffc649', cssVar: '--cat-year', kind: 'year',
    question: 'Uit welk jaar? 2 jaar ernaast mag', hint: '2 jaar ernaast mag', instruction: 'Typ het jaartal: 2 jaar ernaast mag',
  },
  {
    key: 'title', label: 'Titel', short: 'Titel', color: '#2ed3c0', cssVar: '--cat-title', kind: 'text',
    question: 'Hoe heet dit nummer?', hint: 'Kleine typefouten mogen', instruction: 'Typ de titel van het nummer',
  },
  {
    key: 'decade', label: 'Decennium', short: 'Decennium', color: '#b58cff', cssVar: '--cat-decade', kind: 'pick',
    question: 'Uit welk decennium komt dit nummer?', hint: 'Tik op het goede decennium', instruction: 'Kies het decennium',
  },
  {
    key: 'year5', label: 'Jaartal (±5)', short: 'Jaartal ±5', color: '#ff9142', cssVar: '--cat-year5', kind: 'year',
    question: 'Uit welk jaar? 5 jaar ernaast mag', hint: '5 jaar ernaast mag', instruction: 'Typ het jaartal: 5 jaar ernaast mag',
  },
  {
    key: 'pivot', label: 'Vóór of na', short: 'Vóór of na', color: '#9be15d', cssVar: '--cat-pivot', kind: 'pick',
    question: 'Is dit nummer van vóór dit jaar, of van dit jaar of later?', hint: 'Tik op je antwoord', instruction: 'Vóór of na het jaar op het scherm?',
  },
  {
    key: 'order', label: 'Ouder of nieuwer', short: 'Ouder/nieuwer', color: '#ff6b6b', cssVar: '--cat-order', kind: 'pick',
    question: 'Is dit nummer ouder of nieuwer dan het vorige?', hint: 'Even oud telt als goed', instruction: 'Ouder of nieuwer dan het vorige nummer?',
  },
  {
    key: 'words', label: 'Woorden in de titel', short: 'Woorden', color: '#d4dbe9', cssVar: '--cat-words', kind: 'pick',
    question: 'Hoeveel woorden heeft de titel?', hint: 'Zonder wat tussen haakjes staat', instruction: 'Hoeveel woorden heeft de titel?',
  },
  {
    key: 'parity', label: 'Even of oneven jaar', short: 'Even/oneven', color: '#d9a46a', cssVar: '--cat-parity', kind: 'pick',
    question: 'Kwam dit uit in een even of een oneven jaar?', hint: 'Gokje: 50 procent kans', instruction: 'Even of oneven jaar?',
  },
];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryOf = (key) => CATEGORIES.find((c) => c.key === key) || null;
/** The four categories of a game from before the catalogue (a stored room or game without `cats`). */
export const CLASSIC_KEYS = ['exact', 'artist', 'year', 'title'];
/** What a new room starts with. */
export const DEFAULT_CATS = ['exact', 'artist', 'year', 'title', 'decade'];
/** The spelleider ticks at least this many (no maximum). */
export const MIN_CATS = 2;
/** A category nobody can answer in round 1 (there is no previous song yet). */
export const NEEDS_PREVIOUS = ['order'];

/**
 * Categories as the room keeps them: known keys only, each once, in catalogue order. Fewer than
 * MIN_CATS (or not a list): `fallback`.
 */
export function normalizeCats(list, fallback = DEFAULT_CATS) {
  if (!Array.isArray(list)) return fallback.slice();
  const set = new Set(list.map(String));
  const out = CATEGORY_KEYS.filter((k) => set.has(k));
  return out.length >= MIN_CATS ? out : fallback.slice();
}
/** Is this exactly a normalised list of categories (what a stored game must carry)? */
export const isCatList = (list) => Array.isArray(list) && list.length >= MIN_CATS && normalizeCats(list, []).join() === list.join();

export const SIZE = 5;
export const CELLS = SIZE * SIZE;
/** The free star in the middle: stamped from the start, of no category. */
export const CENTER = 12;
export const CENTER_KEY = 'free';
/** Squares of each category with the four classic categories (24 over 4). */
export const PER_CATEGORY = 6;
/** No row, column or diagonal holds more than this many squares of one category (4 categories or more). */
export const MAX_SAME_PER_LINE = 2;
/**
 * The spread rule for a set of `n` categories: 2 per line from 4 categories on; with 2 or 3
 * (8 or 12 squares each) 3, so a card is always found quickly (2 of 3 categories in a line of
 * five leaves almost no room).
 */
export const maxPerLine = (n) => (n <= 3 ? 3 : MAX_SAME_PER_LINE);
/** How many squares each category gets: 24 spread as evenly as possible ({ base, extra }: `extra` categories get base + 1). */
export const squareCounts = (n) => ({ base: Math.floor((CELLS - 1) / n), extra: (CELLS - 1) % n });
/** Songs needed to start a game (one per square, so a full card is possible). */
export const DISCO_MIN_SONGS = 25;
/** How long the ball spins on the phones (ms); a phone that loads later than this skips the animation. */
export const SPIN_MS = 4000;
/** "Eerste bingo bij": 1 line (default), 2 lines, full card; after a bingo the leader may go on to a higher goal. */
export const WINS = ['line1', 'line2', 'full'];
export const DEFAULT_WIN = 'line1';
export const WIN_LABELS = { line1: '1 lijn', line2: '2 lijnen', full: 'Volle kaart' };
/** A late joiner never gets more than this many stamped squares in one line. */
export const LATE_MAX_PER_LINE = 3;
/** Value of a mark stamped for free (the centre, a late joiner's head start); same as game.js FREE. */
export const FREE_MARK = '*';

/** The 12 lines of the card (5 rows, 5 columns, 2 diagonals), as lists of cell indices. */
export const LINES = (() => {
  const out = [];
  for (let r = 0; r < SIZE; r++) out.push(Array.from({ length: SIZE }, (_, c) => r * SIZE + c));
  for (let c = 0; c < SIZE; c++) out.push(Array.from({ length: SIZE }, (_, r) => r * SIZE + c));
  out.push(Array.from({ length: SIZE }, (_, i) => i * SIZE + i));
  out.push(Array.from({ length: SIZE }, (_, i) => i * SIZE + (SIZE - 1 - i)));
  return out;
})();
const CELL_LINES = Array.from({ length: CELLS }, (_, i) => LINES.filter((l) => l.includes(i)));

export const normalizeWin = (w) => (WINS.includes(w) ? w : DEFAULT_WIN);
/** After a bingo on goal `win`: the goals the game may go on with (2 lines after 1, a full card after 1 or 2). */
export const nextGoals = (win) => WINS.slice(WINS.indexOf(normalizeWin(win)) + 1);
/** How long "everybody answered" waits before the reveal happens by itself (ms, server clock). */
export const AUTO_REVEAL_MS = 4000;
/** Automodus: how long the result (the score) stays in view before the next song starts by itself (ms). */
export const AUTO_NEXT_MS = 6000;
/**
 * Keys a game from before the catalogue (no `disco.cats`) can only hold when it was stored
 * before "Exact jaar" replaced the old "Decennium" (protocol 4): such a game can not go on (see
 * game.js migrateRoom). In a game that carries `disco.cats`, 'decade' is the real category again.
 */
export const OLD_CATEGORY_KEYS = ['decade'];

/* ---------- card ---------- */

/** Does a card keep the counts (24 spread evenly over `cats`) and the spread rule of that set? */
export function isValidCard(card, cats = CLASSIC_KEYS) {
  if (!Array.isArray(card) || card.length !== CELLS || card[CENTER] !== CENTER_KEY || !Array.isArray(cats) || cats.length < MIN_CATS) return false;
  const { base, extra } = squareCounts(cats.length);
  const n = cats.map((k) => card.filter((x) => x === k).length);
  if (n.some((x) => x !== base && x !== base + 1) || n.filter((x) => x === base + 1).length !== extra) return false;
  if (card.some((k, i) => i !== CENTER && !cats.includes(k))) return false;
  const max = maxPerLine(cats.length);
  return LINES.every((l) => cats.every((k) => l.filter((i) => card[i] === k).length <= max));
}

/**
 * One random card (array of 25 category keys, row by row, 'free' in the centre) for the set
 * `cats`. Which categories get one square more (24 not divisible) comes from `rand`; with the
 * four classic ones nothing is drawn for that, so their cards are the same as before. A depth
 * first fill with a random order of cells and categories: always finds a card, quickly.
 */
export function generateDiscoCard(rand = Math.random, cats = CLASSIC_KEYS) {
  const { base, extra } = squareCounts(cats.length);
  const more = new Set(extra ? shuffle(cats, rand).slice(0, extra) : []);
  const max = maxPerLine(cats.length);
  for (;;) {
    const card = Array(CELLS).fill(null);
    card[CENTER] = CENTER_KEY;
    const left = Object.fromEntries(cats.map((k) => [k, base + (more.has(k) ? 1 : 0)]));
    const order = shuffle(Array.from({ length: CELLS }, (_, i) => i).filter((i) => i !== CENTER), rand);
    const fits = (i, k) => CELL_LINES[i].every((l) => l.filter((j) => card[j] === k).length < max);
    let steps = 0;
    const fill = (n) => {
      if (n === order.length) return true;
      if (++steps > 20000) return false; // never seen; a fresh order below
      const i = order[n];
      for (const k of shuffle(cats, rand)) {
        if (!left[k] || !fits(i, k)) continue;
        card[i] = k; left[k]--;
        if (fill(n + 1)) return true;
        card[i] = null; left[k]++;
      }
      return false;
    };
    if (fill(0)) return card;
  }
}

export const discoSignature = (card) => card.join(',');

/** A card that differs from every signature in `taken` (a Set). */
export function uniqueDiscoCard(rand, taken = new Set(), cats = CLASSIC_KEYS) {
  let card;
  for (let guard = 0; guard < 500; guard++) {
    card = generateDiscoCard(rand, cats);
    if (!taken.has(discoSignature(card))) break;
  }
  return card;
}

/** Fresh marks: nothing stamped but the free centre. */
export function freshMarks() {
  const m = Array(CELLS).fill(null);
  m[CENTER] = FREE_MARK;
  return m;
}

/* ---------- lines and goals ---------- */

/** Every complete line on `marks` (stamped = not null). */
export const completeLines = (marks) => LINES.filter((l) => l.every((i) => marks[i] != null));

/** Stamped squares, the free centre not counted (the score when the songs run out). */
export const stampedCount = (marks) => marks.reduce((n, m, i) => n + (i !== CENTER && m != null ? 1 : 0), 0);

/** Most stamped squares in any one line (the centre counts). */
export const bestLineCount = (marks) => Math.max(...LINES.map((l) => l.filter((i) => marks[i] != null).length));

/** How many lines a goal needs (full card: all 12). */
export const linesNeeded = (win) => (win === 'line2' ? 2 : win === 'full' ? LINES.length : 1);

/** Has this card reached the goal? */
export function reachedGoal(marks, win) {
  if (win === 'full') return marks.every((m) => m != null);
  return completeLines(marks).length >= linesNeeded(win);
}

/**
 * The smallest number of squares a player still has to stamp to reach the goal (0 = reached).
 * 1 line: the open squares of the line with the fewest of them. 2 lines: the
 * cheapest pair of different lines, a square two lines share counted once (exact: all 66
 * pairs). Full card: every open square. The centre star and free stamps count as stamped.
 */
export function squaresToGo(marks, win) {
  const open = (i) => marks[i] == null;
  if (win === 'full') return marks.reduce((n, _, i) => n + (open(i) ? 1 : 0), 0);
  const gaps = LINES.map((l) => l.filter(open));
  if (win !== 'line2') return Math.min(...gaps.map((g) => g.length));
  let best = Infinity;
  for (let a = 0; a < gaps.length; a++) {
    for (let b = a + 1; b < gaps.length; b++) {
      const n = gaps[a].length + gaps[b].filter((i) => !gaps[a].includes(i)).length;
      if (n < best) best = n;
    }
  }
  return best;
}

/**
 * The cells to light up for a goal reached (or progress made): the complete lines, all
 * cells for a full card. Empty when nothing is complete.
 */
export function goalCells(marks, win) {
  if (win === 'full') return reachedGoal(marks, win) ? Array.from({ length: CELLS }, (_, i) => i) : [];
  return [...new Set(completeLines(marks).flat())].sort((a, b) => a - b);
}

/** Instead of a category: every colour (the "troostvakje"). */
export const ANY_CAT = '*';
/** Open squares of a category (or of ANY_CAT) on a card; the star is never one of them. */
export const openSquares = (card, marks, cat) => card.map((k, i) => i)
  .filter((i) => marks[i] == null && (cat === ANY_CAT ? card[i] !== CENTER_KEY : card[i] === cat));

/**
 * The square that helps most towards the goal, deterministic: the one that completes the
 * most lines, then the one in the fullest line, then the most progress over its lines,
 * then the lowest index. `cat` may be ANY_CAT. Null when no such square is open.
 */
export function bestSquare(card, marks, cat, win = DEFAULT_WIN) {
  const open = openSquares(card, marks, cat);
  let best = null;
  let bestKey = null;
  for (const i of open) {
    const after = marks.slice();
    after[i] = FREE_MARK;
    const counts = CELL_LINES[i].map((l) => l.filter((j) => after[j] != null).length);
    const key = [
      reachedGoal(after, win) ? 1 : 0,
      counts.filter((c) => c === SIZE).length,
      Math.max(...counts),
      counts.reduce((s, c) => s + c * c, 0),
    ];
    if (!bestKey || compareKeys(key, bestKey) > 0) { best = i; bestKey = key; }
  }
  return best;
}
function compareKeys(a, b) {
  for (let n = 0; n < a.length; n++) if (a[n] !== b[n]) return a[n] - b[n];
  return 0;
}

/**
 * Head start for a late joiner: `count` free stamps on random cells besides the centre,
 * never more than LATE_MAX_PER_LINE stamped in one line (the centre counts).
 */
export function lateMarks(count, rand) {
  const marks = freshMarks();
  let given = 0;
  for (const i of shuffle(Array.from({ length: CELLS }, (_, x) => x).filter((x) => x !== CENTER), rand)) {
    if (given >= count) break;
    marks[i] = FREE_MARK;
    if (bestLineCount(marks) > LATE_MAX_PER_LINE) { marks[i] = null; continue; }
    given++;
  }
  return marks;
}

/* ---------- years ---------- */

/** Jaartal: 2 years either side is still right. */
export const yearRight = (guess, year) => Number.isInteger(guess) && Math.abs(guess - Number(year)) <= YEAR_MARGIN;
/** Exact jaar: the release year itself, no margin. */
export const exactRight = (guess, year) => Number.isInteger(guess) && guess === Number(year);
/** Jaartal (±5): 5 years either side. */
export const YEAR5_MARGIN = 5;
export const year5Right = (guess, year) => Number.isInteger(guess) && Math.abs(guess - Number(year)) <= YEAR5_MARGIN;
/** Is a year guess right for a year category? */
export function yearGuessRight(cat, guess, year) {
  if (cat === 'exact') return exactRight(guess, year);
  if (cat === 'year5') return year5Right(guess, year);
  return yearRight(guess, year);
}

/* ---------- the button categories ---------- */

/**
 * Decennium: always all seven, whatever the music (a list of recent songs still shows the
 * sixties: the choice is the question). '60' holds everything before 1970, '20' 2020 and later.
 */
export const DECADES = [
  { value: '60', label: 'Jaren 60 of ouder', short: 'Jaren 60' },
  { value: '70', label: 'Jaren 70', short: 'Jaren 70' },
  { value: '80', label: 'Jaren 80', short: 'Jaren 80' },
  { value: '90', label: 'Jaren 90', short: 'Jaren 90' },
  { value: '00', label: 'Jaren 00', short: 'Jaren 00' },
  { value: '10', label: 'Jaren 10', short: 'Jaren 10' },
  { value: '20', label: 'Jaren 20 (2020+)', short: 'Jaren 20' },
];
/** The decade value of a year ('60' for every year before 1970, '20' from 2020). */
export function decadeOf(year) {
  const y = Number(year);
  if (y < 1970) return '60';
  if (y >= 2020) return '20';
  return String(Math.floor((y % 100) / 10) * 10).padStart(2, '0');
}

/**
 * Vóór of na: the year in the question, drawn per round from the game's seed: half the
 * rounds the song is older (the pivot 1 to 3 years after it), half it is of that year or later
 * (the pivot 0 to 4 years before it). Never after `maxYear` (this year: no pivot in the future;
 * then the song is "of that year or later"). `before` (true: the song is older than the pivot)
 * lets the caller share the two answers out over the rounds (the game does); without it the
 * side is drawn from the seed too.
 */
export function pivotYear(seed, round, year, maxYear = Infinity, before) {
  const y = Number(year);
  const rand = seededRandom(((seed >>> 0) ^ Math.imul((Number(round) || 0) + 1, 0x85ebca6b) ^ 0x7f4a7c15) >>> 0);
  const coin = rand() < 0.5; // always drawn, so the offsets do not depend on who picks the side
  const older = typeof before === 'boolean' ? before : coin;
  const after = y + 1 + Math.floor(rand() * 3);
  if (older && after <= maxYear) return after;
  return y - Math.floor(rand() * 5);
}

/**
 * Woorden in de titel: the words of the title's core (normalizeTitle: no brackets, no "feat.",
 * no " - Remaster"); a word written with dots or hyphens inside ("Y.M.C.A.", "Rock-a-Bye") counts
 * as one, "&" as a word ("and"). Never 0.
 */
export function titleWords(title) {
  const joined = String(title ?? '').replace(/([\p{L}\p{N}])[.\-\u2010\u2011](?=[\p{L}\p{N}])/gu, '$1');
  const core = normalizeTitle(joined);
  return Math.max(1, core ? core.split(' ').filter(Boolean).length : 1);
}
export const WORD_OPTIONS = [
  { value: '1', label: '1 woord' },
  { value: '2', label: '2 woorden' },
  { value: '3', label: '3 woorden' },
  { value: '4', label: '4 of meer' },
];
const wordsValue = (n) => String(Math.min(4, Math.max(1, n)));

/**
 * The buttons of a pick category: [{ value, label }]. `ctx`: the round ({ pivot, prevYear },
 * as game.disco and the view carry them). Null for a category one does not tap.
 */
export function pickOptions(cat, ctx = {}) {
  if (cat === 'decade') return DECADES.map((d) => ({ value: d.value, label: d.label }));
  if (cat === 'pivot') {
    const p = Number.isInteger(ctx?.pivot) ? ctx.pivot : null;
    return [{ value: 'before', label: p ? `Vóór ${p}` : 'Vóór' }, { value: 'later', label: p ? `${p} of later` : 'Of later' }];
  }
  if (cat === 'order') return [{ value: 'older', label: 'Ouder' }, { value: 'newer', label: 'Nieuwer' }];
  if (cat === 'words') return WORD_OPTIONS.slice();
  if (cat === 'parity') return [{ value: 'even', label: 'Even jaar' }, { value: 'odd', label: 'Oneven jaar' }];
  return null;
}
/** The label of a tapped answer ("Jaren 90", "Vóór 1990"), '' when it is not one. */
export function pickLabel(cat, value, ctx = {}) {
  return pickOptions(cat, ctx)?.find((o) => o.value === value)?.label || '';
}
/** Is a tapped answer right for the song ({ year, title })? Ouder of nieuwer: the same year is right either way. */
export function pickRight(cat, value, song, ctx = {}) {
  const y = Number(song?.year);
  if (cat === 'decade') return value === decadeOf(y);
  if (cat === 'pivot') return Number.isInteger(ctx?.pivot) && (value === 'before' ? y < ctx.pivot : value === 'later' && y >= ctx.pivot);
  if (cat === 'order') {
    const p = Number(ctx?.prevYear);
    if (!Number.isInteger(p)) return false;
    return (value === 'older' && y <= p) || (value === 'newer' && y >= p);
  }
  if (cat === 'words') return value === wordsValue(titleWords(song?.title));
  if (cat === 'parity') return value === (y % 2 === 0 ? 'even' : 'odd');
  return false;
}
/**
 * The right answer of a pick category, as a short text after the reveal ("Jaren 80", "1987:
 * vóór 1990", "3 woorden"). '' for the other categories.
 */
export function pickTruth(cat, song, ctx = {}) {
  const y = Number(song?.year);
  if (cat === 'decade') return DECADES.find((d) => d.value === decadeOf(y)).label;
  if (cat === 'pivot') return Number.isInteger(ctx?.pivot) ? `${y}: ${y < ctx.pivot ? `vóór ${ctx.pivot}` : `${ctx.pivot} of later`}` : String(y);
  if (cat === 'order') {
    const p = Number(ctx?.prevYear);
    if (!Number.isInteger(p)) return String(y);
    return `${y} tegen ${p}: ${y === p ? 'even oud' : y < p ? 'ouder' : 'nieuwer'}`;
  }
  if (cat === 'words') { const n = titleWords(song?.title); return n === 1 ? '1 woord' : `${n} woorden`; }
  if (cat === 'parity') return `${y}: ${y % 2 === 0 ? 'even' : 'oneven'}`;
  return '';
}

/* ---------- balanced choice of the category ---------- */

/** The empty bag at the start of a game. */
export const freshBag = () => ({ bag: [], recent: [], last: null, fills: 0, drawn: 0 });

const RECENT = 4; // how many drawn categories the bag remembers
const TRIES = 200; // shuffles per refill in search of one without clashes (ten categories: about one in twenty is)

/** The last drawn categories of this game, newest last (a game stored without them: only `last`). */
function recentOf(state, cats) {
  const list = Array.isArray(state.recent) ? state.recent.filter((k) => cats.includes(k)).slice(-RECENT) : [];
  return list.length || !cats.includes(state.last) ? list : [state.last];
}

/**
 * How badly category `k` fits after the categories `before` (newest last) in a game of `n`
 * categories; 0 is no clash. Bad: the same category again (worst when it is right after
 * itself) before about half of the others had a turn, or a third round in a row of one kind of
 * answer. Milder, with enough categories to avoid it: two typed years in a row (exact, ±2 and
 * ±5 feel alike).
 */
function clashCost(k, before, n) {
  const gap = Math.max(1, Math.floor((n - 1) / 2));
  const kind = categoryOf(k)?.kind;
  const [a, b] = [before[before.length - 1], before[before.length - 2]].map((x) => categoryOf(x)?.kind);
  let cost = 0;
  if (before[before.length - 1] === k) cost += 1000;
  else if (before.slice(-gap).includes(k)) cost += 100;
  if (a === kind && b === kind) cost += 100;
  if (n >= 5 && kind === 'year' && a === 'year') cost += 10;
  return cost;
}

function refill(state, seed, cats) {
  const rand = seededRandom(((seed >>> 0) ^ Math.imul(state.fills + 1, 0x9e3779b1)) >>> 0);
  const before = [...recentOf(state, cats), ...state.bag];
  // which one opens the set is drawn first, evenly among those that fit best (never the last
  // one); else a category that is easier to place around would open more often than others
  const opening = cats.map((k) => clashCost(k, before, cats.length));
  const openers = cats.filter((_, i) => opening[i] === Math.min(...opening));
  const lead = openers[Math.floor(rand() * openers.length)];
  const rest = cats.filter((k) => k !== lead);
  // then the first shuffle of the others without clashes (every good order equally likely), else the best one
  let best = null;
  let lowest = Infinity;
  for (let t = 0; t < TRIES && lowest > 0; t++) {
    const set = [lead, ...shuffle(rest, rand)];
    const cost = set.reduce((sum, k, i) => sum + clashCost(k, [...before, ...set.slice(0, i)], cats.length), 0);
    if (cost < lowest) { best = set; lowest = cost; }
  }
  return { ...state, bag: [...state.bag, ...best], fills: state.fills + 1 };
}

/**
 * Draw the category of the next round from the game's categories `cats`. `usable(key)`: does
 * somebody who takes part still have an open square of it (and can it be asked now: Ouder of
 * nieuwer needs a previous song)? A shuffle bag of the categories, drawn without replacement
 * and refilled when empty, never the same one twice in a row and varied in between (see
 * clashCost); an unusable category is skipped but stays in the bag (so it comes soon once it
 * is usable again, and the balance holds as well as possible). Returns { cat, state }.
 */
export function drawCategory(state, seed, usable = () => true, cats = CLASSIC_KEYS) {
  let s = state && Array.isArray(state.bag) ? { ...state, bag: state.bag.filter((k) => cats.includes(k)) } : freshBag();
  s.recent = recentOf(s, cats);
  if (!s.bag.length) s = refill(s, seed, cats);
  const pick = (allowLast) => s.bag.findIndex((k) => usable(k) && (allowLast || k !== s.last));
  let at = pick(false);
  if (at < 0 && cats.some((k) => k !== s.last && usable(k))) {
    // the bag holds only categories nobody can use: add a fresh set, the old ones stay owed
    s = refill(s, seed, cats);
    at = pick(false);
  }
  if (at < 0 && s.last && usable(s.last)) {
    // only the last one is usable: a repeat is better than a dead round
    at = pick(true);
    if (at < 0) { s = refill(s, seed, cats); at = pick(true); }
  }
  if (at < 0) {
    // nothing usable at all: any, but never one that can not be asked now
    at = s.bag.findIndex((k) => k !== s.last && !NEEDS_PREVIOUS.includes(k));
    if (at < 0) at = Math.max(0, s.bag.findIndex((k) => k !== s.last));
  } else if (at > 0) {
    // something was skipped, so the order of the bag may clash now: the usable one that fits best
    const cost = (i) => clashCost(s.bag[i], s.recent, cats.length);
    for (let i = at + 1; i < s.bag.length; i++) if (s.bag[i] !== s.last && usable(s.bag[i]) && cost(i) < cost(at)) at = i;
  }
  const cat = s.bag[at];
  s.bag.splice(at, 1);
  // keep the bag small: at most two of a category owed
  const seen = {};
  s.bag = s.bag.filter((k) => (seen[k] = (seen[k] || 0) + 1) <= 2);
  return { cat, state: { ...s, recent: [...s.recent, cat].slice(-RECENT), last: cat, drawn: s.drawn + 1 } };
}
