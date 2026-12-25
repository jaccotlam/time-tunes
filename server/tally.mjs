// Counts the games of a room for the usage log (usage.mjs): one 'start' and one 'einde' per
// game, also with "Terug", hibernation and a restore. `state.tally` is stored with the room:
//   { seed, kind, at, players, startPlayers, rounds, told, endAt }
// A start or an end is only reported once "Terug" can no longer take it back.
import { UNDO_MS, UNDO_GRACE_MS } from '../app/js/multi/undo.js';

export const TALLY_HOLD_MS = UNDO_MS + UNDO_GRACE_MS + 1000;

const running = (room) => !!room?.game && (room.phase === 'answering' || room.phase === 'revealed');

function fresh(room, now) {
  const n = room.players.length;
  return { seed: room.game.seed, kind: room.game.kind, at: now, players: n, startPlayers: n, rounds: 0, told: false, endAt: null };
}

function tellStart(u, emit) {
  if (u.told) return u;
  emit({ type: 'start', t: u.at, game: u.kind, players: u.startPlayers });
  return { ...u, told: true };
}

/** Report what is left of the counted game and forget it (room closed, emptied or a new game). */
export function finishTally(state, at, emit) {
  if (!state?.tally) return;
  const u = tellStart(state.tally, emit);
  const end = u.endAt ?? at;
  // `at` null: a restored game, its start time is not known
  emit({ type: 'einde', t: end, game: u.kind, players: u.players, rounds: u.rounds, ...(u.at != null ? { minutes: (end - u.at) / 60000 } : {}) });
  delete state.tally;
}

/** Look at the room after a change or a tick. Returns whether state.tally changed. */
export function stepTally(state, now, emit) {
  const room = state?.room;
  if (!room) return false;
  const before = state.tally;
  const game = room.game;
  if (before && running(room) && game.seed !== before.seed) finishTally(state, now, emit);
  let u = state.tally || (running(room) ? fresh(room, now) : null);
  if (!u) return !!before;
  if (running(room)) {
    const rounds = room.phase === 'revealed' ? game.round : game.round - 1;
    if (u.rounds !== rounds || u.players !== room.players.length || u.endAt != null) u = { ...u, rounds, players: room.players.length, endAt: null };
  } else if (u.endAt == null) u = { ...u, endAt: now };
  // after a reveal there is no way back to before the start
  if (!u.told && (u.rounds > 0 || now >= u.at + TALLY_HOLD_MS)) u = tellStart(u, emit);
  state.tally = u;
  if (u.told && u.endAt != null && now >= u.endAt + TALLY_HOLD_MS) finishTally(state, now, emit);
  return state.tally !== before;
}

/** The leader took the start back: that game never was. */
export function cancelTally(state) {
  if (state?.tally && !state.tally.told) delete state.tally;
}

/** A room restored from the owner's backup: its running game was counted before. */
export function adoptTally(state) {
  if (running(state?.room)) state.tally = { ...fresh(state.room, null), told: true };
}

/** When stepTally has something to report by itself (or null). */
export function tallyDue(state) {
  const u = state?.tally;
  if (!u) return null;
  if (!u.told) return u.at + TALLY_HOLD_MS;
  return u.endAt == null ? null : u.endAt + TALLY_HOLD_MS;
}
