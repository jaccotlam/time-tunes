// "Samen spelen": the leader goes back one step ("Terug"). Pure, no DOM. Room objects are
// never mutated (game.js), so a step back is simply the room as it was before the action,
// kept in memory by whoever runs the room (server/room.mjs, host-session.js).
import { GameError, LIVE_SETTINGS, restartQuizQuestion } from './game.js';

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
  return restartQuizQuestion({ ...then, players: room.players, removed: room.removed, settings, game }, now);
}
