// One "Samen spelen" room on the server, independent of the transport (Node `ws` or a
// Cloudflare Durable Object). The game rules come from app/js/multi/game.js and the views
// from app/js/multi/protocol.js: the same code the phones use, never a copy.
//
// The hub talks to its adapter through a few functions:
//   send(connId, text)            send a text frame to one connection
//   drop(connId, code, reason)    close one connection
//   attach(connId, rec)           (optional) the connection's record changed (CF: serializeAttachment)
//   save(snapshot | null)         (optional) persist the room (CF: Durable Object storage); null = deleted
//   now()                         clock (tests use a fake one)
//   lastSeen(connId)              (optional) extra "last heard" time (CF: auto-answered pings)
//   wake(at | null)               (optional) call tick() at that time (Node: a timer; CF uses nextTick() for its alarm)
//   usage(event)                  (optional) one row for the usage log (usage.mjs); never waited for
// A display ("groot scherm") is a connection that only watches: it says hello with
// `screen: true` and no id, is never a member or player, gets the spectator view (the same
// public view a player gets, without anything of its own) and can send nothing but hello /
// leave / ping. Displays count towards MAX_CONNS_PER_ROOM, at most MAX_SCREENS_PER_ROOM per
// room, are never stored with the room (only in the connection record: CF attachment) and
// play no part in presence, "everybody online has answered", take-over or the backup.
// The Quiz runs on the server's clock: the thinking time starts at "playing" from the music phone
// (or QUIZ_START_FALLBACK_MS after the question, as a safety net) and the question closes when
// everybody online has answered, when the time is up (tick) or when the leader reveals.
import * as G from '../app/js/multi/game.js';
import { makeUndo, undoInfo, applyUndo } from '../app/js/multi/undo.js';
import { viewFor } from '../app/js/multi/protocol.js';
import {
  SERVER_PROTOCOL_VERSION, TAKEOVER_MS, STALE_MS, PING_TEXT, PONG_TEXT, LEADER_TYPES, ID_RE, TOKEN_RE, SPOTIFY_CLIENT_ID_RE,
  parseClientMessage, cleanCards, utf8Length, MAX_CLIENT_MESSAGE, PLAY_SOURCES,
} from '../app/js/multi/server-protocol.js';
import { startQuizClock, quizRoundOver, quizNextEvent, restartQuizQuestion } from '../app/js/multi/game.js';
import { QUIZ_START_FALLBACK_MS } from '../app/js/multi/quiz.js';
import {
  addToContribution, contributionTotal, mixStats, mixMinimum, buildMix, MixError, MIX_PER_PLAYER, cleanMixTrack,
} from '../app/js/multi/mix.js';
import { sha256Hex } from './sha256.mjs';
import { cleanHistory, nextGame, markPlayed, emptyHistory, gameSeed } from '../app/js/multi/order.js';
import { resetPrepared } from './prepared.mjs';
import { stepTally, finishTally, cancelTally, adoptTally, tallyDue } from './tally.mjs';
import { isAvatar, avatarOf, isReaction, REACT_GAP_MS, REACT_ROOM_MAX, REACT_ROOM_WINDOW_MS } from '../app/js/multi/party.js';
import { cleanLinks, linkCounts } from '../app/js/spotify-links.js';
import * as W from './watch.mjs';

export const ROOM_IDLE_MS = 6 * 60 * 60 * 1000; // a room with no activity for 6 hours expires
export const UNCLAIMED_MS = 30 * 60 * 1000; // a created room nobody ever connected to
/** A room an account prepared in advance (prepared.mjs) lives this long after its last activity. */
export const PREPARED_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
/** A prepared room in the lobby: only the owner (the account's device) may lead it, no take-over. */
export const leadLocked = (s) => !!s?.prepared && s.room?.phase === 'lobby';
/** How long this room may stay without activity before it expires. */
export const idleLimit = (s) => (s?.prepared ? PREPARED_IDLE_MS : s?.claimed ? ROOM_IDLE_MS : UNCLAIMED_MS);
export const MAX_CONNS_PER_ROOM = 40;
export const MAX_SCREENS_PER_ROOM = 4;
/** A full room gives up the seat of somebody offline this long (or who left on purpose) for a newcomer. */
export const AWAY_SEAT_MS = 2 * 60 * 1000;
const SCREEN_SID_RE = /^[A-Za-z0-9_-]{8,40}$/;
export const RATE_WINDOW_MS = 10000;
export const RATE_MAX_MESSAGES = 80; // per connection per window (pings excluded)
export const RATE_MAX_PINGS = 30;
const SPECTATOR = '!spectator';

/**
 * Stored state of a room (Durable Object storage / memory). Rooms stored before the
 * "Mix van de groep" (protocol 1) have no `mix`: they get an empty one. Rooms stored before
 * Discobingo (protocol 3) have no `settings.win`: their settings are normalised (the missing
 * value gets its default, every other value stays). Rooms stored before the categories could be
 * chosen (protocol 5) have no `settings.cats`: they keep the four classic categories, and so does
 * a game of theirs that is still running (G.gameCats). Nothing else changes.
 */
export function migrateState(state) {
  if (!state || typeof state !== 'object') return null;
  if (!state.mix || typeof state.mix !== 'object' || Array.isArray(state.mix)) state.mix = {};
  // songs stored by a v3-10 server lose their deezerId (no Deezer any more): a song with a
  // Spotify id or an ISRC stays (it was checked when it came in), one with only a Deezer id goes,
  // and so does a contribution left without songs
  state.mix = Object.fromEntries(Object.entries(state.mix)
    .map(([mid, c]) => [mid, { ...c, tracks: Array.isArray(c?.tracks) ? c.tracks.map((t) => cleanMixTrack({ ...t, checked: true })).filter(Boolean) : [] }])
    .filter(([, c]) => c.tracks.length));
  if (!state.away || typeof state.away !== 'object' || Array.isArray(state.away)) state.away = {};
  // a Discobingo game stored before "Exact jaar" (protocol 4) goes back to the lobby (G.migrateRoom)
  if (state.room && typeof state.room === 'object') state.room = G.migrateRoom(withSettings(state.room));
  // the songs played in this room's earlier games (order.js): fresh songs come first in a new game
  state.played = cleanHistory(state.played);
  // several Spotify links (spotify-links.js): checked again on every load, as if they were new
  if ('spotifyLinks' in state) state.spotifyLinks = cleanLinks(state.spotifyLinks);
  if ('play' in state && !PLAY_SOURCES.includes(state.play)) delete state.play;
  // how the music plays on the phone of a player who took the lead (see playNow)
  if ('leadPlay' in state && !(state.leadPlay && validId(state.leadPlay.mid) && PLAY_SOURCES.includes(state.leadPlay.play))) delete state.leadPlay;
  state.linkUse = cleanLinkUse(state.linkUse, state.members);
  W.migrateWatch(state); // "opvallende activiteit" (watch.mjs)
  return state;
}

/** Most entries of linkUse: one per seat (and the owner); more can only be stale. */
const LINK_USE_MAX = G.MAX_ROOM_PLAYERS + 1;

/**
 * { memberId: clientId } of the phones that said which link they logged in through: only
 * members of the room (`members`: the room's members object; an entry of a phone that left, was
 * removed or belongs to an earlier party of a reused prepared room goes), at most LINK_USE_MAX
 * (the newest win: entries are added at the end).
 */
function cleanLinkUse(u, members = null) {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return {};
  const entries = Object.entries(u).filter(([mid, id]) => validId(mid) && typeof id === 'string' && SPOTIFY_CLIENT_ID_RE.test(id) && (!members || has(members, mid)));
  return Object.fromEntries(entries.slice(-LINK_USE_MAX).map(([mid, id]) => [mid, id.toLowerCase()]));
}

// settings stored before the spelleider chose the Discobingo categories (protocol 5) keep the four
// classic ones the room was made with (G.legacySettings); a new room always has `cats`
const withSettings = (room) => ({ ...room, settings: G.normalizeSettings(G.legacySettings(room.settings || {})) });

/** A member id from a phone: the right form, and never a name an empty object already answers to ("__proto__"). */
export const validId = (id) => typeof id === 'string' && ID_RE.test(id) && G.isSafeId(id);
const has = (obj, key) => !!obj && typeof obj === 'object' && Object.hasOwn(obj, key);

export function randomToken(bytes = 24) {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const hashToken = (t) => sha256Hex(`timetunesr:${t}`);

function versionText(theirs) {
  return Number(theirs) < SERVER_PROTOCOL_VERSION
    ? 'Jouw app is ouder dan die van de server. Ververs de pagina (of sluit de app en open hem opnieuw) en doe dan weer mee.'
    : 'De server heeft een oudere versie dan jouw app. Probeer het over een paar minuten opnieuw.';
}

/** Check a backup copy of a room (from the owner's phone) before it is restored. */
export function validSnapshot(snap, code) {
  if (!snap || typeof snap !== 'object' || snap.v !== 1 || snap.code !== code) return false;
  if (!G.isValidRoom(snap.room) || snap.room.code !== code) return false;
  if (!validId(snap.ownerId)) return false;
  if (!snap.members || typeof snap.members !== 'object') return false;
  const ids = Object.keys(snap.members);
  if (ids.length > G.MAX_ROOM_PLAYERS + 1 || !has(snap.members, snap.ownerId)) return false;
  if (!ids.every((id) => validId(id) && /^[0-9a-f]{64}$/.test(snap.members[id]?.th || ''))) return false;
  return snap.room.players.every((p) => has(snap.members, p.id));
}

/** After a server restart in the middle of a quiz question (the rule: game.js). */
export { restartQuizQuestion };

/** What the players and displays see after the leader went back a step. */
const UNDO_NOTE = 'De spelleider ging een stap terug.';
/** Leader moves that may carry `round`, and the phases they fit in. */
const ROUND_MOVES = { reveal: 'answering', next: 'revealed', continue: 'revealed', finish: 'revealed' };
/** A double or late tap: the move was made for another round or phase than the room is in now. */
function staleMove(room, m) {
  if (m.round === undefined || !Object.hasOwn(ROUND_MOVES, m.t)) return false;
  const g = room.game;
  if (!g || m.round !== g.round || room.phase !== ROUND_MOVES[m.t]) return true;
  // the same round can reach a (next) bingo stop: a second `next` or `continue` of the old screen
  if (m.t === 'next') return G.inBingoStop(room);
  return m.t === 'continue' && m.win === g.disco?.win;
}

export class RoomHub {
  constructor(code, deps = {}) {
    this.code = code;
    this.deps = deps;
    this.now = deps.now || Date.now;
    this.state = null;
    this.conns = new Map(); // connId -> { mid, screen, lastSeen, win, count, pings }
    this.dirty = false;
    this.backupKey = '';
    this.mixVersion = 0;
    this.mixCache = null;
    this.loadedAt = this.now(); // members offline without a record count as away since then
    // the leader's last step (undo.js, with the played history of before it): memory only,
    // never stored, never in a backup; gone after a restart or hibernation
    this.undo = null;
  }

  // ---------- lifecycle ----------
  exists() { return !!this.state; }

  /** A row for the usage log: the game never waits for it and never fails on it. */
  count(event) {
    try { this.deps.usage?.(event)?.catch?.(() => {}); } catch { /* the log is not the game */ }
  }

  /** A fresh room for its owner. Returns { code, token } (the owner's secret). */
  create({ ownerId, name = '', hostPlays = false, settings = {} }) {
    if (this.state) throw Object.assign(new Error('taken'), { code: 'taken' });
    if (!validId(String(ownerId || ''))) throw Object.assign(new Error('bad id'), { code: 'bad' });
    const token = randomToken();
    const ownerName = G.cleanName(name, 'Spelleider');
    const t = this.now();
    this.state = {
      v: 1,
      code: this.code,
      createdAt: t,
      lastActive: t,
      claimed: false,
      ownerId,
      ownerName,
      leaderId: ownerId,
      leaderAwaySince: t,
      members: { [ownerId]: { th: hashToken(token) } },
      room: G.createRoom({ code: this.code, host: hostPlays ? { id: ownerId, name: ownerName } : null, settings }),
      mix: {}, // "Mix van de groep": { memberId: { at, tracks } }, never sent to any phone
      away: {}, // members offline: { memberId: { since, left } } (left = tapped Verlaat)
    };
    this.undo = null;
    this.persist();
    this.count({ type: 'kamer' });
    return { code: this.code, token };
  }

  /** Bring a room back from the owner's backup after a server restart. */
  restore(snap, { id, token }) {
    const ok = (s) => s.ownerId === id && typeof token === 'string' && has(s.members, id) && s.members[id].th === hashToken(token);
    if (this.state) {
      if (ok(this.state)) return { code: this.code, restored: false };
      throw Object.assign(new Error('taken'), { code: 'taken' });
    }
    // an owner's backup of a Discobingo game from before "Exact jaar": the room comes back in the lobby
    if (snap && typeof snap === 'object' && snap.room && typeof snap.room === 'object') snap = { ...snap, room: G.migrateRoom(snap.room) };
    if (!validSnapshot(snap, this.code) || !ok(snap)) throw Object.assign(new Error('bad snapshot'), { code: 'bad' });
    const t = this.now();
    const members = Object.fromEntries(Object.entries(snap.members).map(([k, m]) => [k, { th: m.th }]));
    this.state = {
      v: 1,
      code: this.code,
      createdAt: Number(snap.createdAt) || t,
      lastActive: t,
      claimed: true,
      ownerId: snap.ownerId,
      ownerName: G.cleanName(snap.ownerName, 'Spelleider'),
      leaderId: has(members, snap.leaderId) ? snap.leaderId : snap.ownerId,
      leaderAwaySince: t,
      members,
      room: restartQuizQuestion(withSettings(snap.room), t),
      restoredAt: t,
      mix: {}, // contributions are not in the backup: the phones send them again
      away: {},
      played: cleanHistory(snap.played),
    };
    adoptTally(this.state);
    this.undo = null;
    this.persist();
    return { code: this.code, restored: true };
  }

  /** Public facts for GET /rooms/CODE. */
  info() {
    const s = this.state;
    if (!s) return { exists: false };
    return { exists: true, phase: s.room.phase, players: s.room.players.length, leaderOnline: this.online(s.leaderId), ...(s.prepared ? { name: s.prepared.name } : {}) };
  }

  snapshot() { return this.state; }

  /** Load the persisted state (CF: after the object was evicted) and the open connections. */
  load(state, conns = []) {
    this.state = migrateState(state);
    this.undo = null;
    for (const c of conns) {
      const mid = c.mid || null;
      const screen = !mid && c.screen === true;
      const sid = screen && typeof c.sid === 'string' && SCREEN_SID_RE.test(c.sid) ? c.sid : null;
      this.conns.set(c.connId, { mid, screen, sid, lastSeen: c.lastSeen || this.now(), win: this.now(), count: 0, pings: 0 });
    }
    this.loadedAt = this.now();
  }

  persist() { this.deps.save?.(this.state ? this.state : null); }

  // ---------- connections ----------
  open(connId) {
    if (this.conns.size >= MAX_CONNS_PER_ROOM) {
      this.sendTo(connId, { t: 'error', code: 'busy', message: 'Er zijn te veel verbindingen met deze kamer.' });
      this.deps.drop?.(connId, 1013, 'busy');
      return false;
    }
    const t = this.now();
    this.conns.set(connId, { mid: null, screen: false, lastSeen: t, win: t, count: 0, pings: 0 });
    this.attach(connId);
    return true;
  }

  attach(connId) {
    const c = this.conns.get(connId);
    if (c) this.deps.attach?.(connId, { mid: c.mid, lastSeen: c.lastSeen, ...(c.screen ? { screen: true, ...(c.sid ? { sid: c.sid } : {}) } : {}) });
  }

  /** Displays connected now (welcomed ones). */
  screenCount() {
    let n = 0;
    for (const c of this.conns.values()) if (c.screen) n++;
    return n;
  }

  close(connId) {
    const c = this.conns.get(connId);
    if (!c) return;
    this.conns.delete(connId);
    if (c.mid && this.state) {
      this.lost(c.mid, this.seenAt(connId, c));
      this.markAway(c.mid);
      if (c.mid === this.state.leaderId && !this.online(c.mid)) {
        this.state.leaderAwaySince = this.now();
        this.persist();
      }
      this.quizCheck(); // the question does not wait for somebody who dropped out
      this.changed();
    } else if (c.screen) this.refresh(); // meta.screens
  }

  /** Quiz: close the question when everybody online has answered or the time is up. */
  quizCheck() {
    const s = this.state;
    if (!s || s.room.game?.kind !== 'quiz') return false;
    if (!quizRoundOver(s.room, this.now(), this.presence())) return false;
    s.room = G.reveal(s.room, { now: this.now() });
    this.undo = null; // the answer is out: nothing to go back to
    return true;
  }

  /**
   * Discobingo: start or stop the shared countdown to the automatic reveal (everybody online
   * answered) and reveal when it has run out. The moment lives in the stored room
   * (game.disco.autoAt), so the Node timer (wake) and the Cloudflare alarm (nextTick) both find
   * it again after a restart or hibernation; reveal() only ever runs on a round still being
   * answered, so it can not happen twice or for a round that has moved on. The same for
   * Automodus' next song (game.disco.nextAt). Returns: changed?
   */
  discoCheck() {
    const s = this.state;
    if (!s || s.room.game?.kind !== 'disco') return false;
    const t = this.now();
    let room = s.room;
    if (room.phase === 'answering') {
      const pres = this.presence();
      room = G.armAutoReveal(room, t, pres);
      if (G.autoRevealNow(room, t, pres)) {
        room = G.reveal(room, { now: t });
        this.undo = null;
      }
    }
    // Automodus: the result stays AUTO_NEXT_MS in view, then the next song (nextRound only ever
    // runs on a revealed round without a bingo stop or an open doubt: autoNextDue)
    if (room.phase === 'revealed') {
      room = G.armAutoNext(room, t);
      if (G.autoNextNow(room, t)) {
        const before = room;
        room = G.nextRound(room, { now: t, online: this.presence() });
        this.setUndo(before, 'next', s.played);
      }
    }
    if (room === s.room) return false;
    s.room = room;
    return true;
  }

  /** The leader may go back from here to `room` (the one before the step; rooms are never mutated). */
  setUndo(room, what, played) {
    this.undo = makeUndo(room, what, this.now(), { played, watch: this.state.watch });
  }

  /** The leader goes back one step. Throws GameError 'undo' (wrong id, too late, other players). */
  takeBack(id) {
    const s = this.state;
    const u = this.undo;
    if (!u || id !== u.id) throw new G.GameError('undo', 'Teruggaan kan niet meer.');
    s.room = applyUndo(u, s.room, this.now());
    if (u.what === 'start' || u.what === 'again') cancelTally(s);
    if (u.played === undefined) delete s.played;
    else s.played = u.played;
    // back into the earlier game: its own log again; else only drop the undone rounds
    if (u.what === 'lobby' || u.what === 'again' || u.what === 'start') s.watch = u.watch;
    else W.rewind(s);
    this.undo = null;
    this.note = UNDO_NOTE; // sent once the whole message went through (guarded)
  }

  /** A short message for the players and the displays (not the leader, who did it). */
  tellOthers(message) {
    const text = JSON.stringify({ t: 'note', message });
    for (const [connId, c] of this.conns) if (c.screen || (c.mid && c.mid !== this.state.leaderId)) this.sendTo(connId, text);
  }

  /** The next moment the room needs a tick: the quiz clock or the automatic reveal (or null). */
  nextEvent() {
    const r = this.state?.room;
    return quizNextEvent(r, QUIZ_START_FALLBACK_MS) ?? G.discoNextEvent(r);
  }

  /** The last sign of life of a connection (CF: also the auto-answered pings). */
  seenAt(connId, c) { return Math.max(c.lastSeen, this.deps.lastSeen?.(connId) || 0); }

  /** A player's last connection is gone, for watch.mjs (`seen`: when it was last heard). */
  lost(mid, seen) {
    if (this.state && !this.online(mid)) W.left(this.state, mid, W.lostAt(this.now(), seen));
  }

  /** A member went offline (left = tapped Verlaat): remember since when, for a full room (freeSeat). */
  markAway(mid, left = false) {
    const s = this.state;
    if (!s || !mid || this.online(mid) || !has(s.members, mid)) return;
    s.away = s.away && typeof s.away === 'object' ? s.away : {};
    s.away[mid] = { since: this.now(), left: !!left };
  }

  /**
   * The room is full and somebody new wants in: give up the seat of the member who has been
   * away longest, if they left on purpose or are offline for more than AWAY_SEAT_MS. Never an
   * online member, the owner, the leader or the host's own seat. Returns whether one was freed.
   */
  freeSeat() {
    const s = this.state;
    const t = this.now();
    let pick = null;
    let pickSince = Infinity;
    for (const p of s.room.players) {
      if (p.host || p.id === s.ownerId || p.id === s.leaderId || this.online(p.id)) continue;
      const rec = G.own(s.away, p.id);
      const since = Number.isFinite(rec?.since) ? rec.since : this.loadedAt;
      if (!rec?.left && t - since <= AWAY_SEAT_MS) continue;
      if (since < pickSince) { pick = p.id; pickSince = since; }
    }
    if (!pick) return false;
    s.room = G.removePlayer(s.room, pick);
    s.room = { ...s.room, removed: s.room.removed.filter((x) => x !== pick) }; // may join again (fresh)
    this.undo = null; // other players than before the last step
    delete s.members[pick];
    delete s.away[pick];
    W.forgetPlayer(s, pick);
    if (s.linkUse) delete s.linkUse[pick];
    this.dropContribution(pick);
    return true;
  }

  online(mid) {
    for (const c of this.conns.values()) if (c.mid === mid) return true;
    return false;
  }

  presence() {
    const out = {};
    for (const c of this.conns.values()) if (c.mid) out[c.mid] = true;
    return out;
  }

  sendTo(connId, msg) { this.deps.send?.(connId, typeof msg === 'string' ? msg : JSON.stringify(msg)); }

  fatal(connId, code, message) {
    this.sendTo(connId, { t: 'error', code, message });
    const c = this.conns.get(connId);
    this.conns.delete(connId);
    this.deps.drop?.(connId, 4000, code);
    if (c?.mid && this.state) { this.lost(c.mid, c.lastSeen); this.markAway(c.mid); this.changed(); }
    else if (c?.screen) this.refresh();
  }

  // ---------- messages ----------
  message(connId, raw) {
    const c = this.conns.get(connId);
    if (!c) return;
    const t = this.now();
    c.prevSeen = this.seenAt(connId, c);
    c.lastSeen = t;
    if (t - c.win > RATE_WINDOW_MS) { c.win = t; c.count = 0; c.pings = 0; }
    const text = typeof raw === 'string' ? raw : null;
    if (text === PING_TEXT) {
      if (++c.pings > RATE_MAX_PINGS) { this.fatal(connId, 'ratelimit', 'Te veel berichten. Ververs de pagina.'); return; }
      this.sendTo(connId, PONG_TEXT);
      return;
    }
    if (++c.count > RATE_MAX_MESSAGES) { this.fatal(connId, 'ratelimit', 'Te veel berichten. Ververs de pagina.'); return; }
    const m = parseClientMessage(text);
    if (!m && text && utf8Length(text) > MAX_CLIENT_MESSAGE) {
      // an app keeps its deck below this (fitCards); say what went wrong, keep the connection
      this.sendTo(connId, { t: 'error', code: 'deck', message: `Deze lijst is te groot om te versturen (meer dan ${Math.round(MAX_CLIENT_MESSAGE / 1024)} kB). Kies een kleinere playlist.` });
      return;
    }
    if (!m) { this.sendTo(connId, { t: 'error', code: 'bad', message: 'Onbekend bericht.' }); return; }
    this.guarded(connId, () => {
      if (m.t === 'hello') { this.hello(connId, m); return; }
      if (!this.state) { this.fatal(connId, 'notfound', 'Deze kamer bestaat niet (meer).'); return; }
      if (c.screen) { this.screenAction(connId, m); return; }
      if (!c.mid || !has(this.state.members, c.mid)) { this.sendTo(connId, { t: 'error', code: 'bad', message: 'Zeg eerst hallo.' }); return; }
      this.state.lastActive = t;
      this.action(connId, c.mid, m);
    });
  }

  /**
   * Handle one message as a transaction: nothing is saved or sent until it is done and
   * every phone's state can be rendered. A GameError is a normal refusal; any other error
   * (a bug, or a message nobody thought of) puts the room back as it was, so a bad message
   * can never break the room for everybody or get persisted.
   */
  guarded(connId, fn) {
    const before = this.checkpoint();
    const undoBefore = this.undo;
    this.note = null;
    this.holding = true;
    this.held = false;
    this.heldView = false;
    try {
      fn();
      if ((this.held || this.heldView) && this.state) this.renderAll();
    } catch (e) {
      this.holding = false;
      this.rollback(before);
      this.undo = undoBefore;
      if (e instanceof G.GameError) this.sendTo(connId, { t: 'error', code: e.code || 'bad', message: e.message });
      else {
        console.error('room', this.code, 'message failed, state rolled back:', e?.stack || e);
        this.sendTo(connId, { t: 'error', code: 'bad', message: 'Dat lukte niet.' });
      }
      return;
    } finally {
      this.holding = false;
    }
    if (this.note && this.state) this.tellOthers(this.note);
    this.note = null;
    if (this.held) this.changed();
    else if (this.heldView) this.refresh();
  }

  /** The parts of the state a message can change (the room objects themselves are never mutated). */
  checkpoint() {
    const s = this.state;
    return s ? { ...s, members: { ...s.members }, mix: { ...s.mix }, away: { ...s.away } } : null;
  }

  rollback(saved) {
    if (!saved) return; // the room was created or closed meanwhile: nothing to put back
    this.state = saved;
    this.mixVersion++;
    this.mixCache = null;
  }

  /** Throws when the state of some phone (or the leader's extra part) can not be rendered. */
  renderAll() {
    const s = this.state;
    const pres = this.presence();
    const ids = new Set([...s.room.players.map((p) => p.id), s.ownerId, s.leaderId]);
    for (const id of ids) JSON.stringify(this.stateFor(id, pres));
    JSON.stringify(this.stateForScreen(pres));
  }

  hello(connId, m) {
    const c = this.conns.get(connId);
    if (Number(m.v) !== SERVER_PROTOCOL_VERSION) { this.fatal(connId, 'version', versionText(m.v)); return; }
    const s = this.state;
    if (!s) { this.fatal(connId, 'notfound', 'Deze kamer bestaat niet (meer).'); return; }
    if (m.code && m.code !== this.code) { this.fatal(connId, 'room', 'Deze kamer bestaat niet meer.'); return; }
    if (m.screen === true) { this.helloScreen(connId, m); return; }
    if (c.screen) { this.sendTo(connId, { t: 'error', code: 'screen', message: 'Dit is een groot scherm: dat kijkt alleen mee.' }); return; }
    const id = validId(m.id) ? m.id : null;
    if (!id) { this.fatal(connId, 'bad', 'Onbekende speler.'); return; }
    let token;
    if (has(s.members, id)) {
      if (typeof m.token !== 'string' || !TOKEN_RE.test(m.token) || hashToken(m.token) !== s.members[id].th) {
        this.fatal(connId, 'token', 'Deze plek in de kamer hoort bij een ander toestel. Doe mee met een andere naam of vraag de spelleider om hulp.');
        return;
      }
    } else {
      if (s.room.removed.includes(id)) { this.fatal(connId, 'removed', 'Je bent door de spelleider uit deze kamer gehaald.'); return; }
      if (s.room.players.length >= G.MAX_ROOM_PLAYERS) this.freeSeat(); // room for a newcomer?
      try {
        // the fair start of a late joiner looks at who is online now (not at seats kept by leavers)
        s.room = G.addPlayer(s.room, { id, name: m.name, avatar: m.avatar }, { online: this.presence() });
        this.undo = null; // other players than before the last step
      } catch (e) {
        this.fatal(connId, e.code || 'bad', e.message);
        return;
      }
      token = randomToken();
      s.members[id] = { th: hashToken(token) };
    }
    // the same phone on a new connection (reconnect, second tab): the old one goes
    for (const [other, oc] of this.conns) {
      if (other !== connId && oc.mid === id) {
        // silent for a while (a sleeping phone that never said so): it was gone since then
        const seen = this.seenAt(other, oc);
        if (this.now() - seen > W.QUIET_MS) W.left(s, id, seen);
        this.sendTo(other, { t: 'error', code: 'replaced', message: 'Je speelt in een ander venster of op een ander toestel verder.' });
        this.conns.delete(other);
        this.deps.drop?.(other, 4001, 'replaced');
      }
    }
    c.mid = id;
    if (s.away && has(s.away, id)) delete s.away[id];
    if (m.hidden === true) W.left(s, id, this.now(), { hidden: true });
    else W.returned(s, id, this.now());
    this.attach(connId);
    // the owner's Spotify Client ID goes to the players (a public value; only the form is checked).
    // No cid field (an older app): keep what there is; '' = the owner has none (any more).
    if (id === s.ownerId && Array.isArray(m.links)) this.setLinks(m.links, m.play);
    else if (id === s.leaderId && PLAY_SOURCES.includes(m.play)) s.leadPlay = { mid: id, play: m.play }; // a player who took the lead
    else if (id === s.ownerId && typeof m.cid === 'string') {
      // an app of before the links: one Client ID, and the list follows it
      if (SPOTIFY_CLIENT_ID_RE.test(m.cid)) s.spotifyClientId = m.cid.toLowerCase();
      else if (m.cid === '') delete s.spotifyClientId;
      delete s.spotifyLinks;
    }
    s.claimed = true;
    s.lastActive = this.now();
    if (id === s.leaderId) s.leaderAwaySince = null;
    else if (m.name && s.room.players.some((p) => p.id === id)) s.room = G.addPlayer(s.room, { id, name: m.name }); // name update
    // the phone's avatar comes along with every hello; on a known seat it only changes in the lobby
    if (isAvatar(m.avatar) && s.room.phase === 'lobby' && s.room.players.some((p) => p.id === id)) s.room = G.setAvatar(s.room, id, m.avatar);
    this.sendTo(connId, { t: 'welcome', v: SERVER_PROTOCOL_VERSION, id, code: this.code, ...(token ? { token } : {}), owner: id === s.ownerId });
    this.backupKey = ''; // a (re)connected owner gets a fresh backup
    this.changed();
  }

  /** A display says hello: no id, no token, nothing stored. Again on the same connection: welcome again. */
  helloScreen(connId, m) {
    const c = this.conns.get(connId);
    if (c.mid) { this.sendTo(connId, { t: 'error', code: 'screen', message: 'Deze verbinding hoort al bij een speler.' }); return; }
    const welcome = { t: 'welcome', v: SERVER_PROTOCOL_VERSION, code: this.code, screen: true };
    if (c.screen) {
      // again on the same connection: nothing changes for anybody else, so only this display hears
      this.sendTo(connId, welcome);
      this.sendTo(connId, this.stateForScreen(this.presence()));
      return;
    }
    const before = this.screenCount();
    // `sid`: the display tab's own random id; its earlier connection (dropped silently) gives up its slot
    const sid = typeof m.sid === 'string' && SCREEN_SID_RE.test(m.sid) ? m.sid : null;
    if (sid) for (const [other, oc] of [...this.conns]) if (other !== connId && oc.screen && oc.sid === sid) this.dropScreen(other);
    // still full: the display heard from longest ago makes room (it is told, and does not come back by itself)
    while (this.screenCount() >= MAX_SCREENS_PER_ROOM) {
      let oldest = null;
      let seen = Infinity;
      for (const [other, oc] of this.conns) {
        if (!oc.screen) continue;
        const at = Math.max(oc.lastSeen, this.deps.lastSeen?.(other) || 0);
        if (at < seen) { seen = at; oldest = other; }
      }
      this.dropScreen(oldest);
    }
    c.screen = true;
    c.sid = sid;
    this.attach(connId);
    this.sendTo(connId, welcome);
    if (this.screenCount() !== before) this.refresh(); // meta.screens changed: everybody
    else this.sendTo(connId, this.stateForScreen(this.presence())); // a slot changed hands: only the newcomer
  }

  /** Another display takes this display's slot. */
  dropScreen(connId) {
    this.sendTo(connId, { t: 'error', code: 'screenreplaced', message: 'Een ander groot scherm volgt deze kamer nu. Er kunnen er 4 tegelijk meekijken.' });
    this.conns.delete(connId);
    this.deps.drop?.(connId, 4001, 'screenreplaced');
  }

  /** POST /rooms/CODE/seat: does this id + token still have a seat here? Tells nothing without the token. */
  hasSeat(id, token) {
    const s = this.state;
    return !!s && validId(id) && typeof token === 'string' && TOKEN_RE.test(token) && has(s.members, id) && s.members[id].th === hashToken(token);
  }

  /** A display only watches: leave closes it, everything else is refused (the connection stays). */
  screenAction(connId, m) {
    if (m.t === 'leave') {
      this.conns.delete(connId);
      this.deps.drop?.(connId, 1000, 'leave');
      this.refresh();
      return;
    }
    this.sendTo(connId, { t: 'error', code: 'screen', message: 'Dit is een groot scherm: dat kijkt alleen mee.' });
  }

  action(connId, mid, m) {
    const s = this.state;
    const isLeader = mid === s.leaderId;
    if (LEADER_TYPES.includes(m.t) && !isLeader) {
      this.sendTo(connId, { t: 'error', code: 'notleader', message: 'Alleen de spelleider kan dat doen.' });
      return;
    }
    const r = s.room;
    if (staleMove(r, m)) return;
    switch (m.t) {
      case 'answer':
        if (r.game && m.round !== r.game.round) return; // an answer for an earlier song
        W.returned(s, mid, this.now()); // answering: here again, also when "visible" never came
        s.room = G.submitAnswer(r, mid, m.answer, { now: this.now() });
        W.answered(s, mid, this.now());
        this.quizCheck();
        break;
      // the app on this phone went to the background or came back (nothing anybody sees changes)
      case 'app': {
        const c = this.conns.get(connId);
        const before = [s.gone, s.watch];
        if (m.hidden === true) W.left(s, mid, this.now(), { hidden: true });
        else {
          // came back without ever saying it left: a long silence was the absence
          if (this.now() - c.prevSeen > W.QUIET_MS) W.left(s, mid, c.prevSeen);
          W.returned(s, mid, this.now());
        }
        if (before[0] !== s.gone || before[1] !== s.watch) this.persist();
        return;
      }
      // the leader: the notice is read, or notices for one player off / on
      case 'watch':
        if (m.seen) W.acknowledge(s, m.seen);
        else W.mute(s, m.pid, m.mute === true);
        break;
      case 'playing':
        if (r.game?.kind === 'quiz' && m.round === r.game.round) s.room = startQuizClock(r, this.now());
        break;
      case 'withdraw': s.room = G.withdrawAnswer(r, mid); break;
      case 'avatar': s.room = G.setAvatar(r, mid, m.avatar); break;
      case 'react': this.react(mid, m); return; // never stored, nothing else changes
      case 'stamp': {
        // a square of an earlier round (`disco.late`) comes with that round's number
        const mine = G.own(r.game?.disco?.late, mid);
        const late = !!mine && m.round === mine.round;
        if (!r.game || (!late && m.round !== r.game.round)) return; // a choice for an earlier round
        if (late && mine.at != null) return; // chosen already: a double tap
        if (m.keep === true) { s.room = G.keepJoker(r, mid); break; }
        const index = m.index === null ? null : Number.isInteger(m.index) && m.index >= 0 && m.index < 25 ? m.index : undefined;
        if (index === undefined) throw new G.GameError('answer', 'Kies een vakje.');
        if (m.joker !== undefined && typeof m.joker !== 'boolean') throw new G.GameError('answer', 'Kies een vakje.');
        if (late && index === null) return;
        s.room = (late ? G.lateStamp : G.stampSquare)(r, mid, index, { joker: m.joker === true });
        break;
      }
      case 'judge': {
        if (typeof m.ok !== 'boolean' || typeof m.pid !== 'string') throw new G.GameError('bad', 'Kies Goed of Fout.');
        if (!r.players.some((p) => p.id === m.pid)) throw new G.GameError('answer', 'Deze speler heeft geen antwoord om te beoordelen.');
        s.room = G.judgeResult(r, m.pid, m.ok);
        this.undo = null;
        break;
      }
      case 'settings': {
        const patch = m.patch && typeof m.patch === 'object' ? m.patch : {};
        s.room = G.setSettings(r, patch);
        // a LIVE_SETTINGS switch (or the same value again) keeps the way back
        const rules = (room) => JSON.stringify(Object.entries(room.settings).filter(([k]) => !G.LIVE_SETTINGS.includes(k)));
        if (rules(s.room) !== rules(r)) this.undo = null;
        break;
      }
      case 'start': {
        if (r.phase !== 'lobby' && r.phase !== 'won') throw new G.GameError('busy', 'Het spel is al bezig.');
        const seed = Number.isInteger(m.seed) ? m.seed >>> 0 : gameSeed();
        const mix = r.settings.music === 'mix';
        const cards = mix ? this.mixCards({ seed, play: m.play, history: s.played }) : cleanCards(m.cards);
        // a quiz from the mix takes its wrong artists / titles from the leader's own music, never
        // from other players' favourites (those would show up before they are played)
        const pool = mix && r.settings.game === 'quiz' ? cleanCards(m.cards) : null;
        const now = this.now();
        // the songs of the earlier games in this room come last (fresh first, order.js)
        const history = s.played || emptyHistory();
        const played = s.played;
        s.room = r.phase === 'won' ? G.playAgain(r, { cards, seed, now, pool, history }) : G.startGame(r, { cards, seed, now, pool, history });
        s.played = nextGame(history);
        if (mix) {
          const play = m.play === 'spotify' ? 'spotify' : 'preview';
          s.room = { ...s.room, game: { ...s.room.game, mix: true, play } };
          this.notePlay(mid, play); // the phone that starts the game is the one that plays it
        }
        this.setUndo(r, r.phase === 'won' ? 'again' : 'start', played);
        delete s.watch; // a new game starts at zero
        break;
      }
      case 'mix-add': {
        const cur = (has(s.mix, mid) && s.mix[mid].tracks) || [];
        const out = addToContribution(cur, m.tracks, { roomTotal: contributionTotal(s.mix) });
        if (out.added) { s.mix[mid] = { at: this.now(), tracks: out.list }; this.mixVersion++; }
        if (out.refused) {
          this.sendTo(connId, { t: 'error', code: 'mix', message: out.list.length >= MIX_PER_PLAYER ? `Je deelt al het maximum van ${MIX_PER_PLAYER} nummers.` : 'Niet alle nummers konden worden toegevoegd (ongeldig, of de mix van deze kamer is vol).' });
        }
        if (!out.added) return;
        break;
      }
      case 'links': {
        // the owner's links (a link added or renamed in the lobby), and how the music plays on
        // the sender's phone: the links only from the owner (the guests are on the owner's Spotify
        // apps), the way of playing from the owner and from a player who leads now
        if (mid !== s.ownerId && mid !== s.leaderId) throw new G.GameError('notleader', 'Alleen de spelleider kan de Spotify-links van de kamer instellen.');
        const before = JSON.stringify([s.spotifyLinks, s.spotifyClientId, s.play, s.leadPlay]);
        if (mid === s.ownerId && Array.isArray(m.links)) this.setLinks(m.links, m.play);
        else this.notePlay(mid, m.play);
        if (JSON.stringify([s.spotifyLinks, s.spotifyClientId, s.play, s.leadPlay]) === before) return;
        break;
      }
      case 'link': {
        // a phone logged in through link i of this room: only the index, checked against the list
        const list = this.links();
        const i = m.i;
        if (!Number.isInteger(i) || i < 0 || i >= list.length) return;
        const id = list[i].id;
        if (s.linkUse?.[mid] === id) return;
        const use = cleanLinkUse(s.linkUse, s.members);
        delete use[mid]; // to the end: the newest stays when the cap cuts
        s.linkUse = cleanLinkUse({ ...use, [mid]: id }, s.members);
        break;
      }
      case 'mix-clear': {
        if (!has(s.mix, mid)) return;
        this.dropContribution(mid);
        break;
      }
      case 'reveal':
        s.room = G.reveal(r, { now: this.now() });
        this.undo = null;
        break;
      case 'override': {
        if (!r.players.some((p) => p.id === m.pid)) throw new G.GameError('answer', 'Deze speler heeft geen antwoord om te beoordelen.');
        s.room = G.overrideResult(r, m.pid);
        this.undo = null;
        break;
      }
      case 'next':
        s.room = G.nextRound(r, { now: this.now(), online: this.presence() });
        this.setUndo(r, 'next', s.played);
        break;
      // Discobingo: "Wacht nog" (no automatic reveal this round), and the bingo stop's choices
      case 'hold':
        // for an earlier round: nothing to hold. After the reveal (also an automatic one just
        // before the tap) it is Automodus' next song that waits
        if (!r.game || m.round !== r.game.round) return;
        if (r.phase === 'answering') s.room = G.holdAutoReveal(r);
        else if (r.phase === 'revealed' && r.game.kind === 'disco') s.room = G.holdAutoNext(r);
        else return;
        break;
      case 'continue':
        if (typeof m.win !== 'string') throw new G.GameError('answer', 'Kies 2 lijnen of een volle kaart.');
        s.room = G.continueGame(r, m.win, { now: this.now(), online: this.presence() });
        this.setUndo(r, 'continue', s.played);
        break;
      case 'finish':
        s.room = G.finishGame(r);
        this.setUndo(r, 'finish', s.played);
        break;
      case 'lobby':
        if (r.phase === 'lobby') return; // a second tap keeps the way back
        s.room = G.backToLobby(r);
        this.setUndo(r, 'lobby', s.played); // also from the winner screen: the prizes are worth going back to
        break;
      case 'undo': this.takeBack(m.id); break;
      case 'remove': {
        const pid = typeof m.pid === 'string' ? m.pid : '';
        if (pid === s.ownerId || pid === mid) throw new G.GameError('host', 'De spelleider kan zichzelf niet verwijderen.');
        if (!s.room.players.some((p) => p.id === pid) && !has(s.members, pid)) return; // gone already (or never there)
        s.room = G.removePlayer(r, pid);
        this.undo = null;
        delete s.members[pid];
        if (s.away) delete s.away[pid];
        W.forgetPlayer(s, pid);
        if (s.linkUse) delete s.linkUse[pid];
        this.dropContribution(pid);
        for (const [other, oc] of [...this.conns]) {
          if (oc.mid === pid) {
            this.sendTo(other, { t: 'error', code: 'removed', message: 'De spelleider heeft je uit de kamer gehaald.' });
            this.conns.delete(other);
            this.deps.drop?.(other, 4000, 'removed');
          }
        }
        break;
      }
      case 'leave': {
        if (mid === s.ownerId) return; // the owner closes the room instead
        if (r.game) {
          // during a game (also on the winner screen) the seat stays: card, stamps, score,
          // this round's result and the member token, so the same phone can come back to
          // exactly that seat. The player is just away, like after a closed tab; their part
          // of the "Mix van de groep" stays in this game too (see dropContribution).
        } else {
          // in the lobby nothing is lost: off the list (they may join again later)
          s.room = G.removePlayer(r, mid);
          s.room = { ...s.room, removed: s.room.removed.filter((x) => x !== mid) };
          this.undo = null;
          delete s.members[mid];
          W.forgetPlayer(s, mid);
          if (s.linkUse) delete s.linkUse[mid];
          this.dropContribution(mid);
        }
        if (s.leaderId === mid) { s.leaderId = s.ownerId; s.leaderAwaySince = this.online(s.ownerId) ? null : this.now(); }
        this.conns.delete(connId);
        this.deps.drop?.(connId, 1000, 'leave');
        if (r.game) { this.lost(mid, this.now()); this.markAway(mid, true); }
        this.quizCheck(); // the question does not wait for somebody who left
        break;
      }
      case 'lead': {
        if (isLeader) break;
        if (mid !== s.ownerId) {
          if (!s.room.players.some((p) => p.id === mid)) throw new G.GameError('lead', 'Alleen een speler kan de leiding overnemen.');
          // a room set up in advance is led from the account's device until a game runs
          if (leadLocked(s)) throw new G.GameError('lead', 'Deze kamer is klaargezet: de spelleider opent hem zo. Tot het spel begint kan niemand anders de leiding nemen.');
          if (this.online(s.leaderId)) throw new G.GameError('leaderonline', 'De spelleider is er weer.');
          const away = this.now() - (s.leaderAwaySince ?? this.now());
          if (away < TAKEOVER_MS) throw new G.GameError('wait', `Wacht nog ${Math.ceil((TAKEOVER_MS - away) / 1000)} s: misschien komt de spelleider terug.`);
        }
        s.leaderId = mid;
        s.leaderAwaySince = null;
        break;
      }
      case 'close': {
        if (mid !== s.ownerId && !isLeader) throw new G.GameError('notleader', 'Alleen de spelleider kan de kamer sluiten.');
        this.undo = null;
        // a prepared room is emptied instead: its code stays valid for the account (prepared.mjs)
        if (s.prepared) resetPrepared(this, 'closed', 'De spelleider heeft de kamer gesloten.');
        else this.shutdown('closed', 'De spelleider heeft de kamer gesloten.');
        return;
      }
      default: return;
    }
    this.changed();
  }

  /** Songs for a game from the "Mix van de groep" (throws a GameError when there are too few). */
  mixCards({ seed, play, history = null }) {
    const s = this.state;
    const names = Object.fromEntries(Object.keys(s.mix).map((pid) => [pid, s.room.players.find((p) => p.id === pid)?.name || (pid === s.ownerId ? s.ownerName : 'Speler')]));
    try {
      return buildMix(s.mix, {
        seed,
        source: play === 'spotify' ? 'spotify' : 'preview',
        need: mixMinimum(s.room.settings, s.room.players.length),
        names,
        history,
      });
    } catch (e) {
      if (e instanceof MixError) {
        const left = e.need - e.have;
        throw new G.GameError('mix', `Te weinig nummers in de mix van de groep: nog ${left} nodig (${e.have} van ${e.need}).`);
      }
      throw e;
    }
  }

  /**
   * A member withdraws (or leaves): forget the songs, and take the ones nobody else added
   * out of a running game from the mix (songs already played stay where they are).
   */
  dropContribution(mid) {
    const s = this.state;
    if (!has(s.mix, mid)) return;
    delete s.mix[mid];
    this.mixVersion++;
    this.undo = null; // withdrawn songs must not come back by going back a step
    const g = s.room.game;
    if (!g?.mix) return;
    const songs = { ...g.songs };
    const pile = [];
    for (const id of g.pile) {
      const c = songs[id];
      if (c?.from?.includes(mid)) {
        if (c.from.length === 1) { delete songs[id]; continue; }
        const keep = c.from.map((f, i) => [f, c.by?.[i]]).filter(([f]) => f !== mid);
        songs[id] = { ...c, from: keep.map((x) => x[0]), by: keep.map((x) => x[1] || 'Speler') };
      }
      pile.push(id);
    }
    s.room = { ...s.room, game: { ...g, songs, pile } };
  }

  /**
   * A reaction (party.js REACTIONS) from a seated player: in the lobby, after answering the
   * running question, after the reveal or on the winner screen; at most one per REACT_GAP_MS
   * per player and REACT_ROOM_MAX per REACT_ROOM_WINDOW_MS per room. Passed on at once to the
   * displays and the leader only, never stored and never part of a state (a display that
   * connects later does not get it). Anything refused is dropped without an answer.
   */
  react(mid, m) {
    const s = this.state;
    const r = s.room;
    const p = r.players.find((x) => x.id === mid);
    if (!p || !isReaction(m.emoji)) return;
    const g = r.game;
    if (r.phase === 'answering' && !(G.own(g?.per, mid) && G.own(g?.answers, mid))) return;
    if (!['lobby', 'answering', 'revealed', 'won'].includes(r.phase)) return;
    const t = this.now();
    const log = (this.reactLog ??= { last: new Map(), recent: [] });
    if (t - (log.last.get(mid) ?? -Infinity) < REACT_GAP_MS) return;
    log.recent = log.recent.filter((x) => t - x < REACT_ROOM_WINDOW_MS);
    if (log.recent.length >= REACT_ROOM_MAX) return;
    log.last.set(mid, t);
    log.recent.push(t);
    const text = JSON.stringify({ t: 'react', id: p.id, name: p.name, avatar: avatarOf(p), emoji: m.emoji, at: t });
    for (const [connId, c] of this.conns) if (c.screen || (c.mid && c.mid === s.leaderId)) this.sendTo(connId, text);
  }

  /** Close the room for everybody and forget it. */
  shutdown(code, message) {
    for (const connId of [...this.conns.keys()]) {
      this.sendTo(connId, { t: 'error', code, message });
      this.deps.drop?.(connId, 4000, code);
    }
    this.conns.clear();
    finishTally(this.state, code === 'expired' ? this.state?.lastActive : this.now(), (e) => this.count(e));
    this.state = null;
    this.undo = null;
    this.persist();
  }

  // ---------- state to the phones ----------
  changed() {
    if (!this.state) return;
    // Discobingo's countdown follows every change (an answer, somebody joining or leaving ...);
    // inside a message it is part of the transaction
    this.discoCheck();
    if (this.holding) { this.held = true; return; } // a message is being handled: see guarded()
    this.notePlayed();
    stepTally(this.state, this.now(), (e) => this.count(e));
    W.syncWatch(this.state, this.now());
    this.persist();
    this.deps.wake?.(this.nextEvent());
    this.refresh();
  }

  /**
   * Remember the songs this game has played (the song of the round once it is revealed, and the
   * start cards of a Tijdlijn game) in the room's history. Server state only: never in a
   * phone's view. A song that is still being answered is not "played" yet (back to the lobby
   * before the reveal: it may come again). Nothing new: s.played stays the same object.
   */
  notePlayed() {
    const s = this.state;
    const g = s?.room?.game;
    if (!g || !g.songs || s.room.phase === 'lobby' || !(s.played?.n > 0)) return;
    const ids = [];
    if (g.current != null && s.room.phase === 'revealed') ids.push(g.current);
    if (g.round <= 1 && g.kind === 'timeline') for (const p of Object.values(g.per || {})) for (const id of p.timeline || []) ids.push(id);
    const songs = ids.map((id) => g.songs[id]).filter(Boolean);
    if (songs.length) s.played = markPlayed(s.played, songs);
  }

  /** Send everybody a fresh state, without saving (nothing stored changed: a display came or went). */
  refresh() {
    if (!this.state) return;
    if (this.holding) { this.heldView = true; return; }
    if (this.dirty) return;
    this.dirty = true;
    queueMicrotask(() => {
      this.dirty = false;
      try { this.broadcast(); } catch (e) { console.error('room', this.code, 'broadcast failed:', e?.stack || e); }
    });
  }

  meta(mid) {
    const s = this.state;
    const leader = s.room.players.find((p) => p.id === s.leaderId);
    const links = this.links();
    const mine = mid != null && has(s.linkUse, mid) ? links.findIndex((l) => l.id === s.linkUse[mid]) : -1;
    const leaderOnline = this.online(s.leaderId);
    return {
      you: mid,
      owner: mid === s.ownerId,
      leader: mid === s.leaderId,
      leaderId: s.leaderId,
      leaderName: leader?.name || s.ownerName,
      leaderIsOwner: s.leaderId === s.ownerId,
      leaderOnline,
      leaderAwayMs: leaderOnline ? 0 : Math.max(0, this.now() - (s.leaderAwaySince ?? this.now())),
      // null while nobody may take over (a prepared room in the lobby): see takeover
      takeoverMs: leadLocked(s) ? null : TAKEOVER_MS,
      takeover: !leadLocked(s), // may a player take the lead when the leader stays away?
      prepared: !!s.prepared, // set up in advance by an account (prepared.mjs)
      // a prepared room in the lobby whose owner's device is not here (not opened yet, or gone again)
      waitingForOwner: !!s.prepared && s.room.phase === 'lobby' && !this.online(s.ownerId),
      restored: !!s.restoredAt,
      now: this.now(), // the server's clock, for the Quiz countdown
      // "Mix van de groep": counts only, never a title
      mix: { ...this.mixCounts(), mine: (mid != null && has(s.mix, mid) && s.mix[mid].tracks?.length) || 0 },
      screens: this.screenCount(), // displays ("groot scherm") watching this room
      ...(s.prepared ? { roomName: s.prepared.name } : {}), // a prepared room's public name
      // the spelleider's Spotify Client ID, so players can log in for "Doe mijn favorieten erbij"
      spotifyClientId: typeof s.spotifyClientId === 'string' && SPOTIFY_CLIENT_ID_RE.test(s.spotifyClientId) ? s.spotifyClientId : null,
      // the spelleider's links (spotify-links.js): a player chooses "link 1 of link 2" when logging in
      spotifyLinks: links,
      play: this.playNow(),
      myLink: mine >= 0 ? mine : null,
      // per link how many phones logged in through it: counts only, for the leader only
      ...(mid != null && mid === s.leaderId ? { linkUse: linkCounts(links, s.linkUse, this.linkMembers()), undo: undoInfo(this.undo, this.now()) } : {}),
    };
  }

  /** The room's links: the owner's list, or (an owner app of before) its single Client ID. */
  links() {
    const s = this.state;
    if (Array.isArray(s.spotifyLinks)) return s.spotifyLinks;
    return typeof s.spotifyClientId === 'string' && SPOTIFY_CLIENT_ID_RE.test(s.spotifyClientId) ? [{ id: s.spotifyClientId, name: '' }] : [];
  }

  /** The owner's hello / links message: the list (checked), the first one for older phones, and how the music plays. */
  setLinks(raw, play) {
    const s = this.state;
    const list = cleanLinks(raw);
    s.spotifyLinks = list;
    if (list.length) s.spotifyClientId = list[0].id;
    else delete s.spotifyClientId;
    if (PLAY_SOURCES.includes(play)) s.play = play;
  }

  /** How the phone `mid` plays the music ('spotify' | 'preview'): the owner's in s.play, a player who leads in s.leadPlay. */
  notePlay(mid, play) {
    const s = this.state;
    if (!PLAY_SOURCES.includes(play)) return;
    if (mid === s.ownerId) s.play = play;
    else if (mid === s.leaderId) s.leadPlay = { mid, play };
  }

  /**
   * meta.play: how the music plays NOW, i.e. on the phone of the current leader (that phone
   * plays the songs: the guests' phones decide by it whether a song needs an Apple Music
   * fragment). The owner's device as told in its hello / links message; after a take-over the
   * new leader's (its hello, links message or start); a leader that never said: the owner's.
   */
  playNow() {
    const s = this.state;
    const p = s.leaderId !== s.ownerId && s.leadPlay?.mid === s.leaderId ? s.leadPlay.play : s.play;
    return PLAY_SOURCES.includes(p) ? p : null;
  }

  /** Who counts for the link counts: the players in the room (not the owner himself, not who left). */
  linkMembers() {
    const s = this.state;
    return s.room.players.map((p) => p.id).filter((id) => id !== s.ownerId && has(s.members, id));
  }

  /** Counts of the mix, worked out again only when a contribution changed. */
  mixCounts() {
    if (!this.mixCache || this.mixCache.version !== this.mixVersion || this.mixCache.state !== this.state.mix) {
      this.mixCache = { version: this.mixVersion, state: this.state.mix, stats: mixStats(this.state.mix) };
    }
    return this.mixCache.stats;
  }

  /** What the leader's screen needs to run the room (no future songs, the running one only for the music phone). */
  summary(forLeader) {
    const r = this.state.room;
    const g = r.game;
    return {
      v: 1,
      code: r.code,
      phase: r.phase,
      settings: { ...r.settings },
      players: r.players.map((p) => ({ id: p.id, name: p.name, host: !!p.host, avatar: avatarOf(p) })),
      removed: [],
      game: g ? {
        kind: g.kind,
        round: g.round,
        size: g.size,
        goal: g.goal,
        left: g.pile.length,
        current: forLeader ? g.current : null,
        results: g.results ? Object.fromEntries(Object.entries(g.results).map(([id, x]) => [id, {
          none: !!x.none, pass: !!x.pass, correct: !!x.correct, doubt: !!x.doubt, typed: !!x.typed, overridden: !!x.overridden,
          ...(g.kind === 'disco' ? { verdict: x.verdict ?? null, decided: !!x.decided } : {}),
        }])) : null,
        roundWinners: g.roundWinners.slice(),
        winners: (g.winners || []).slice(),
      } : null,
    };
  }

  stateFor(mid, pres) {
    const s = this.state;
    const r = s.room;
    const msg = { t: 'state', view: viewFor(r, mid, pres), meta: this.meta(mid) };
    if (mid === s.ownerId || mid === s.leaderId) {
      const isLeader = mid === s.leaderId;
      const g = r.game;
      msg.lead = {
        room: this.summary(isLeader),
        spectator: viewFor(r, SPECTATOR, pres),
        // the music phone (and only that one) gets the running song before the reveal
        song: isLeader && g && (r.phase === 'answering' || r.phase === 'revealed') && g.current ? { ...g.songs[g.current] } : null,
      };
      // "opvallende activiteit": the leading phone only, never in the backup or a view
      const watch = isLeader ? W.report(s) : null;
      if (watch) msg.lead.watch = watch;
    }
    return msg;
  }

  /** What a display gets: the public spectator view (nobody's own part) and the meta of nobody. */
  stateForScreen(pres) {
    return { t: 'state', view: viewFor(this.state.room, SPECTATOR, pres), meta: { ...this.meta(null), screen: true } };
  }

  broadcast() {
    if (!this.state) return;
    const pres = this.presence();
    let ownerConn = null;
    let screenText = null; // the same for every display: rendered once
    for (const [connId, c] of this.conns) {
      if (c.screen) {
        try { screenText ??= JSON.stringify(this.stateForScreen(pres)); this.sendTo(connId, screenText); } catch (e) { console.error('room', this.code, 'state for a screen failed:', e?.message || e); }
        continue;
      }
      if (!c.mid) continue;
      // one phone whose state can not be rendered must not keep the others waiting
      try { this.sendTo(connId, this.stateFor(c.mid, pres)); } catch (e) { console.error('room', this.code, 'state for', c.mid, 'failed:', e?.message || e); }
      if (c.mid === this.state.ownerId) ownerConn = connId;
    }
    if (ownerConn) this.maybeBackup(ownerConn);
  }

  /** The owner's phone keeps a copy of the room, so a restarted server can be refilled. */
  maybeBackup(connId) {
    const s = this.state;
    const g = s.room.game;
    const key = JSON.stringify([s.room.phase, g?.round, g?.seed, s.room.players.map((p) => p.id), s.room.removed.length, s.room.settings, s.leaderId, g?.results && Object.values(g.results).map((x) => x.verdict ?? x.correct), g?.disco?.choices, g?.disco?.win, g?.disco?.stages?.length, g?.disco?.late, g?.disco?.keep]);
    if (key === this.backupKey) return;
    this.backupKey = key;
    // A game from the mix holds other players' favourites: those never go to the owner's
    // phone. Its backup is the room in the lobby (after a restore the phones send their
    // contributions again and the leader starts a new game).
    const room = g?.mix ? G.backToLobby(s.room) : G.withoutAnswerTimes(s.room);
    const snap = { v: 1, code: s.code, createdAt: s.createdAt, ownerId: s.ownerId, ownerName: s.ownerName, leaderId: s.leaderId, members: s.members, room, played: s.played || emptyHistory() };
    this.sendTo(connId, { t: 'backup', snap });
  }

  // ---------- time ----------
  /** Housekeeping: drop dead connections, let an idle room expire. Returns { expired }. */
  tick() {
    const t = this.now();
    for (const [connId, c] of [...this.conns]) {
      const seen = Math.max(c.lastSeen, this.deps.lastSeen?.(connId) || 0);
      if (t - seen > STALE_MS) {
        this.conns.delete(connId);
        this.deps.drop?.(connId, 4002, 'stale');
        if (c.mid && this.state) {
          this.lost(c.mid, seen);
          this.markAway(c.mid);
          if (c.mid === this.state.leaderId && !this.online(c.mid)) { this.state.leaderAwaySince = t; this.persist(); }
          this.changed();
        } else if (c.screen) this.refresh();
      }
    }
    const s = this.state;
    if (!s) return { expired: false, empty: true };
    if (stepTally(s, t, (e) => this.count(e))) this.persist();
    // Quiz: the safety net for the clock start, and the end of the thinking time
    const g = s.room.game;
    if (g?.kind === 'quiz' && s.room.phase === 'answering') {
      let moved = false;
      if (g.quiz.startedAt == null && t >= (g.quiz.openedAt || 0) + QUIZ_START_FALLBACK_MS) { s.room = startQuizClock(s.room, t); moved = true; }
      if (this.quizCheck()) moved = true;
      if (moved) this.changed();
    }
    // Discobingo: the automatic reveal (and Automodus' next song) when its countdown has run out
    if (g?.kind === 'disco' && (s.room.phase === 'answering' || s.room.phase === 'revealed') && this.discoCheck()) this.changed();
    const limit = idleLimit(s);
    if (t - s.lastActive > limit) {
      this.shutdown('expired', 'Deze kamer is verlopen omdat er lang niet gespeeld is. Maak een nieuwe kamer.');
      return { expired: true };
    }
    // leader away: the phones count down to "take over" themselves; a fresh state tells them the server's view
    return { expired: false };
  }

  /** When tick() must run next (CF alarm). */
  nextTick() {
    const s = this.state;
    if (!s) return null;
    const quiz = this.nextEvent();
    if (quiz != null) return Math.min(quiz, this.conns.size ? this.now() + 15000 : quiz);
    if (this.conns.size) return this.now() + 15000;
    return Math.min(s.lastActive + idleLimit(s) + 1000, tallyDue(s) ?? Infinity);
  }
}
