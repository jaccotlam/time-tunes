// "Opvallende activiteit": a player who repeatedly leaves the app while the song plays and
// gives the right answer soon after coming back. Pure: it works on the stored room state
// (room.mjs) and replaces objects, never changes them in place. All times are the server's.
//
//   state.gone   { playerId: { since, hidden } }  who is away right now (app hidden or no connection)
//   state.watch  the running game only: { game: seed, start: { round, at },
//                done: { id: round answered }, back: { id: { round, at, away } },
//                log: { id: [{ round, away, after, ok }] }, seen: { id: n }, muted: { id: true } }
// Only the leader's phone gets report().
import { SPIN_MS } from '../app/js/multi/disco.js';

/** Away for at least / at most this long (ms). */
export const AWAY_MIN_MS = 4000;
export const AWAY_MAX_MS = 90000;
/** The first answer comes at most this long after coming back (ms). */
export const ANSWER_WITHIN_MS = 12000;
/** A first notice at this many times in one game, and again after every this many more. */
export const ALERT_EVERY = 2;
/** A connection not heard from for this long was already gone then (the phones ping every 10 s). */
export const QUIET_MS = 15000;

const own = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
const without = (o, k) => { const out = { ...o }; delete out[k]; return out; };
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

/** When a connection that goes now was lost: at its last sign of life if that is long ago. */
export const lostAt = (now, seen) => (Number.isFinite(seen) && now - seen > QUIET_MS ? seen : now);

const fresh = (seed) => ({ game: seed, start: null, done: {}, back: {}, log: {}, seen: {}, muted: {} });
const current = (s) => (s.watch && s.watch.game === s.room.game?.seed ? s.watch : fresh(s.room.game?.seed));
const counts = (s, id) => id !== s.leaderId && s.room.players.some((p) => p.id === id);

/** Since when this round's song can be heard (null: not yet). */
export function heardAt(s) {
  const g = s.room.game;
  if (!g) return null;
  if (g.kind === 'disco') return Number.isFinite(g.disco?.spunAt) ? g.disco.spunAt + SPIN_MS : null;
  if (g.kind === 'quiz') return g.quiz?.startedAt ?? null;
  const start = current(s).start;
  return start?.round === g.round ? start.at : null;
}

/** The app went to the background (`hidden`) or the connection was lost, at `at`. */
export function left(s, id, at, { hidden = false } = {}) {
  if (!s.room.players.some((p) => p.id === id)) return false;
  const rec = own(s.gone, id);
  if (rec && (rec.hidden || !hidden)) return false; // told twice: the first moment counts
  s.gone = { ...s.gone, [id]: { since: rec ? rec.since : at, hidden: hidden || !!rec?.hidden } };
  return true;
}

/** The phone is back (visible and connected). */
export function returned(s, id, now) {
  const rec = own(s.gone, id);
  if (!rec) return false;
  s.gone = without(s.gone, id);
  const g = s.room.game;
  if (!g || s.room.phase !== 'answering' || !counts(s, id)) return true;
  const w = current(s);
  const heard = heardAt(s);
  const away = now - rec.since;
  if (heard == null || rec.since < heard || away < AWAY_MIN_MS || away > AWAY_MAX_MS) return true;
  if (own(w.done, id) === g.round || own(g.answers, id)) return true;
  s.watch = { ...w, back: { ...w.back, [id]: { round: g.round, at: now, away } } };
  return true;
}

/** An answer of this player was accepted: only the first one of a round is looked at. */
export function answered(s, id, now) {
  const g = s.room.game;
  if (!g) return;
  const w = current(s);
  if (own(w.done, id) === g.round) return;
  let log = w.log;
  const b = own(w.back, id);
  if (counts(s, id) && b?.round === g.round && now - b.at <= ANSWER_WITHIN_MS) {
    const entry = { round: g.round, away: Math.round(b.away / 1000), after: Math.round((now - b.at) / 1000), ok: null };
    log = { ...log, [id]: [...(own(log, id) || []).filter((e) => e.round !== g.round), entry] };
  }
  s.watch = { ...w, done: { ...w.done, [id]: g.round }, log };
}

/**
 * After every change of the room: nothing is kept without a game, the start of a round is
 * noted, and after the reveal the verdict that counts now (also a flipped one) is taken over.
 */
export function syncWatch(s, now) {
  const g = s.room.game;
  if (!g || s.room.phase === 'lobby') {
    if (s.watch) delete s.watch;
    return;
  }
  let w = current(s);
  if (s.room.phase === 'answering') {
    if (w.start?.round !== g.round) w = { ...w, start: { round: g.round, at: now } };
  } else if (g.results) {
    for (const [id, list] of Object.entries(w.log)) {
      const res = own(g.results, id);
      const ok = !!res?.correct && res.verdict !== 'doubt';
      if (list.some((e) => e.round === g.round && e.ok !== ok)) {
        w = { ...w, log: { ...w.log, [id]: list.map((e) => (e.round === g.round ? { ...e, ok } : e)) } };
      }
    }
  }
  if (w !== s.watch) s.watch = w;
}

/** The leader went back a step: forget what belongs to rounds after the restored one. */
export function rewind(s) {
  const w = s.watch;
  const round = s.room.game?.round;
  if (!w || round == null) return;
  const keep = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => (typeof v === 'number' ? v : v.round) <= round));
  const log = Object.fromEntries(Object.entries(w.log).map(([id, list]) => [id, list.filter((e) => e.round <= round)]));
  s.watch = { ...w, start: null, done: keep(w.done), back: keep(w.back), log };
}

/** A player is removed from the room. */
export function forgetPlayer(s, id) {
  if (own(s.gone, id)) s.gone = without(s.gone, id);
  const w = s.watch;
  if (w) s.watch = { ...w, done: without(w.done, id), back: without(w.back, id), log: without(w.log, id), seen: without(w.seen, id), muted: without(w.muted, id) };
}

/** The leader closed the notice (`seen`: { id: times it showed }). */
export function acknowledge(s, seen) {
  const w = s.watch;
  if (!w || !isObj(seen)) return;
  const next = { ...w.seen };
  for (const [id, n] of Object.entries(seen)) if (own(w.log, id) && Number.isInteger(n) && n > 0) next[id] = n;
  s.watch = { ...w, seen: next };
}

/** Notices for one player off or on again. */
export function mute(s, id, off) {
  const w = s.watch;
  if (!w || typeof id !== 'string' || !own(w.log, id)) return;
  s.watch = { ...w, muted: off ? { ...w.muted, [id]: true } : without(w.muted, id) };
}

/**
 * For the leader's phone: per player the rounds that count (only known after their reveal),
 * `due` when a notice should show. Null when there is nothing.
 */
export function report(s) {
  const w = s.watch;
  if (!w || !s.room.game || w.game !== s.room.game.seed || s.room.phase === 'lobby') return null;
  const players = [];
  for (const p of s.room.players) {
    if (p.id === s.leaderId) continue;
    const rounds = (own(w.log, p.id) || []).filter((e) => e.ok === true).map(({ round, away, after }) => ({ round, away, after }));
    if (!rounds.length) continue;
    const muted = !!own(w.muted, p.id);
    const due = !muted && Math.floor(rounds.length / ALERT_EVERY) > Math.floor((own(w.seen, p.id) || 0) / ALERT_EVERY);
    players.push({ id: p.id, name: p.name, muted, due, rounds });
  }
  return players.length ? { players } : null;
}

/** Stored rooms from before (or damaged): empty rather than broken. */
export function migrateWatch(state) {
  if (!isObj(state.gone)) state.gone = {};
  const w = state.watch;
  if (w !== undefined && !(isObj(w) && [w.done, w.back, w.log, w.seen, w.muted].every(isObj) && Object.values(w.log).every(Array.isArray))) delete state.watch;
}
