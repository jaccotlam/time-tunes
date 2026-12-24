// "Quiz": the third game of "Samen spelen" (room server only). Pure, no DOM, no network:
// the rules the server uses (via game.js) and `npm test` checks.
//
// A song plays hidden on the music phone; every phone gets the same question with four
// answers: the year, the artist or the title. One answer per player, not to be changed;
// a right answer is worth QUIZ_BASE points plus a speed bonus (up to QUIZ_SPEED), plus a
// small bonus for a streak of right answers. After the last question: podium.
import { seededRandom, shuffle } from '../logic.js';
import { balancedSequence } from '../balance.js';
import { normalizeTitle, normalizeArtist, splitArtists } from '../spotify-match.js';

export const QUIZ_TYPES = ['mix', 'year', 'artist', 'title'];
export const QUIZ_COUNTS = [10, 15, 20];
export const QUIZ_TIMES = [15, 20, 30];
export const DEFAULT_QUIZ = { questions: 10, qtype: 'mix', think: 20 };
/** Fewest songs a quiz can be played with. */
export const QUIZ_MIN_SONGS = 4;
export const QUIZ_BASE = 500;
export const QUIZ_SPEED = 500;
export const QUIZ_STREAK_STEP = 50;
export const QUIZ_STREAK_MAX = 200;
/** The clock starts when the music phone says the song plays; without that message after this long anyway. */
export const QUIZ_START_FALLBACK_MS = 6000;
/** Answers that arrive a little after the deadline (network) still count. */
export const QUIZ_GRACE_MS = 800;
export const LETTERS = ['A', 'B', 'C', 'D'];

export const PROMPTS = {
  year: 'Uit welk jaar is dit nummer?',
  artist: 'Wie is de artiest?',
  title: 'Hoe heet dit nummer?',
};

const artistKey = (a) => splitArtists(a || '')[0] || normalizeArtist(a || '');
const titleKey = (t) => normalizeTitle(t || '');
/** One key per option of an artist / title question (artists and titles apart): what a quiz has shown already. */
export const optionKey = (type, text) => `${type}:${type === 'artist' ? artistKey(text) : titleKey(text)}`;

/** Which kinds of question does this deck allow? Artist / title need four different ones. */
export function quizTypesFor(cards) {
  const artists = new Set((cards || []).map((c) => artistKey(c.artist)).filter(Boolean));
  const titles = new Set((cards || []).map((c) => titleKey(c.title)).filter(Boolean));
  return { year: true, artist: artists.size >= 4, title: titles.size >= 4 };
}

/**
 * The kind of every question: `qtype` for all of them, or with 'mix' the kinds the deck allows,
 * balanced and never the same one twice in a row (with two kinds they alternate). A kind the
 * deck does not allow becomes year questions.
 */
export function questionTypes(qtype, total, available, rand = Math.random) {
  const ok = (t) => t === 'year' || available[t];
  const kinds = qtype === 'mix' ? ['year', 'artist', 'title'].filter(ok) : [ok(qtype) ? qtype : 'year'];
  return balancedSequence(kinds, total, rand, { copies: 1, maxRun: 1 });
}

/**
 * The place (0–3) of the right answer for every question: all four about equally often, never
 * more than twice in a row. Two copies in the bag, so counting does not give the last one away.
 */
export function answerSlots(total, rand = Math.random) {
  return balancedSequence([0, 1, 2, 3], total, rand, { copies: 2, maxRun: 2 });
}

const isSlot = (n) => Number.isInteger(n) && n >= 0 && n <= 3;

/**
 * Three wrong years plus the right one, in order: one close (1–3), one further (4–8), one far
 * (9–15); never double, never in the future. `slot` (0–3) is how many wrong years lie before
 * the right one (random when absent); which distances those are is random too. When a side has
 * no room (a song of this year can not have later years) the wrong year goes to the other side,
 * so recent songs may end up at C or D whatever the slot: that is unavoidable.
 */
export function yearOptions(year, rand = Math.random, maxYear = new Date().getFullYear(), slot) {
  const y = Number(year);
  const used = new Set([y]);
  const free = (c) => c >= 1900 && c <= maxYear && !used.has(c);
  const before = isSlot(slot) ? slot : Math.floor(rand() * 4);
  const ranges = shuffle([[1, 3], [4, 8], [9, 15]], rand);
  const wrong = ranges.map(([lo, hi], i) => {
    const sign = i < before ? -1 : 1;
    for (const s of [sign, -sign]) {
      const fit = [];
      for (let d = lo; d <= hi; d++) if (free(y + s * d)) fit.push(y + s * d);
      if (fit.length) {
        const c = fit[Math.floor(rand() * fit.length)];
        used.add(c);
        return c;
      }
    }
    for (let d = 1; d < 200; d++) for (const c of [y - d, y + d]) if (free(c)) { used.add(c); return c; }
    return null;
  }).filter((x) => x != null);
  return [y, ...wrong].sort((a, b) => a - b);
}

/**
 * Three other songs of the deck for an artist / title question: other artist (or title), about
 * the same period first. Options in `avoid` (optionKey: shown earlier in this quiz, or still to
 * come) are the last choice: they would tell a player who pays attention something.
 */
function distractors(cards, song, kind, rand, avoid) {
  const key = kind === 'artist' ? (c) => artistKey(c.artist) : (c) => titleKey(c.title);
  const own = key(song);
  const ownArtist = artistKey(song.artist);
  const seen = new Set([own]);
  const pool = shuffle((cards || []).filter((c) => c && c.id !== song.id && key(c) && !seen.has(key(c))
    && (kind !== 'artist' || artistKey(c.artist) !== ownArtist)), rand);
  const out = [];
  // [widest year difference, may it have been shown before?]
  const tiers = [[5, false], [10, false], [20, false], [5, true], [10, true], [20, true], [Infinity, false], [Infinity, true]];
  for (const [span, again] of tiers) {
    for (const c of pool) {
      if (out.length >= 3) break;
      if (Math.abs(Number(c.year) - Number(song.year)) > span || seen.has(key(c))) continue;
      const text = kind === 'artist' ? c.artist : c.title;
      if (!again && avoid?.has(optionKey(kind, text))) continue;
      seen.add(key(c));
      out.push(text);
    }
  }
  return out;
}

/**
 * The question for one song: { type, options: [4 strings], answer: index }.
 * Years in order, artists / titles shuffled. `slot` (0–3) puts the right answer at that place
 * (for years as far as there is room, see yearOptions); `avoid`: see distractors. Falls back to
 * a year question when the deck has too few different artists / titles.
 */
export function makeQuestion(cards, song, type, rand = Math.random, maxYear, { slot, avoid } = {}) {
  if (type === 'artist' || type === 'title') {
    const wrong = distractors(cards, song, type, rand, avoid);
    if (wrong.length === 3) {
      const right = type === 'artist' ? song.artist : song.title;
      let options;
      if (isSlot(slot)) {
        options = shuffle(wrong, rand);
        options.splice(slot, 0, right);
      } else options = shuffle([right, ...wrong], rand);
      return { type, options, answer: options.indexOf(right) };
    }
  }
  const years = yearOptions(song.year, rand, maxYear, slot);
  return { type: 'year', options: years.map(String), answer: years.indexOf(Number(song.year)) };
}

/** Points for a right answer after `elapsedMs` of `thinkS` seconds, with `streak` right answers before it. */
export function quizPoints(elapsedMs, thinkS, streak = 0) {
  const t = Math.max(1, thinkS * 1000);
  const frac = Math.min(1, Math.max(0, elapsedMs / t));
  const speed = Math.round(QUIZ_SPEED * (1 - frac));
  const bonus = Math.min(QUIZ_STREAK_MAX, QUIZ_STREAK_STEP * Math.max(0, streak));
  return QUIZ_BASE + speed + bonus;
}

/** Ranks with shared places: { id: rank } (1 = first; equal scores share the place). */
export function quizRanks(scores) {
  const list = Object.entries(scores || {});
  return Object.fromEntries(list.map(([id, s]) => [id, 1 + list.filter(([, o]) => o > s).length]));
}

/** Random generator for question `round` of a game with `seed` (the same on every replay). */
export const questionRand = (seed, round) => seededRandom(((seed >>> 0) + Math.imul(round + 1, 0x9e3779b1)) >>> 0);

export function normalizeQuizSettings(s = {}) {
  return {
    questions: QUIZ_COUNTS.includes(Number(s.questions)) ? Number(s.questions) : DEFAULT_QUIZ.questions,
    qtype: QUIZ_TYPES.includes(s.qtype) ? s.qtype : DEFAULT_QUIZ.qtype,
    think: QUIZ_TIMES.includes(Number(s.think)) ? Number(s.think) : DEFAULT_QUIZ.think,
  };
}
