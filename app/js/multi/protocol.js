// "Samen spelen": the messages between the host and the players. Pure, no DOM.
//
// Star shape: every player only talks to the host.
//   player -> host: hello {v, playerId, name, room}, answer {round, answer}, withdraw {round},
//                   leave {}, pong {}
//   host -> player: welcome {v, playerId}, state {view}, error {code, message}, ping {}
// The host sends every player only that player's own view (viewFor). Before the reveal the
// view holds nothing about the running song: no id, no title, artist or year. Answers are
// judged on the host.
import { SQUARES } from '../bingo.js';
import {
  describeAnswer, scoreOf, FREE, gameCats, choosableSquares, undecided, stillChoosing, own, discoFun, discoOutcome, jokerSquares, discoSummary, isGift, lateOf, lateChoices, jokerOnly,
} from './game.js';
import { avatarOf, PASS_GIFT_EVERY } from './party.js';
import { PROMPTS } from './quiz.js';
import {
  goalCells, completeLines, reachedGoal, stampedCount, bestLineCount, squaresToGo, nextGoals, SPIN_MS, AUTO_REVEAL_MS, AUTO_NEXT_MS,
  categoryOf, pickLabel, pickTruth,
} from './disco.js';

/** Bump when old and new apps can not understand each other any more. */
export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_CHARS = 64 * 1024;
const CLIENT_TYPES = ['hello', 'answer', 'withdraw', 'leave', 'pong'];
const HOST_TYPES = ['welcome', 'state', 'error', 'ping'];

/** Parse an incoming message (string or object). Returns null when it is not a valid message. */
export function parseMessage(raw, { from = 'player' } = {}) {
  let m = raw;
  if (typeof raw === 'string') {
    if (raw.length > MAX_MESSAGE_CHARS) return null;
    try { m = JSON.parse(raw); } catch { return null; }
  }
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return null;
  const types = from === 'player' ? CLIENT_TYPES : HOST_TYPES;
  return types.includes(m.t) ? m : null;
}

export const encode = (msg) => JSON.stringify(msg);

export function helloMessage({ playerId, name, room }) {
  return { t: 'hello', v: PROTOCOL_VERSION, playerId, name, room };
}

/** What the host answers to a hello from another protocol version. */
export function versionError(theirs) {
  const older = Number(theirs) < PROTOCOL_VERSION;
  return {
    t: 'error',
    code: 'version',
    v: PROTOCOL_VERSION,
    message: older
      ? 'Jouw app is ouder dan die van de spelleider. Ververs de pagina (of sluit de app en open hem opnieuw) en doe dan weer mee.'
      : 'De spelleider heeft een oudere versie van de app. Vraag de spelleider de pagina te verversen.',
  };
}

const songInfo = (s) => ({ year: s.year, artist: s.artist, title: s.title });

/**
 * The state one player gets to see. `presence`: {playerId: true|false} (online or not).
 * Nothing about the running song is in here until the host has revealed it.
 */
export function viewFor(room, pid, presence = {}) {
  const g = room.game;
  const me = room.players.find((p) => p.id === pid) || null;
  const revealed = room.phase === 'revealed' || (room.phase === 'won' && g?.results);
  const view = {
    v: PROTOCOL_VERSION,
    code: room.code,
    phase: room.phase,
    settings: { ...room.settings },
    you: me ? { id: me.id, name: me.name, host: !!me.host, avatar: avatarOf(me) } : null,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      avatar: avatarOf(p),
      host: !!p.host,
      online: p.id === pid ? true : !!presence[p.id],
      answered: room.phase === 'answering' && !!g?.answers[p.id],
      playing: !!g?.per[p.id],
      score: g ? scoreOf(g, p.id) : 0,
    })),
    game: null,
  };
  if (!g) return view;
  const mineState = own(g.per, pid);
  const game = {
    kind: g.kind,
    round: g.round,
    size: g.size,
    goal: g.goal,
    left: g.pile.length,
    mine: null,
    answer: null,
    reveal: null,
    winners: room.phase === 'won' ? g.winners.map((id) => nameOf(room, id)) : [],
    winnerIds: room.phase === 'won' ? g.winners.slice() : [],
    endedBy: room.phase === 'won' ? g.endedBy : null,
  };
  if (g.kind === 'quiz') {
    game.quiz = quizView(room, pid, revealed, presence);
    if (mineState) game.mine = { score: mineState.score, streak: mineState.streak, right: mineState.right, rank: game.quiz.rankOf };
    delete game.quiz.rankOf;
  }
  if (g.kind === 'disco') game.disco = discoView(room, pid, revealed, presence);
  if (mineState && g.kind !== 'quiz') {
    if (g.kind === 'disco') {
      const fun = discoFun(mineState);
      const outcome = revealed && room.phase === 'revealed' && own(g.prev, pid) ? discoOutcome(g, pid) : null;
      game.mine = {
        // the streak and jokers as they stand now (during a question: up to the last round)
        streak: fun.streak,
        jokers: fun.jokers,
        // "Weet ik niet" so far in this game and how many more until the next "troostvakje"
        passes: { count: fun.passes, every: PASS_GIFT_EVERY, left: PASS_GIFT_EVERY - (fun.passes % PASS_GIFT_EVERY) },
        // after the reveal: a joker earned / spent in this round
        jokerEarned: !!outcome?.earned,
        jokerSpent: !!outcome?.spent,
        card: mineState.card.slice(),
        // stamped squares show the year of the song that stamped them; '*' = free (centre, late start)
        marks: mineState.marks.map((m) => (m == null ? null : m === FREE ? FREE : g.songs[m]?.year ?? FREE)),
        goalCells: goalCells(mineState.marks, g.disco.win),
        lines: completeLines(mineState.marks).length,
        stamped: stampedCount(mineState.marks),
        bingo: reachedGoal(mineState.marks, g.disco.win),
        winLine: g.winLines?.[pid] || null,
      };
    } else if (g.kind === 'bingo') {
      game.mine = {
        card: mineState.card.slice(),
        // stamped squares show the year of the song that stamped them (never the running song before the reveal)
        marks: mineState.marks.map((m) => (m == null ? null : m === FREE ? FREE : g.songs[m]?.year ?? FREE)),
        winLine: g.winLines?.[pid] || null,
      };
    } else {
      game.mine = { timeline: mineState.timeline.map((id) => songInfo(g.songs[id])) };
    }
    if (room.phase === 'answering' && own(g.answers, pid)) game.answer = { ...g.answers[pid] };
  }
  if (revealed && g.current && g.results) {
    const r = own(g.results, pid) || null;
    const cur = g.songs[g.current];
    game.reveal = {
      // a song from the "Mix van de groep" says whose favourite it was (names only, after the reveal)
      song: Array.isArray(cur.by) && cur.by.length ? { ...songInfo(cur), by: cur.by.map(String).slice(0, 13) } : songInfo(cur),
      mine: r ? { ...r, label: describeAnswer(g, pid, answerFromResult(r)), ...(g.kind === 'disco' && r.pick != null ? { pickText: pickLabel(r.cat ?? g.disco.cat, r.pick, g.disco) || null } : {}) } : null,
      // before the reveal: what the timeline / card looked like when you answered
      before: g.kind === 'timeline' && g.prev?.[pid] ? g.prev[pid].timeline.map((id) => songInfo(g.songs[id])) : null,
      results: room.players.filter((p) => g.results[p.id]).map((p) => ({
        id: p.id,
        name: p.name,
        correct: !!g.results[p.id].correct,
        none: !!g.results[p.id].none,
        pass: !!g.results[p.id].pass,
        avatar: avatarOf(p),
        label: describeAnswer(g, p.id, answerFromResult(g.results[p.id]), { forOwner: true }),
        ...(g.kind === 'disco' ? discoResult(g, p.id) : {}),
      })),
      roundWinners: g.roundWinners.map((id) => nameOf(room, id)),
    };
  }
  view.game = game;
  return view;
}

/**
 * The quiz part of a view: the question and its four answers (everybody may see those),
 * the clock (server time), how many answered; which answer is right only after the reveal.
 */
function quizView(room, pid, revealed, presence = {}) {
  const g = room.game;
  const Q = g.quiz;
  const q = Q.q;
  const ids = room.players.map((p) => p.id).filter((id) => g.per[id]);
  // "x van y hebben geantwoord" counts who is there: an away player's seat is never waited for
  const here = ids.filter((id) => id === pid || !!presence[id]);
  const scores = Object.fromEntries(ids.map((id) => [id, g.per[id].score]));
  const rankNow = Object.fromEntries(ids.map((id) => [id, 1 + ids.filter((o) => scores[o] > scores[id]).length]));
  const out = {
    round: g.round,
    total: Q.total,
    think: Q.think,
    qtype: Q.qtype,
    onlyYears: !Q.available?.artist && !Q.available?.title,
    type: q?.type || null,
    prompt: q ? PROMPTS[q.type] : '',
    options: q && room.phase !== 'won' ? q.options.slice() : [],
    startedAt: room.phase === 'answering' ? Q.startedAt : null,
    deadline: room.phase === 'answering' ? Q.deadline : null,
    answered: room.phase === 'answering' ? here.filter((id) => g.answers[id]).length : 0,
    playing: here.length, // taking part and online
    choice: room.phase === 'answering' && g.answers[pid] ? g.answers[pid].choice : null,
    reveal: null,
    ranking: null,
    rankOf: rankNow[pid] || null,
  };
  if (revealed || room.phase === 'won') {
    out.ranking = room.players.filter((p) => g.per[p.id]).map((p) => ({
      id: p.id,
      name: p.name,
      avatar: avatarOf(p),
      score: scores[p.id],
      rank: rankNow[p.id],
      prevRank: Q.prevRanks?.[p.id] ?? null,
      points: room.phase === 'revealed' ? g.results?.[p.id]?.points || 0 : 0,
      right: g.per[p.id].right || 0,
    })).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  }
  if (revealed && room.phase === 'revealed' && q) {
    const r = g.results?.[pid];
    out.reveal = {
      answer: q.answer,
      counts: (Q.counts || q.options.map(() => 0)).slice(),
      mine: r ? { choice: r.choice ?? null, correct: !!r.correct, none: !!r.none, points: r.points || 0, rank: rankNow[pid], prevRank: Q.prevRanks?.[pid] ?? null } : null,
      last: g.round >= Q.total || !g.pile.length,
    };
  }
  return out;
}

/**
 * The Discobingo part of a view. The category is public from the start of the round; the
 * literal answers of others only come with the reveal (in reveal.results).
 */
function discoView(room, pid, revealed, presence = {}) {
  const g = room.game;
  const D = g.disco;
  const live = room.phase === 'answering' || room.phase === 'revealed';
  const shown = revealed && room.phase === 'revealed';
  const r = own(g.results, pid);
  const pending = shown ? stillChoosing(g) : [];
  const doubts = shown ? undecided(g) : [];
  const stop = shown && (g.roundWinners || []).length > 0;
  // a card without marks (a broken state) is left out rather than breaking every view
  const ids = room.players.map((p) => p.id).filter((id) => Array.isArray(own(g.per, id)?.marks));
  const fastest = shown || (room.phase === 'won' && g.current && g.results) ? own(g.disco, 'fastest') ?? null : null;
  const fastPlayer = fastest ? room.players.find((p) => p.id === fastest) : null;
  const summary = room.phase === 'won' ? discoSummary(room) : null;
  // the round's question may carry a year: Vóór of na its pivot (public: it is the question),
  // Ouder of nieuwer the previous song's year (revealed a round ago). Nothing of the running song.
  const cur = live && g.current ? g.songs[g.current] : null;
  const late = live ? lateOf(g, pid) : null;
  return {
    cat: live ? D.cat : null,
    cats: gameCats(g).slice(), // the categories of this game (the ball's colours, the legend)
    pivot: live && D.cat === 'pivot' && Number.isInteger(D.pivot) ? D.pivot : null,
    prevYear: live && D.cat === 'order' && Number.isInteger(D.prevYear) ? D.prevYear : null,
    // after the reveal, for a button category: the right answer in words ("Jaren 80")
    truth: shown && cur && categoryOf(D.cat)?.kind === 'pick' ? pickTruth(D.cat, cur, D) : null,
    spin: g.round, // a new value = a new spin of the ball
    spunAt: live ? D.spunAt : null, // server time (compare with meta.now): an old spin is not animated again
    spinMs: SPIN_MS,
    win: D.win, // the goal that counts now ("Eerste bingo bij" is settings.win)
    // the goals won so far, in order: [{ win, ids, names, round }] ("1 lijn: Anouk")
    stages: (Array.isArray(D.stages) ? D.stages : []).map((s) => ({ win: s.win, ids: s.winners.slice(), names: s.winners.map((id) => nameOf(room, id)), round: s.round })),
    // Bingo stop (revealed only): who made it (first one first), their winning cells and card, and
    // the goals the leader may go on with. No song data: the round is revealed already.
    bingo: stop ? {
      win: D.win,
      next: nextGoals(D.win),
      winners: g.roundWinners.filter((id) => own(g.per, id)).map((id) => {
        const p = room.players.find((x) => x.id === id);
        const s = g.per[id];
        return {
          id, name: nameOf(room, id), avatar: avatarOf(p),
          card: s.card.slice(),
          marks: s.marks.map((m) => (m == null ? null : m === FREE ? FREE : g.songs[m]?.year ?? FREE)),
          cells: (own(g.winLines, id) || []).slice(),
        };
      }),
    } : null,
    // the automatic reveal while answering: the server time it happens (null = no countdown),
    // its length, and whether the leader tapped "Wacht nog" this round. Says only that
    // everybody answered (which "x van y" already shows), nothing about any answer.
    autoAt: room.phase === 'answering' && Number.isFinite(D.autoAt) ? D.autoAt : null,
    autoMs: AUTO_REVEAL_MS,
    autoHeld: room.phase === 'answering' && !!D.hold,
    // Automodus after the reveal: the server time the next song starts by itself (null = none now)
    nextAt: room.phase === 'revealed' && Number.isFinite(D.nextAt) ? D.nextAt : null,
    nextMs: AUTO_NEXT_MS,
    // Automodus waits for the leader in this round ("Wacht", or after going back a step)
    nextHeld: room.phase === 'revealed' && !!room.settings.autoPlay && !!D.stay,
    // my own square of an earlier round, still to be chosen (null = none)
    late: late ? { round: late.round, spunAt: late.spunAt, cat: late.cat, gift: late.gift, ...(late.jokerOnly ? { jokerOnly: true } : {}), ...lateChoices(g, pid) } : null,
    lateIds: live ? ids.filter((id) => lateOf(g, id)) : [],
    // after the reveal: no square of the colour, but a joker to use or keep
    canKeep: shown && jokerOnly(g, pid),
    // after the reveal: my stamp choice and where I may put it
    choice: shown && Number.isInteger(own(D.choices, pid)) ? D.choices[pid] : null,
    choosable: shown ? choosableSquares(g, pid) : [],
    mustChoose: shown ? stillChoosing(g).includes(pid) : false,
    waitingForHost: shown && r?.verdict === 'doubt',
    noSquare: shown && !!r?.correct && !choosableSquares(g, pid).length,
    // this round is my "troostvakje": I may put the chip on any open square (`choosable`)
    gift: shown && isGift(g, pid),
    // with a joker: the open squares of another colour I may put the chip on (empty without one)
    jokerSquares: shown ? jokerSquares(g, pid) : [],
    // "⚡ Snelste" of this round, after the reveal only (never an answer time itself)
    fastest: fastPlayer ? { id: fastPlayer.id, name: fastPlayer.name, avatar: avatarOf(fastPlayer) } : null,
    // the winner screen: everybody's statistics and the awards ("Prijsuitreiking")
    stats: summary ? summary.stats : null,
    awards: summary ? summary.awards : null,
    pending,
    doubts,
    // after the reveal, for the leader and the tv: everybody who may lay a chip this round and how
    // far they are: 'placed' | 'choosing' | 'away' (offline: placed automatically) | 'doubt';
    // `late`: still choosing for an earlier round; `joker`: only a joker to use or keep
    chips: shown ? chipStates(room, pending, doubts, presence) : [],
    // everybody's progress (no song data in it)
    progress: ids.map((id) => {
      const m = g.per[id].marks;
      const fun = discoFun(g.per[id]);
      // toGo: squares still to stamp for the goal (0 = reached; 1 = "spannend"); streak and
      // jokers as they stand (during a question: up to the last round, nothing of this one)
      return {
        id, name: nameOf(room, id), avatar: avatarOf(room.players.find((p) => p.id === id)), stamped: stampedCount(m), lines: completeLines(m).length,
        best: bestLineCount(m), bingo: reachedGoal(m, D.win), toGo: squaresToGo(m, D.win), streak: fun.streak, jokers: fun.jokers,
      };
    }),
  };
}

/** After the reveal: one entry per player who lays (or may lay) a chip this round, in room order. */
function chipStates(room, pending, doubts, presence) {
  const g = room.game;
  const out = [];
  for (const p of room.players) {
    const r = own(g.results, p.id);
    if (!r || !own(g.prev, p.id)) continue;
    const late = lateOf(g, p.id);
    const joker = late ? !!late.jokerOnly : jokerOnly(g, p.id);
    if (joker && !presence[p.id]) continue; // only a joker left and away: nothing happens
    let state = null;
    if (late || joker) state = presence[p.id] ? 'choosing' : 'away';
    else if (doubts.includes(p.id)) state = 'doubt';
    else if (pending.includes(p.id)) state = presence[p.id] ? 'choosing' : 'away';
    else if (Number.isInteger(own(g.disco.choices, p.id)) && own(g.per, p.id)?.marks?.[g.disco.choices[p.id]] === g.current) state = 'placed';
    if (state) out.push({ id: p.id, name: p.name, avatar: avatarOf(p), state, online: !!presence[p.id], ...(late ? { late: true } : {}), ...(joker ? { joker: true } : {}) });
  }
  return out;
}

/** Discobingo fields of one entry in reveal.results: the literal answer, the verdicts and the stamp. */
function discoResult(g, id) {
  const r = g.results[id];
  const at = own(g.disco.choices, id);
  const o = own(g.prev, id) ? discoOutcome(g, id) : null;
  const stamped = (r.correct || o?.gift) && Number.isInteger(at) && own(g.per, id)?.marks?.[at] === g.current ? at : null;
  return {
    streak: discoFun(own(g.per, id)).streak, // after this round (an undecided doubt: as it was)
    fastest: own(g.disco, 'fastest') === id,
    busy: !!r.busy, // was still choosing an earlier square at the reveal
    jokerEarned: !!o?.earned,
    jokerSpent: !!o?.spent, // the chip lies on another colour
    cat: r.cat ?? g.disco.cat,
    verdict: r.verdict ?? null, // 'right' | 'wrong' | 'doubt' | null (no answer / pass)
    auto: r.auto ?? null,
    decided: !!r.decided,
    overridden: !!r.overridden,
    doubt: r.verdict === 'doubt',
    text: r.text ?? null,
    guess: r.guess ?? null,
    pick: r.pick ?? null, // a tapped answer and its label ("Jaren 90")
    pickText: r.pick != null ? pickLabel(r.cat ?? g.disco.cat, r.pick, g.disco) || null : null,
    stamped,
    noSquare: !!r.correct && !choosableSquares(g, id).length,
    gift: !!o?.gift, // a "troostvakje" for this "weet ik niet"
  };
}

const nameOf = (room, id) => room.players.find((p) => p.id === id)?.name || '?';

/** Reconstruct the given answer from a judged result (for describeAnswer). */
export function answerFromResult(r) {
  if (!r || r.none) return null;
  if (r.pass) return { pass: true };
  if (r.slot != null) return { slot: r.slot };
  if (r.choice != null) return { choice: r.choice };
  if (r.cat) return { guess: r.guess, text: r.text, pick: r.pick };
  return { index: r.index, guess: r.guess, text: r.text };
}

/** Label of a bingo square for the UI. */
export const squareLabel = (key) => SQUARES[key]?.label || '?';
