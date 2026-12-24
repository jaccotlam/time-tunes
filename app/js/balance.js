// Balanced chance: everything the games choose by chance goes through these helpers. Plain
// chance clumps (three songs of the eighties in a row, the right answer on B four times);
// these keep every choice a surprise, but share it out evenly. Pure, no DOM; `rand` is a
// seeded generator (logic.js), so the same seed always gives the same choices.
import { seededRandom, shuffle } from './logic.js';

/** The decade of a year as a number (198 = the eighties); everything before 1960 is one group, no year is 0. */
export function eraOf(year) {
  const y = Number(year) || 0;
  return y ? Math.max(195, Math.floor(y / 10)) : 0;
}

/**
 * A shuffle in which every group (`keyOf(item)`) is spread over the whole list. Song k of a
 * group of n lands at a random point of the k-th of n equal parts of the list. So any stretch
 * from the start holds every group in proportion (about one off), while each single item is
 * still equally likely at every place.
 */
export function evenOrder(items, keyOf, rand = Math.random) {
  const groups = new Map();
  for (const x of shuffle(items, rand)) {
    const k = keyOf(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const due = [];
  for (const g of groups.values()) g.forEach((x, i) => due.push([(i + rand()) / g.length, x]));
  return due.sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}

/**
 * Merge lists by taking turns: every round each list that still has something gives its next
 * item, in a random order per round, never the same list twice in a row while there is another.
 */
export function takeTurns(lists, rand = Math.random) {
  let open = lists.filter((l) => l.length).map((list) => ({ list, at: 0 }));
  const out = [];
  let last = null;
  while (open.length) {
    const round = shuffle(open, rand);
    if (round.length > 1 && round[0] === last) {
      const j = 1 + Math.floor(rand() * (round.length - 1));
      [round[0], round[j]] = [round[j], round[0]];
    }
    for (const q of round) out.push(q.list[q.at++]);
    last = round[round.length - 1];
    open = open.filter((q) => q.at < q.list.length);
  }
  return out;
}

/** How many times does a value come more than `maxRun` times in a row? */
function tooLong(list, maxRun) {
  let run = 0;
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    run = i && list[i] === list[i - 1] ? run + 1 : 1;
    if (run > maxRun) n++;
  }
  return n;
}

/**
 * `length` values drawn from a shuffle bag that holds every value `copies` times and is filled
 * again when empty, never the same value more than `maxRun` times in a row (also across a
 * refill). With one copy the last of a bag can be worked out by counting: use 2 copies when the
 * value gives an answer away. A shorter sequence is always the start of a longer one with the
 * same seed.
 */
export function balancedSequence(values, length, rand = Math.random, { copies = 1, maxRun = 1 } = {}) {
  const kinds = [...new Set(values)];
  const out = [];
  if (!kinds.length) return out;
  const bag = kinds.flatMap((v) => Array(copies).fill(v));
  while (out.length < length) {
    let best = null;
    let clashes = Infinity;
    for (let t = 0; t < 40 && clashes > 0; t++) {
      const block = shuffle(bag, rand);
      const n = kinds.length > 1 ? tooLong([...out.slice(-maxRun), ...block], maxRun) : 0;
      if (n < clashes) { best = block; clashes = n; }
    }
    out.push(...best);
  }
  return out.slice(0, length);
}

/** Value number `n` (from 0) of the balanced sequence of `seed`: for a caller that only keeps a counter. */
export const balancedAt = (values, n, seed, opts) => balancedSequence(values, n + 1, seededRandom(seed >>> 0), opts)[n];
