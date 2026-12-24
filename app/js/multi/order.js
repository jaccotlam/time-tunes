// The order of the songs in a game: a surprise, fresh songs first, decades, artists and players
// spread. Pure, no DOM: used by game.js (room server and the phone that hosts a room), the solo
// games (logic.js createGame through the screens) and checked by `npm test`
// (tests/unit/order.test.mjs).
//
// Rules (in this order):
// 1. Every card of the deck can come up: a deck is never cut to "the first N" on the way to a
//    game (a deck too big for one start message is a uniform random sample: fitCards).
// 2. Chance comes from the game's seed (gameSeed: crypto.getRandomValues), and every card is
//    equally likely at every place among the cards of its group (rule 3).
// 3. Fresh first: with a played history (songs of earlier games in this room / on this phone)
//    the songs that were NOT played come first; then the played ones, those of the oldest game
//    first. Rules 4 and 5 work inside each of these groups.
// 4. Balanced (balance.js): every decade comes by in proportion over the whole list; in a group
//    mix (songs with `from`) the players' songs take turns, each player's own by decade.
// 5. One repair pass: a song whose (primary, normalised) artist was one of the previous
//    SPREAD_GAP songs, that would be the third in a row of one decade, or that comes from the
//    same player as the song before (in that order of weight) is replaced by a better one of
//    the next REPAIR_WINDOW songs (for an artist: of the whole rest); it follows right after.
//    When there is none it stays. Deterministic, ends, and keeps the permutation.
// 6. Tijdlijn start cards (dealStart) come from the middle half of the deck's years.
import { seededRandom, shuffle } from '../logic.js';
import { eraOf, evenOrder, takeTurns } from '../balance.js';
import { normalizeTitle, splitArtists, fold } from '../spotify-match.js';

export const SPREAD_GAP = 3;
/** How far the repair pass looks ahead for a song that fits better (rule 5). */
const REPAIR_WINDOW = 12;
/**
 * Most songs a played history remembers (the oldest games are forgotten first). 1500 keys of
 * ~11 characters are ~30 kB of JSON: small next to a 2000-card game in the room's stored value.
 */
export const HISTORY_MAX = 1500;
/** A history key: a short hash of the song's text key (hashKey). */
const HASH_RE = /^[0-9a-z]{1,11}$/;

/** A random 32-bit seed: crypto.getRandomValues when there is one, else Math.random. */
export function gameSeed() {
  try {
    const a = new Uint32Array(1);
    globalThis.crypto.getRandomValues(a);
    return a[0] >>> 0;
  } catch {
    return (Math.random() * 2 ** 32) >>> 0;
  }
}

const artistKeys = new WeakMap(); // song object -> { artist, key }: a big deck is ordered often

/** The artist that counts for spreading: the first one named, case and accents ignored. */
export function artistKey(song) {
  const artist = String(song?.artist || '');
  const known = song && typeof song === 'object' ? artistKeys.get(song) : null;
  if (known && known.artist === artist) return known.key;
  const key = splitArtists(artist)[0] || fold(song?.artist || '');
  if (song && typeof song === 'object') artistKeys.set(song, { artist, key });
  return key;
}

/**
 * The text that identifies a song across games and lists: artist + title (normalised), else
 * an id. Never the card's position. (Histories stored before the hashes used it as the key.)
 */
export function songText(song) {
  const title = normalizeTitle(String(song?.title || ''));
  const artist = artistKey(song);
  if (title && artist) return `${artist}|${title}`.slice(0, 120);
  if (song?.spotifyId) return `s:${song.spotifyId}`;
  if (song?.itunesId) return `a:${song.itunesId}`;
  return `c:${String(song?.id ?? '')}`;
}

/**
 * A short stable hash of a text key (cyrb53: 53 bits, base 36, at most 11 characters). Two
 * different songs share one only by chance (about 1 in 10^12 per pair): then a fresh song
 * merely counts as played. A text key always holds '|' or ':', so it never looks like a hash.
 */
export function hashKey(text) {
  const str = String(text);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The key of a song in a played history: the hash of songText (same song, same key). */
export const songKey = (song) => hashKey(songText(song));

/** An empty played history: { n: games started, keys: { songKey: number of the game } }. */
export const emptyHistory = () => ({ n: 0, keys: {} });

const validGame = (v, n) => Number.isInteger(v) && v >= 0 && v <= n;

/** Already a clean history (hash keys, valid game numbers, not too many)? Then it is used as it is. */
function isClean(h, max) {
  if (!h || typeof h !== 'object' || Array.isArray(h) || !Number.isInteger(h.n) || h.n < 0 || !h.keys || typeof h.keys !== 'object' || Array.isArray(h.keys)) return false;
  if (Object.getPrototypeOf(h.keys) !== Object.prototype && Object.getPrototypeOf(h.keys) !== null) return false;
  let count = 0;
  for (const k in h.keys) {
    if (!Object.hasOwn(h.keys, k) || ++count > max || !HASH_RE.test(k) || !validGame(h.keys[k], h.n)) return false;
  }
  return true;
}

/** Keep the `max` most recent entries (highest game number); insertion order follows the game number. */
function newest(entries, max) {
  entries.sort((a, b) => a[1] - b[1]);
  return Object.fromEntries(entries.length > max ? entries.slice(entries.length - max) : entries);
}

/**
 * A played history from storage / a backup, checked (anything else: empty). A clean one comes
 * back as the same object (no copy). An old one with text keys ("artist|title") is converted
 * to hash keys; more than HISTORY_MAX keeps the newest games.
 */
export function cleanHistory(h, max = HISTORY_MAX) {
  if (isClean(h, max)) return h;
  if (!h || typeof h !== 'object' || Array.isArray(h) || !Number.isInteger(h.n) || h.n < 0 || !h.keys || typeof h.keys !== 'object' || Array.isArray(h.keys)) return emptyHistory();
  const keys = new Map();
  let seen = 0;
  for (const [k, v] of Object.entries(h.keys)) {
    if (++seen > 20000) break; // a forged history can not keep the server busy
    if (typeof k !== 'string' || k.length > 120 || k === '__proto__' || !validGame(v, h.n)) continue;
    const key = HASH_RE.test(k) ? k : hashKey(k);
    if (!(keys.get(key) >= v)) keys.set(key, v);
  }
  return { n: h.n, keys: newest([...keys], max) };
}

/** A new game starts: its number (the songs it plays are marked with it). */
export function nextGame(history) {
  const h = cleanHistory(history);
  return { n: h.n + 1, keys: h.keys };
}

/**
 * These songs were played in the current game (history.n). Bounded (`max`): the oldest go
 * first. Nothing new: the same (clean) object comes back, nothing is copied.
 */
export function markPlayed(history, songs, max = HISTORY_MAX) {
  const h = cleanHistory(history, Math.max(max, HISTORY_MAX));
  const add = [];
  for (const s of songs || []) {
    if (!s) continue;
    const k = songKey(s);
    if (h.keys[k] !== h.n && !add.includes(k)) add.push(k);
  }
  if (!add.length && Object.keys(h.keys).length <= max) return h;
  const keys = { ...h.keys };
  for (const k of add) {
    delete keys[k]; // re-insert: insertion order follows the game number
    keys[k] = h.n;
  }
  const entries = Object.entries(keys);
  return { n: h.n, keys: entries.length > max ? newest(entries, max) : keys };
}

/**
 * The repair pass (rule 5) on a copy of a list: same items, new array. `groupOf` keeps a move
 * inside one group (fresh / played per game, the groups lie together); `eraOf` and `byOf` (the
 * player a song is from) count only when given, `artistOf` reads an item's artist.
 */
export function spreadArtists(list, { gap = SPREAD_GAP, groupOf = () => 0, artistOf = artistKey, eraOf: decadeOf = null, byOf = null } = {}) {
  const a = list.map((item) => ({ item, art: artistOf(item), grp: groupOf(item), era: decadeOf ? decadeOf(item) : 0, by: byOf ? byOf(item) : null }));
  const ARTIST = 4;
  const ERA = 2;
  const PLAYER = 1;
  // how badly does this song clash at place i?
  const cost = (x, i) => {
    let c = 0;
    if (x.art) {
      for (let k = Math.max(0, i - gap); k < i; k++) if (a[k].art === x.art) { c = ARTIST; break; }
    }
    if (x.era && i > 1 && a[i - 1].era === x.era && a[i - 2].era === x.era) c += ERA;
    if (x.by != null && i > 0 && a[i - 1].by === x.by) c += PLAYER;
    return c;
  };
  for (let i = 1; i < a.length; i++) {
    let best = cost(a[i], i);
    if (!best) continue;
    const grp = a[i].grp;
    let from = i;
    let j = i + 1;
    for (; best && j < a.length && j <= i + REPAIR_WINDOW && a[j].grp === grp; j++) {
      const c = cost(a[j], i);
      if (c < best) { best = c; from = j; }
    }
    if (best >= ARTIST) {
      // only the artist counts out here; the set keeps a deck of one artist quick
      const taken = new Set(a.slice(Math.max(0, i - gap), i).map((x) => x.art));
      for (; j < a.length && a[j].grp === grp; j++) {
        if (!a[j].art || !taken.has(a[j].art)) { from = j; break; }
      }
    }
    // insert, not swap: the song that had to wait comes right after
    if (from !== i) a.splice(i, 0, ...a.splice(from, 1));
  }
  return a.map((x) => x.item);
}

/** The player each song counts for in a group mix: one of its `from`, the one with the fewest so far. */
function contributors(ids, songs) {
  const by = new Map();
  const count = new Map();
  const shared = [];
  const give = (id, pid) => { by.set(id, pid); count.set(pid, (count.get(pid) || 0) + 1); };
  for (const id of ids) {
    const from = songs[id]?.from;
    if (!Array.isArray(from) || !from.length) continue;
    if (from.length === 1) give(id, from[0]);
    else shared.push(id);
  }
  for (const id of shared) {
    give(id, songs[id].from.reduce((best, pid) => ((count.get(pid) || 0) < (count.get(best) || 0) ? pid : best)));
  }
  return { by, players: count.size };
}

/** Rules 3 to 5: the ordered ids, plus the repair pass for a part of them (dealStart). */
function arrange(ids, songs, { rand = Math.random, history = null } = {}) {
  const h = history ? cleanHistory(history) : null;
  const groupById = new Map();
  const groups = new Map();
  for (const id of ids) {
    let g = 0;
    if (h) g = h.keys[songKey(songs[id])] ?? -1; // -1: never played, comes first
    groupById.set(id, g);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(id);
  }
  const decade = (id) => eraOf(songs[id]?.year);
  const playerById = new Map();
  const ordered = [...groups.keys()].sort((x, y) => x - y).flatMap((g) => {
    const list = groups.get(g);
    const { by, players } = contributors(list, songs);
    if (players < 2) return evenOrder(list, decade, rand);
    const perPlayer = new Map();
    for (const id of list) {
      const pid = by.has(id) ? by.get(id) : null;
      if (pid != null) playerById.set(id, pid);
      if (!perPlayer.has(pid)) perPlayer.set(pid, []);
      perPlayer.get(pid).push(id);
    }
    return takeTurns([...perPlayer.values()].map((own) => evenOrder(own, decade, rand)), rand);
  });
  const repair = (list) => spreadArtists(list, {
    groupOf: (id) => groupById.get(id),
    artistOf: (id) => artistKey(songs[id]),
    eraOf: decade,
    byOf: (id) => playerById.get(id) ?? null,
  });
  return { order: repair(ordered), groupOf: (id) => groupById.get(id), repair };
}

/**
 * The order of a game's songs: ids of `songs` (cards by id) in a random order by `rand`, the
 * unplayed ones of `history` first (rule 3), balanced and repaired (rules 4 and 5). Returns the ids.
 */
export function orderSongs(ids, songs, opts) {
  return arrange(ids, songs, opts).order;
}

/**
 * Tijdlijn: `n` start cards and the pile for the rest ({ start, pile }, ids). A start card at
 * the edge of the years makes the first turns easy, so they come from the middle half of the
 * deck's years (rule 6), with different years while that is possible.
 */
export function dealStart(ids, songs, n, opts) {
  const { order, groupOf, repair } = arrange(ids, songs, opts);
  const yearOf = (id) => Number(songs[id]?.year);
  const years = ids.map(yearOf).filter(Number.isFinite).sort((a, b) => a - b);
  const low = years[Math.floor((years.length - 1) * 0.25)];
  const high = years[Math.ceil((years.length - 1) * 0.75)];
  // the order holds the groups one after another: take the first that is big enough
  const sizes = new Map();
  for (const id of order) sizes.set(groupOf(id), (sizes.get(groupOf(id)) || 0) + 1);
  const group = [...sizes.keys()].find((g) => sizes.get(g) >= n);
  const middle = order.filter((id) => groupOf(id) === group && yearOf(id) >= low && yearOf(id) <= high);
  const start = new Set();
  const used = new Set();
  for (const id of middle) {
    if (start.size < n && !used.has(yearOf(id))) { start.add(id); used.add(yearOf(id)); }
  }
  for (const id of [...middle, ...order]) if (start.size < n) start.add(id);
  return { start: [...start], pile: repair(order.filter((id) => !start.has(id))) };
}

/** A uniform random sample of `n` items (order random too). */
export function sample(items, n, rand = Math.random) {
  const list = items || [];
  if (list.length <= n) return shuffle(list, rand);
  return shuffle(list, rand).slice(0, n);
}

/** Seeded helper for callers that only have a seed. */
export const randFor = (seed) => seededRandom(seed >>> 0);
