// "Samen spelen": the leader goes back one step ("Terug"). Pure, no DOM. Room objects are
// never mutated (game.js), so a step back is simply the room as it was before the action,
// kept in memory by whoever runs the room (server/room.mjs, host-session.js).
import { GameError, LIVE_SETTINGS, restartQuizQuestion, lateOf, lateStamp, stampSquare } from './game.js';

/** How long the leader sees "Terug". */
export const UNDO_MS = 8000;
/** A tap just before the end may still be on its way. */
export const UNDO_GRACE_MS = 2000;
/** The actions that can be taken back ('again': a new game from the winner screen). */
export const UNDO_WHATS = ['start', 'again', 'next', 'continue', 'finish', 'lobby'];

let lastId = 0;

/** `room`: the room before the action `what`, done at `now`. `extra`: what else to put back. */
export function makeUndo(room, what, now, extra = {}) {
  // increasing, and after a restart not one that an earlier run handed out
  lastId = Math.max(lastId + 1, Math.floor(now));
  return { id: lastId, what, at: now, room, ...extra };
}

/**
 * What the leader's screen gets: round and phase of the room it goes back to, `until` (the
 * clock of `now`) and `ms`, the whole time "Terug" is shown. Null when there is nothing to show.
 */
export function undoInfo(u, now) {
  if (!u || now > u.at + UNDO_MS + UNDO_GRACE_MS) return null;
  return { id: u.id, what: u.what, round: u.room.game?.round ?? null, phase: u.room.phase, until: u.at + UNDO_MS, ms: UNDO_MS };
}

/** In time, and the same players as then (somebody who joined or left can not be put back fairly). */
export function canUndo(u, room, now) {
  if (!u || !room || now - u.at > UNDO_MS + UNDO_GRACE_MS) return false;
  const then = new Set(u.room.players.map((p) => p.id));
  return room.players.length === then.size && room.players.every((p) => then.has(p.id));
}

/**
 * The room as it was before the action. Names, avatars and the LIVE_SETTINGS are those of now.
 * Discobingo: no countdown runs on from then, and after a reveal Automodus waits for the
 * leader. Quiz in a question: the question starts again (the clock of then has run on).
 * Squares that players chose late meanwhile are laid again.
 */
export function applyUndo(u, room, now) {
  if (!canUndo(u, room, now)) throw new GameError('undo', 'Teruggaan kan niet meer.');
  const then = u.room;
  const settings = { ...then.settings };
  for (const k of LIVE_SETTINGS) settings[k] = room.settings[k];
  let game = then.game;
  if (game?.kind === 'disco') {
    game = { ...game, disco: { ...game.disco, autoAt: null, nextAt: null, ...(then.phase === 'revealed' ? { stay: true } : {}) } };
  }
  return keepLate(restartQuizQuestion({ ...then, players: room.players, removed: room.removed, settings, game }, now), room);
}

/** The squares players chose late in `from`, laid again on `room` (where that does not fit, they choose again). */
function keepLate(room, from) {
  const late = from.game?.disco?.late;
  if (!late || room.game?.kind !== 'disco' || room.game.seed !== from.game.seed) return room;
  const order = (id) => from.game.disco.placed?.[id] || 0;
  let next = room;
  for (const [id, e] of Object.entries(late).sort((a, b) => order(a[0]) - order(b[0]))) {
    if (e.at == null || e.auto) continue;
    try {
      if (next.game.round === e.round) next = stampSquare(next, id, e.at, { joker: e.joker });
      else if (lateOf(next.game, id)?.round === e.round) next = lateStamp(next, id, e.at, { joker: e.joker });
    } catch (err) {
      if (!(err instanceof GameError)) throw err;
    }
  }
  return next;
}
