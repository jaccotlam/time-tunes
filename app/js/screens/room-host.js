// "Samen spelen", host side (#/spelleider): make a room, show the code + QR, play the
// hidden song on this device (on a speaker), reveal, judge, next song. The host may play
// along on the same device; that panel is built from the same player view as a phone.
import * as player from '../player.js';
import { playableCards, PREFERRED_GAME } from '../multi/game.js';
import { playable, playlistDeck } from '../playlist-logic.js';
import { musicSource } from '../deck.js';
import { DISCO_MIN_SONGS, MIN_CATS, normalizeCats } from '../multi/disco.js';

/** How long a tick of a Discobingo category waits for the server's confirmation before the screen shows the server's list. */
const CATS_PENDING_MS = 4000;
import { createHostSession, storedRoom } from '../multi/host-session.js';
import { usesServer, createServerHostSession, storedServerHost, copyText } from '../multi/server-session.js';
import { DEFAULT_GOAL } from '../logic.js';
import { QUIZ_COUNTS, QUIZ_TIMES, QUIZ_MIN_SONGS, quizTypesFor } from '../multi/quiz.js';
import * as spotify from '../spotify.js';
import { createMixShare, forgetMixShare } from '../multi/mix-share.js';
import { spotifyListProvider } from '../multi/mix-spotify.js';
import {
  mixBlockHtml, mixServerOnlyHtml, mixKey, onMixChange, mixShortage, bindMixPanel,
} from './room-mix.js';
import { lobbyBodyHtml, dotHtml, inviteHtml, chipsHtml, rowsHtml, createLobbyPanels } from './host-lobby.js';
import { icons, esc, toast, vibrate, store } from '../ui.js';
import { playerViewHtml, mountPlayerView } from './playerview.js';
import {
  patch, connBadge, playersHtml, standingsHtml, answerPanelHtml, answerController, myResultHtml, songHtml,
  roundResultsHtml, winnerHtml, confettiHtml, viewBingoCard, viewTimeline, gameName, qrSvg, roomLink, appBase,
  keepAwake, diagHtml, diagKey, diagVisible,
  quizQuestionHtml, quizRevealHtml, quizPodiumHtml, quizLeft, tickQuizClocks,
} from './room-ui.js';
import {
  catsOf,
  createDiscoStage, discoLandedAt, discoController, discoAnswerHtml, discoCardHtml, cardStatsHtml, spinWaitHtml,
  discoMyResultHtml, regieHtml, discoProgressHtml, nextButtonHtml, discoLobbyHtml,
  bingoStopHtml, chipSummary, confirmGoOn, autoTimerHtml, tickAutoTimers, stagesHtml, withLate, lateText, namesText,
} from './room-disco.js';
import { createSwipeSpin } from './swipe-spin.js';
import { createHostAlerts } from './host-alerts.js';
import { createPlayScreen } from './host-play-screen.js';
import { stripHtml, everyoneReady } from './host-play.js';
import {
  createTapGuard, bindHold, undoTexts, undoBarHtml, tickUndoBar, menuHtml, menuIcon, lockHtml,
} from './host-dock.js';
import { createRoundMusic, FADE_OUT_MS } from '../fade.js';
import { avatarOf } from '../multi/party.js';
import { createFloatLayer, awardsListHtml, avatarSheetHtml, avatarHtml } from './party-ui.js';
import { hostLobbyAccountHtml, hostSetupAccountHtml, accountName } from './account-bits.js';
import { setPick, clearPick, takePicked } from './music-bits.js';
import { heldNoteHtml } from './deckline.js';
import * as playlists from '../playlists.js';
import * as enrich from '../enrich.js';

export const name = 'room-host';

/*
 * "Andere muziek kiezen" (lobby, via the room server): the hub (#/playlists) opens in pick mode
 * while this phone stays IN the room. The live session is parked here instead of destroyed, so
 * the connection, the code, the players and the lead stay exactly as they are (nobody sees the
 * spelleider as away); coming back to #/spelleider picks the same session up again. A parked
 * session that is not picked up (another screen, or after PARK_MS) is closed the normal way
 * (as when the screen is left: the server then counts the spelleider as away).
 */
const PARK_MS = 20 * 60 * 1000;
let parked = null; // { session, timer, onHash }
function parkSession(s) {
  dropParked();
  const onHash = () => {
    const h = location.hash || '#/';
    if (!/^#\/playlists(?:\/[A-Za-z0-9_-]+)?\/?$/.test(h) && !/^#\/spelleider\/?$/.test(h)) dropParked();
  };
  parked = { session: s, timer: setTimeout(dropParked, PARK_MS), onHash };
  window.addEventListener('hashchange', onHash);
}
function takeParked() {
  if (!parked) return null;
  const { session: s, timer, onHash } = parked;
  clearTimeout(timer);
  window.removeEventListener('hashchange', onHash);
  parked = null;
  return s;
}
function dropParked() {
  const s = takeParked();
  if (s) { try { s.destroy(); } catch (e) { console.error(e); } }
}
/** Tests / diagnostics: is a room session parked while the hub chooses music? */
export const parkedCode = () => parked?.session?.code || null;
const HOST_NAME_KEY = 'timetunesr.multiName.v1';
/** "Ik speel mee": the last choice (on for somebody who never chose). */
const HOST_PLAYS_KEY = 'timetunesr.multiHostPlays.v1';
const SETTINGS_KEY = 'timetunesr.multiSettings.v1';
/** Set once the lobby has switched to Discobingo for this phone (version 2 default, one time). */
const DISCO_DEFAULT_KEY = 'timetunesr.multiDiscoDefault.v1';
/** A laptop or tv: the big ball keeps turning while the song plays. */
const wide = () => typeof matchMedia === 'function' && matchMedia('(min-width: 900px)').matches;
/** The big screen of a room (tv / laptop): no query string, so a Spotify return (?code=) never travels along. */
const screenLink = (code) => `${appBase()}#/scherm/${code}`;
const tvIcon = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="2.5" y="4.5" width="19" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 20.5h8M12 17v3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

// how long the tap guard keeps the buttons off (ms), see dockKey()
const SETTLE_MS = 700;
const SETTLE_BINGO_MS = 1200;
const SETTLE_ROWS_MS = 450;
const SETTLE_VISIBLE_MS = 500;
/** "Cas is nog bezig: tik nog eens": how long the second tap on Onthul counts. */
const ARM_MS = 4000;
const ARM_SETTLE_MS = 450;
/** A removed player: the time for "Toch niet" before the server hears it. */
const REMOVE_MS = 5000;
/** The "Terug" of an undo that got no answer comes back after this. */
const UNDO_RETRY_MS = 4000;

/** A round of a game is in progress: the background year check (enrich.js) waits meanwhile. */
const ROUND_PHASES = new Set(['answering', 'revealed']);

export function render(root, { deck: firstDeck, navigate }) {
  // The deck of an own playlist is LIVE here: the year check goes on in the lobby (and on the
  // winner screen), and every song it checks joins the deck the next game starts with.
  let deck = firstDeck;
  const cardsOf = (d) => playableCards(d.cards.filter((c) => playable(c, musicSource())));
  let cards = cardsOf(deck);
  /** Rebuild the deck of the own playlist from the store (the same rule as loadDeck()). */
  function refreshDeck() {
    if (deck?.kind !== 'playlist') return;
    const p = playlists.get(deck.id);
    if (!p) return;
    deck = playlistDeck(p, musicSource());
    cards = cardsOf(deck);
    quizTypes = quizTypesFor(cards);
  }
  /** What the lobby shows of the deck (count, held back): a change redraws it. */
  const deckKey = () => {
    const p = deck?.kind === 'playlist' ? playlists.get(deck.id) : null;
    return `${cards.length}|${p ? JSON.stringify(playlists.deckCounts(p, musicSource())) : ''}`;
  };
  // with a room server the server holds the room; without one this phone does (PeerJS)
  const viaServer = usesServer();
  // back from "Andere muziek kiezen": the same, still connected session
  const resumed = viaServer ? takeParked() : null;
  let session = resumed || (viaServer ? createServerHostSession() : createHostSession());
  let parking = false; // leaving for the music hub: keep the session alive (see parkSession)
  let picked = takePicked(); // the hub chose music for this room: say so once in the lobby
  clearPick();
  let unsub = session.subscribe(() => {
    const n = session.takeNotice?.();
    if (n) toast(n.message, { kind: 'warn' });
    if (session.lostLead) { handBack(); return; }
    ms?.sync(session.meta);
    draw();
  });
  /** Music source of this phone: whole songs via Spotify, or the 30-second fragments. */
  const playSource = () => (spotify.getSettings().source === 'spotify' && spotify.isConnected() ? 'spotify' : 'preview');

  /** The own mix panel belongs to this room and this phone's place in it. */
  function ensureMix() {
    if (!viaServer || !session) return;
    const code = session.code;
    const id = session.memberId;
    const key = code && id ? `${code}|${id}` : '';
    if (key === msFor) return;
    ms?.destroy();
    ms = null;
    msFor = key;
    if (!key) return;
    const s = session;
    ms = createMixShare({ code, memberId: () => s.memberId, session: s, returnHash: '#/spelleider', onChange: () => draw(), inLobby: () => s.room?.phase === 'lobby', listProvider: spotifyListProvider(), leader: true });
  }
  let viewName = null;
  let drawnKind = '';
  let unmountPv = null;
  let loadedFor = null; // "round:cardId" loaded in the hidden player
  let startedHere = false; // a round started by a tap on this page may autoplay
  let sheetOpen = false;
  const lobby = createLobbyPanels(root); // the lobby's panels (host-lobby.js)
  let ms = null; // this phone's own "Doe mijn favorieten erbij" (room server only)
  let msFor = '';
  let avatarOpen = false; // the spelleider who plays along picks an avatar (lobby)
  let ownJoker = null; // round in which the spelleider (playing along) switched the joker on
  // "Wacht tot iedereen klaar is": go on by itself once every online player has chosen
  let waiting = null; // { go, kind: 'next' | 'continue' | 'finish', round, until: end of the countdown, timer }
  // the players' reactions, small and short in a corner of this tab
  const hostFloats = createFloatLayer(document.body, { small: true, max: 5, testid: 'host-reaction' });
  const offReact = session.onReaction?.((r) => hostFloats.push(r));
  const regions = {};
  const keys = {};
  // the tap guards: the dock (its button changes what it does) and the judging rows (they move)
  const dockGuard = createTapGuard(() => draw());
  const rowsGuard = createTapGuard(() => draw());
  let rowsRound = null;
  let armed = null; // { round, until, timer }: Onthul asks for a second tap
  let removal = null; // { id, name, until, timer }: a player on the way out ("Toch niet")
  let undoSent = null; // { id, timer }: "Terug" tapped, the answer on its way
  let undoTimer = 0;
  let wantUndone = null; // { phase, round, until }: the music of the restored round plays again
  let menuOpen = false;
  let locked = false; // the screen lock (not kept over a reload)
  let neededFor = ''; // what the locked screen last buzzed for

  const ctl = answerController({
    getView: () => session.hostView(),
    send: (ans) => {
      try { session.answer(ans); vibrate(20); } catch (e) { toast(e.message, { kind: 'warn' }); }
    },
    refresh: () => draw(),
  });
  // Discobingo: the spelleider's own answer form (playing along), the disco ball, the delayed music start
  const dctl = discoController({
    getView: () => session.hostView(),
    send: (ans) => {
      try { session.answer(ans); vibrate(20); } catch (e) { toast(e.message, { kind: 'warn' }); }
    },
    refresh: () => draw(),
  });
  let stage = null;
  let discoPlayFor = null; // "round:songId" that starts playing once the ball has landed (a round this page did not start)
  // Discobingo's music: fade-in during the spin, fade-out at the end, the user's Spotify volume always restored
  let music = null;
  const roundMusic = () => (music ??= createRoundMusic({ player, spotifyApi: { info: spotify.volumeInfo, setVolume: spotify.setVolume, pause: () => spotify.pause() } }));
  let switching = false; // the previous round's song is fading out before the next one loads
  let stopFadedFor = null; // the round whose music faded out for the bingo stop
  let confirming = false; // the "nog niet iedereen heeft een fiche gelegd" dialog is open
  /** Discobingo is running (not the lobby). */
  const inDisco = () => session?.room?.game?.kind === 'disco' && session.room.phase !== 'lobby';

  const spectator = () => session.spectatorView();
  /** A quiz is running (not the lobby). */
  const inQuiz = () => session?.room?.game?.kind === 'quiz' && session.room.phase !== 'lobby';
  const serverNow = () => (session?.serverNow ? session.serverNow() : Date.now());
  let quizTypes = quizTypesFor(cards);
  let reportedFor = { key: '', at: 0 }; // when this phone last told the server that the music plays
  let quizSending = null; // round of an own quiz answer on its way
  /** Via the server: may this phone run the room (reveal, next ...)? */
  const leads = () => !viaServer || !!session.meta?.leader;
  // Discobingo "Automodus": the server knows it (an older one would refuse the setting mid-game)
  const canAutoPlay = () => viaServer && !!session?.supports?.('autoplay');
  const autoPlaying = () => canAutoPlay() && session.room?.settings?.autoPlay === true && leads();

  function currentView() {
    const r = session.room;
    if (!r && viaServer && session.connecting) return 'connecting';
    return r ? r.phase : 'setup';
  }

  /** A player who took the lead and lost it again goes back to the player screen. */
  function handBack() {
    const code = session.code;
    session.forget?.();
    navigate(code ? `#/kamer/${code}` : '#/kamer');
  }

  // ---------- playing along: a player's screen with the spelleider's strip ----------
  const playScreen = createPlayScreen({
    root,
    getSession: () => session,
    redraw: () => { if (session) draw(); },
    onLand: () => { if (session) draw(); },
    flick: (round) => swipe.takeSpin(round),
    mixHtml: () => (ms ? mixBlockHtml(ms, session.meta, { inGame: true, music: session.room.settings.music, leader: true, gameLabel: gameName(session.room.settings.game) }) : null),
    guard: (fn) => guard(fn),
    lockTap: (t) => dockGuard.lock(t),
    ctl,
    sending: () => quizSending != null,
    big: wide(),
  });
  /** A round on the phone that leads, with an own card (or an own part in the quiz). */
  const playsAlong = (vn) => ROUND_PHASES.has(vn) && leads() && !!session.hostView()?.game?.mine;
  /** The own quiz answer has arrived (or its question is over). */
  function syncQuizSending(hv) {
    if (quizSending != null && (hv?.game?.quiz?.choice != null || hv?.game?.round !== quizSending)) quizSending = null;
  }

  function drawPlay(vn) {
    const r = session.room;
    const kind = r.game.kind;
    const m = session.meta;
    ctl.sync();
    syncQuizSending(session.hostView());
    const banner = `${playScreen.draw()}${serverStatusHtml()}`;
    region('status', banner, () => banner);
    syncAudio();
    if (kind === 'quiz') reportPlaying();
    region('sheet', JSON.stringify([sheetOpen, r.code, m?.screens || 0]), () => (sheetOpen ? sheetHtml(r.code) : ''));
    ensureMix();
    // Bingo and Tijdlijn: the verdicts that may be turned, for the strip and the regie
    const sv = vn === 'revealed' && (kind === 'bingo' || kind === 'timeline') ? hostResults(spectator()) : spectator();
    const step = playScreen.step(!!waiting);
    // the main button: locked for a moment whenever it starts to do something else
    const disco = sv.game.disco || {};
    dockGuard.update(`${step}|${r.game.round}|${disco.bingo?.win || ''}`, step === 'bingo' ? SETTLE_BINGO_MS : SETTLE_MS);
    const online = sv.players.filter((p) => p.playing && p.online);
    const secondTap = armed && !everyoneReady(sv) ? armedText(online) : '';
    const drain = armed ? `<span class="room-reveal-drain" aria-hidden="true"><i style="animation-duration:${ARM_MS}ms;animation-delay:${armed.until - ARM_MS - Date.now()}ms"></i></span>` : '';
    const ctx = () => ({
      hv: session.hostView(), sv, armed: secondTap, drain, waiting: waitingHtml(online, disco.lateIds), waitHtml: step === 'wait' ? waitCta(sv) : '',
      left: left(r.game), settings: r.settings, now: serverNow(), autoPlay: canAutoPlay(), canHold: canUndo(),
      nextHtml: step === 'next' && kind !== 'disco' ? nextCta() : '',
    });
    dock([step, sv.players, sv.game.disco, sv.game.reveal?.results, sv.game.roundWinners, sv.game.quiz?.reveal?.last, secondTap, left(r.game), r.settings.autoPlay, canAutoPlay(), canUndo(), waiting && [secondsLeft(), waiting.kind]], () => stripHtml(step, ctx()));
    regions.cta.dataset.step = step;
    playScreen.drawPanel(regions.panel, { sv, armed: secondTap, drain });
    // the buttons that judge (and what shifts under them) settle after a change
    if (vn === 'revealed') {
      rowsGuard.apply(regions.cta, '[data-action="disco-judge"]');
      rowsGuard.apply(regions.panel, '[data-action="disco-judge"], [data-action="override"]');
    }
    dockGuard.apply(regions.panel, '[data-action="reveal"]');
    drawOverlays(sv, vn);
  }

  // everybody's progress: folded away on a phone (the regie and the players go first)
  let progressOpen = null;
  const progressHtml = (sv) => `<details class="host-progress"${progressOpen ?? window.matchMedia('(min-width: 900px)').matches ? ' open' : ''}><summary class="room-h" data-action="progress-toggle">Voortgang</summary>${discoProgressHtml(sv)}</details>`;

  function skeleton(vn, along = false) {
    if (unmountPv) { unmountPv(); unmountPv = null; }
    stage?.destroy();
    stage = null;
    playScreen.unmount();
    for (const k of Object.keys(regions)) delete regions[k];
    document.body.classList.toggle('tt-host-play', along);
    if (along) {
      playScreen.mount(session.room.code, session.room.game.kind);
      document.body.classList.remove('tt-quiz', 'tt-disco', 'tt-host');
      for (const el of root.querySelectorAll('[data-region]')) { regions[el.dataset.region] = el; keys[el.dataset.region] = null; }
      return;
    }
    const r = session.room;
    const code = r?.code || session.code || '';
    // during a round the menu replaces the way home: a tap by accident must not stop the music
    const inRound = !!r && ROUND_PHASES.has(vn);
    const home = `<a class="icon-btn" href="#/" aria-label="Naar start" data-testid="back-home">${icons.home}</a>`;
    const qr = `<button class="icon-btn" type="button" data-action="share" aria-label="Laat iemand meedoen (QR-code)" data-testid="room-share">${icons.users}</button>`;
    const menu = r ? `<button class="icon-btn" type="button" data-action="menu" aria-label="Menu" aria-haspopup="dialog" data-testid="host-menu-btn">${menuIcon}</button>` : '<span class="topbar-spacer"></span>';
    let body = {
      setup: '<div data-region="main"></div>',
      connecting: '<div data-region="main"></div>',
      lobby: lobbyBodyHtml(),
      answering: `<div data-region="status"></div><div data-region="quiz"></div>
        <div class="place-player" data-region="pv">${playerViewHtml({ compact: true })}</div>
        <div data-region="players"></div><div data-region="own"></div><div data-region="mix"></div>`,
      revealed: `<div data-region="status"></div><div data-region="main"></div>
        <div class="place-player" data-region="pv">${playerViewHtml({ compact: true })}</div>
        <div data-region="own"></div><div data-region="players"></div><div data-region="mix"></div>`,
      won: '<div data-region="status"></div><div class="hp-end"><div data-region="main"></div><div data-region="players"></div><div data-region="mix"></div></div>',
    }[vn];
    const quiz = r?.game?.kind === 'quiz' && vn !== 'lobby';
    const disco = r?.game?.kind === 'disco' && vn !== 'lobby';
    // Discobingo: on a laptop / tv the ball (and the song after the reveal) on the left, the controls on the right
    const pv = `<div class="place-player" data-region="pv">${playerViewHtml({ compact: true })}</div>`;
    const discoBody = {
      answering: `<div data-region="status"></div>
        <div class="disco-host">
          <div class="disco-host-show"><div class="disco-stage-host" data-region="stage"></div><div data-region="song"></div><div data-region="progress"></div></div>
          <div class="disco-host-ctl">${pv}<div data-region="players"></div><div data-region="own"></div><div data-region="mix"></div></div>
        </div>`,
      revealed: `<div data-region="status"></div>
        <div class="disco-host">
          <div class="disco-host-show"><div class="disco-stage-host" data-region="stage"></div><div data-region="song"></div><div data-region="progress"></div></div>
          <div class="disco-host-ctl"><div data-region="main"></div>${pv}<div data-region="own"></div><div data-region="players"></div><div data-region="mix"></div></div>
        </div>`,
    }[vn];
    if (disco && discoBody) body = discoBody;
    document.body.classList.toggle('tt-quiz', quiz); // wide screens: the quiz big enough to read from the couch
    document.body.classList.toggle('tt-disco', disco);
    // the dock (the leader's button) is always the last thing, at the bottom of the screen
    const dockHtml = r && vn !== 'setup' && vn !== 'connecting' ? '<div data-region="cta"></div>' : '';
    document.body.classList.toggle('tt-host', !!dockHtml);
    root.innerHTML = `<section class="screen screen-room screen-room-host view-${vn}${quiz ? ' is-quiz' : ''}${disco ? ' is-disco' : ''}" data-testid="screen-room-host" data-view="${vn}" data-code="${esc(code)}">
      <header class="topbar">
        ${inRound ? qr : home}
        <h1 class="topbar-title">${r || vn === 'connecting' ? `Kamer <span class="room-code-inline" data-testid="room-code">${esc(code)}</span>` : 'Maak een kamer'}${vn === 'lobby' ? '<span class="hl-dot" data-region="dot"></span>' : ''}</h1>
        ${menu}
      </header>
      ${body}${dockHtml}
      <div data-region="sheet"></div>
      <div data-region="menu"></div>
      <div data-region="lock"></div>
    </section>`;
    for (const el of root.querySelectorAll('[data-region]')) { regions[el.dataset.region] = el; keys[el.dataset.region] = null; }
    if (regions.pv) unmountPv = mountPlayerView(regions.pv);
    const h = root.querySelector('h1');
    if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
  }

  function region(nm, key, build) {
    if (!regions[nm] || keys[nm] === key) return;
    keys[nm] = key;
    patch(regions[nm], build());
  }

  /** Discobingo: the ball spins once per round on this screen too. Returns: has it landed? */
  function syncStage(vn) {
    const sv = spectator();
    if (!regions.stage || !inDisco() || !sv?.game?.disco || (vn !== 'answering' && vn !== 'revealed')) return true;
    if (!stage) stage = createDiscoStage(regions.stage, { big: wide(), onLand: () => draw() });
    stage.sync(sv.game.disco, { now: serverNow(), phase: session.room.phase, round: sv.game.round, flick: swipe.takeSpin(sv.game.round) });
    return stage.landed;
  }
  const discoLanded = () => (playScreen.on ? playScreen.landed : stage ? stage.landed : serverNow() >= discoLandedAt(spectator()?.game?.disco));

  /** Keep the hidden player on the running song. */
  function syncAudio() {
    const r = session.room;
    const g = r?.game;
    const song = g && r.phase !== 'won' && r.phase !== 'lobby' ? session.currentSong() : null;
    if (switching) return; // the old song is still fading out: the next one follows by itself
    if (!song) {
      if (loadedFor) {
        // Discobingo (the winner screen, back to the lobby): a short fade instead of a cut
        if (g?.kind === 'disco' && music) { switching = true; loadedFor = null; music.fadeOutThen(() => { player.stop(); }).finally(() => { switching = false; draw(); }); return; }
        player.stop(); loadedFor = null;
      }
      discoPlayFor = null;
      return;
    }
    const k = `${g.round}:${song.id}`;
    // "Terug": the restored round plays, as if the tap had started it
    let undone = false;
    if (wantUndone && Date.now() > wantUndone.until) wantUndone = null;
    if (wantUndone && wantUndone.phase === r.phase && wantUndone.round === g.round) {
      undone = true;
      wantUndone = null;
      startedHere = true;
      if (g.kind === 'disco' && spectator()?.game?.disco?.bingo) stopFadedFor = g.round; // a bingo stop was quiet
      else if (k === loadedFor) { player.play(); startedHere = false; }
    }
    // Discobingo, a bingo stop: the music fades out (once) while everybody looks at the bingo
    const stopNow = g.kind === 'disco' && !!spectator()?.game?.disco?.bingo;
    if (stopNow && k === loadedFor && stopFadedFor !== g.round) {
      stopFadedFor = g.round;
      discoPlayFor = null;
      // fade out what plays; a song still loading does not start any more
      if (player.state.status === 'playing') roundMusic().fadeOutThen(() => player.pause());
      else player.pause();
      return;
    }
    // Discobingo, the next round while the last song still plays: fade it out first
    if (g.kind === 'disco' && k !== loadedFor && loadedFor && player.state.status === 'playing') {
      switching = true;
      roundMusic().fadeOutThen(() => { player.stop(); loadedFor = null; }, FADE_OUT_MS).finally(() => { switching = false; draw(); });
      return;
    }
    if (k === loadedFor) {
      // Discobingo: the music starts when the ball has landed (the round was started by a tap here)
      // (only while answering: after an early Onthul the music is not started any more)
      if (discoPlayFor === k && r.phase !== 'answering') discoPlayFor = null;
      if (discoPlayFor === k && discoLanded()) { discoPlayFor = null; player.play(); }
      return;
    }
    loadedFor = k;
    if (g.kind === 'disco') {
      // the round was started by a tap here (that tap unlocked the audio): the song starts at
      // once, silent, and fades in to full volume by the time the ball lands. Revealed already
      // (an early Onthul while the last song was still fading out) or a bingo: it does not start.
      player.load(song, { autoplay: false });
      // Automodus: the server starts the rounds; the audio was unlocked by the taps before
      const here = startedHere || autoPlaying();
      startedHere = false;
      discoPlayFor = null;
      // restored after the reveal: the song plays as it did
      if (undone && !stopNow && r.phase === 'revealed') roundMusic().fadeInPlay(0);
      if (here && !stopNow && r.phase === 'answering') {
        const landAt = discoLandedAt(spectator()?.game?.disco);
        roundMusic().fadeInPlay(Math.max(0, Math.min(5000, landAt - serverNow())));
      }
      return;
    }
    discoPlayFor = null;
    player.load(song, { autoplay: startedHere });
    if (startedHere) player.play(); // inside the tap where possible (iOS)
    startedHere = false;
  }

  /** The year check pauses only while a round is in progress (and while it connects: unknown yet). */
  function syncWorker(vn) {
    if (vn === 'connecting' || ROUND_PHASES.has(vn)) enrich.pause('game');
    else enrich.resume('game');
  }
  function draw() {
    const vn = currentView();
    syncWorker(vn);
    syncHostState(vn);
    const kind = session.room?.game?.kind || '';
    const along = !!session.room && playsAlong(vn);
    // playing along is one screen for the whole round: answering and revealed share it
    const screen = along ? 'play' : vn;
    // Quiz, Bingo, Tijdlijn played along: the end is one screen too (Discobingo keeps its own)
    document.body.classList.toggle('tt-host-end', vn === 'won' && kind !== 'disco' && leads() && !!session.hostView()?.game?.mine);
    if (screen !== viewName || kind !== drawnKind) { viewName = screen; drawnKind = kind; skeleton(vn, along); window.scrollTo(0, 0); }
    if (along) { drawPlay(vn); return; }
    const landed = syncStage(vn);
    syncAudio();
    ctl.sync();
    dctl.sync();
    const r = session.room;
    root.querySelector('[data-testid="screen-room-host"]').dataset.code = r?.code || session.code || '';
    const codeEl = root.querySelector('[data-testid="room-code"]');
    if (codeEl && r && codeEl.textContent !== r.code) codeEl.textContent = r.code;
    if (vn === 'connecting') { region('main', `c|${session.code}|${diagKey(session.diag)}|${session.status}`, connectingHtml); return; }
    if (!r) { region('main', `setup|${viaServer ? session.error?.message || '' : ''}`, setupHtml); return; }
    const sv = spectator();
    const m = session.meta;
    const serverKey = viaServer ? JSON.stringify([m?.leader, m?.leaderName, m?.owner, diagVisible(session.diag, session.status) ? diagKey(session.diag) : '']) : '';
    // the lobby keeps the status line away while all is well: a dot beside the code says it
    const offline = sv.players.filter((p) => !p.online).length;
    if (vn === 'lobby') region('dot', `${session.status}|${offline}`, () => dotHtml(session.status, offline));
    region('status', JSON.stringify([session.status, r.code, r.phase, r.game?.round, r.game?.kind, r.settings.autoPlay, canAutoPlay(), leads(), serverKey]), () => (vn === 'lobby'
      ? `${session.status === 'online' ? '' : `<div class="room-bar">${connBadge(session.status)}</div>`}${serverStatusHtml()}` : statusHtml(sv)));
    region('join', JSON.stringify([r.code, m?.screens || 0]), () => joinBoxHtml(r.code) + screenBoxHtml(r.code));
    region('strip', JSON.stringify([r.code, m?.screens || 0]), () => inviteHtml(r.code, roomLink(r.code), m?.screens || 0));
    region('chips', JSON.stringify([sv.players, removal?.id]), () => chipsHtml(sv.players, { leaving: removal?.id }));
    region('prepnote', m?.roomName || '', () => (m?.roomName ? '<p class="muted small center">Een klaargezette kamer blijft met dezelfde code in Mijn kamers staan. <b>Leegmaken</b> (menu rechtsboven) haalt iedereen eruit.</p>' : ''));
    region('prep', JSON.stringify([m?.roomName || '', accountName()]), () => hostLobbyAccountHtml({ roomName: m?.roomName || '' }));
    region('players', JSON.stringify([sv.players, r.phase, avatarOpen, canPickAvatar(), session.hostView?.()?.you?.avatar, removal?.id, leads()]), () => playersBlock(sv));
    region('sheet', JSON.stringify([sheetOpen, r.code, m?.screens || 0]), () => (sheetOpen ? sheetHtml(r.code) : ''));
    // a spelleider screen that does not lead (somebody took over) does not play the music;
    // Discobingo: the player appears when the ball has landed (that is when the music starts)
    if (regions.pv) regions.pv.hidden = !leads() || (inDisco() && vn === 'answering' && !landed);
    ensureMix();
    const mixMeta = viaServer ? JSON.stringify([m?.mix, playSource()]) : '';
    // the spelleider's lobby says what helps while the mix is too small to start
    const mixShort = viaServer && vn === 'lobby' && leads() ? mixShortage(m?.mix, r.settings, r.players.length, playSource()) : null;
    // the room learns a link added in the lobby, or that this phone now plays via Spotify
    if (viaServer && vn === 'lobby') session.syncLinks?.();
    region('mix', `${vn}|${r.settings.music}|${viaServer ? mixKey(ms, m, [mixShort?.missing, r.settings.game, m?.spotifyLinks, m?.linkUse]) : 'p2p'}`, () => {
      if (!viaServer) return vn === 'lobby' ? mixServerOnlyHtml() : '';
      return ms ? mixBlockHtml(ms, m, { inGame: vn !== 'lobby', music: r.settings.music, leader: true, shortage: mixShort, gameLabel: gameName(r.settings.game) }) : '';
    });
    if (vn === 'lobby') {
      const dk = deckKey();
      region('main', JSON.stringify([r.settings, shownCats(), dk]), lobbyHtml);
      region('music', JSON.stringify([r.settings, r.players.length, mixMeta, dk, m?.spotifyLinks]), musicHtml);
      const rows = [{ ...r.settings, cats: shownCats() }, { music: musicRow(), warn: rowWarnings() }];
      region('rows', JSON.stringify(rows), () => rowsHtml(...rows));
      dock([r.players.length, r.settings, shownCats(), mixMeta, dk], () => lobbyCta());
    } else if (vn === 'answering' && kind === 'disco') {
      region('progress', JSON.stringify([sv.game.disco.progress]), () => progressHtml(sv));
      const hv = session.hostView();
      const late = lateOwn(hv);
      region('own', late ? lateKey(late) : `${dctl.key()}|${landed}`, () => (late ? lateOwnHtml(late) : hv ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord, ${esc(hv.you.name)}</h2>${landed ? discoAnswerHtml(hv, dctl.local) : spinWaitHtml()}${hv.game?.mine ? discoCardHtml(hv.game.mine, { cat: landed ? hv.game.disco.cat : null, testid: 'host-disco-card', name: hv.you.name }) : ''}</section>` : ''));
      dock([sv.players, sv.game.disco.lateIds, sv.game.disco.autoAt, sv.game.disco.autoHeld, armed?.round], () => revealCta(sv));
    } else if (vn === 'answering' && kind === 'quiz') {
      const now = serverNow();
      const q = sv.game.quiz;
      region('quiz', JSON.stringify([sv.game.round, q.options, q.deadline, q.answered, q.playing]), () => quizQuestionHtml(sv, { serverNow: now }));
      const hv = session.hostView();
      const hq = hv?.game?.quiz;
      syncQuizSending(hv);
      region('own', JSON.stringify([hv?.game?.round, hq?.choice, !!hq?.deadline, quizLeft(hq, now) > 0, !!hv?.game?.mine, quizSending]), () => (hv ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord, ${esc(hv.you.name)}</h2>${quizQuestionHtml(hv, { selectable: true, serverNow: now, sending: quizSending != null, testid: 'quiz-own-question', own: true })}</section>` : ''));
      dock([sv.players, armed?.round], () => revealCta(sv));
      reportPlaying();
    } else if (vn === 'answering') {
      const hv = session.hostView();
      region('own', `${ctl.key()}`, () => (hv ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord, ${esc(hv.you.name)}</h2>${answerPanelHtml(hv, ctl.choice)}</section>` : ''));
      dock([sv.players, armed?.round], () => revealCta(sv));
    } else if (vn === 'revealed' && kind === 'quiz') {
      region('main', JSON.stringify([sv.game.quiz, sv.game.round]), () => `${quizRevealHtml(sv, { host: true })}`);
      const hv = session.hostView();
      region('own', JSON.stringify([hv?.game?.quiz?.reveal, hv?.game?.mine]), () => (hv?.game?.quiz?.reveal?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord</h2>${quizRevealHtml(hv, { onlyMine: true })}</section>` : ''));
      dock([sv.game.quiz.reveal?.last], () => nextCta());
    } else if (vn === 'revealed' && kind === 'disco') {
      region('song', JSON.stringify([sv.game.reveal?.song]), () => songHtml(sv));
      region('progress', JSON.stringify([sv.game.disco.progress]), () => progressHtml(sv));
      region('main', JSON.stringify([sv.game.reveal, sv.game.disco]), () => `${sv.game.disco.bingo ? `${confettiHtml()}${bingoStopHtml(sv)}` : ''}${stagesHtml(sv.game.disco)}${regieHtml(sv)}`);
      const hv = session.hostView();
      const late = lateOwn(hv);
      region('own', late ? lateKey(late) : JSON.stringify([hv?.game?.reveal?.mine, hv?.game?.disco, hv?.game?.mine]), () => (late ? lateOwnHtml(late) : hv?.game?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw ronde, ${esc(hv.you.name)}</h2>${discoMyResultHtml(hv)}${ownCard(hv)}</section>` : ''));
      const canHold = canUndo();
      const wait = waiting && [chipSummary(sv.game.disco).waiting, secondsLeft(), waiting.kind];
      dock([sv.game.disco, sv.game.reveal?.roundWinners, left(r.game), r.settings.autoPlay, canAutoPlay(), canHold, wait], () => (waiting ? waitCta(sv) : nextButtonHtml({ ...sv, settings: r.settings }, { left: left(r.game), now: serverNow(), autoPlay: canAutoPlay(), canHold })));
    } else if (vn === 'revealed') {
      region('main', JSON.stringify([r.game.results, r.game.round, sv.players]), () => revealedHtml(sv));
      const hv = session.hostView();
      region('own', JSON.stringify([hv?.game]), () => (hv?.game?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw ronde</h2>${myResultHtml(hv)}${ownCard(hv)}</section>` : ''));
      dock([r.game.roundWinners, left(r.game)], () => nextCta());
    } else if (vn === 'won') {
      region('main', JSON.stringify([r.game.winners, sv.players, sv.game.quiz?.ranking, sv.game.disco?.progress, session.hostView()?.game?.mine]), () => wonHtml(sv));
      dock([sv.game.kind], () => wonCta(sv));
    }
    // the rows that judge (and everything that shifts under them) settle after a change
    if (vn === 'revealed') rowsGuard.apply(regions.main, '[data-action="disco-judge"], [data-action="override"]');
    drawOverlays(sv, vn);
    lobby.apply(); // after the overlays: they set `inert` too
  }

  /** What the tap guards, the pending removal and the overlays follow, before anything is drawn. */
  function syncHostState(vn) {
    const r = session.room;
    if (!r) { dockGuard.reset(); disarm(); stopWaiting(); menuOpen = false; locked = false; dropRemoval(); return; }
    if (removal && !r.players.some((p) => p.id === removal.id)) dropRemoval();
    if (locked && !ROUND_PHASES.has(vn) && vn !== 'won') locked = false; // back in the lobby
    const sv = spectator();
    if (!sv) return;
    if (armed && (vn !== 'answering' || r.game.round !== armed.round || everyoneReady(sv))) disarm();
    syncWaiting(sv);
    // the main button: locked for a moment whenever it starts to do something else
    if (!playsAlong(vn)) {
      const [key, ms] = dockKey(vn, sv);
      dockGuard.update(key, ms);
    }
    // the judging rows: locked when a verdict or a row moves them (not when they first appear)
    if (vn === 'revealed') {
      const rows = JSON.stringify((r.game.kind === 'disco' ? sv.game.reveal?.results : hostResults(sv).game.reveal?.results)?.map((x) => [x.id, x.verdict ?? x.correct]));
      if (rowsRound !== r.game.round) { rowsGuard.reset(); rowsRound = r.game.round; }
      rowsGuard.update(rows, SETTLE_ROWS_MS);
    } else rowsRound = null;
  }

  /** What the button under the thumb does now, and how long the dock waits after it changed. */
  function dockKey(vn, sv) {
    const g = sv.game;
    if (vn === 'lobby' || vn === 'won') return [vn, SETTLE_MS];
    if (vn === 'answering') return [`reveal|${g.round}`, SETTLE_MS];
    const d = g.kind === 'disco' ? g.disco : null;
    if (waiting) return [`wait|${g.round}`, SETTLE_MS];
    if (d?.bingo) return [`bingostop|${g.round}|${d.bingo.win}|${(d.doubts || []).length ? 'doubts' : ''}`, SETTLE_BINGO_MS];
    return [`${(d?.doubts || []).length ? 'doubts' : 'next'}|${g.round}`, SETTLE_MS];
  }

  // ---------- the dock ----------
  const canUndo = () => !!session?.supports?.('undo') && typeof session.undoInfo === 'function';

  /** The "Terug" offer: a player on the way out first, else what the session can still undo. */
  function undoOffer() {
    if (!leads()) return null;
    if (removal) return { id: `remove-${removal.id}`, text: `${removal.name} gaat uit de kamer`, button: 'Toch niet', until: removal.until, ms: REMOVE_MS, now: Date.now(), server: false };
    const u = canUndo() ? session.undoInfo() : null;
    const now = serverNow();
    if (!u || u.until <= now) return null;
    const [text, button] = undoTexts(u.what, { phase: session.room.phase, backTo: u.phase, round: session.room.game?.round ?? u.round });
    return { id: String(u.id), text, button, until: u.until, ms: u.ms || u.until - now, now, server: true };
  }

  /** The dock: the "Terug" bar above, the screen's own button(s) below (so those never move). */
  function dock(key, build) {
    const offer = undoOffer();
    if (undoSent && offer?.id !== undoSent.id) { clearTimeout(undoSent.timer); undoSent = null; }
    clearTimeout(undoTimer);
    // the bar leaves by itself; the screen does the counting
    if (offer) undoTimer = setTimeout(draw, Math.max(0, offer.until - offer.now) + 30);
    region('cta', JSON.stringify([key, leads(), offer && [offer.id, offer.text, offer.until], !!undoSent]), () => (leads()
      ? `${offer ? undoBarHtml({ ...offer, busy: !!undoSent }) : ''}${build()}` : ''));
    dockGuard.apply(regions.cta);
  }

  // ---------- menu and screen lock ----------
  function closeExplain() {
    return session.meta?.roomName
      ? { label: 'Leegmaken (houd ingedrukt)', explain: 'Iedereen gaat eruit en het spel stopt. De kamer blijft klaarstaan in Mijn kamers, met dezelfde code.' }
      : { label: 'Kamer sluiten (houd ingedrukt)', explain: 'Kamer sluiten? Het spel stopt voor iedereen.' };
  }

  function drawOverlays(sv, vn) {
    const r = session.room;
    const inRound = ROUND_PHASES.has(vn);
    const close = closeExplain();
    const along = playScreen.on;
    const autoRow = along && inDisco() && canAutoPlay();
    const menuKey = JSON.stringify([menuOpen, r.code, vn, leads(), menuOpen && sv.players, removal?.id, canUndo(), close.label, along && [r.settings.autoPlay, autoRow]]);
    if (along && keys.menu !== menuKey) playScreen.parkMusic();
    region('menu', menuKey, () => (menuOpen ? menuHtml({
      top: along ? playScreen.menuTop({ autoPlay: autoRow ? r.settings.autoPlay === true : null }) : '',
      code: r.code,
      share: vn !== 'lobby',
      lock: inRound,
      players: vn !== 'lobby' && leads() ? sv.players : null,
      leaving: removal?.id,
      stop: inRound && leads() ? (canUndo() ? 'tap' : 'hold') : null,
      home: inRound,
      close,
    }) : ''));
    if (along) playScreen.placeMusic();
    const info = locked ? lockInfo(sv, vn) : null;
    region('lock', JSON.stringify(info), () => (info ? lockHtml(info) : ''));
    // behind the lock nothing takes a tap, a key or the focus
    for (const el of root.querySelectorAll('.screen-room-host > :not([data-region="lock"])')) el.inert = locked;
    const need = info?.needed ? `${vn}|${r.game?.round}|${info.line}` : '';
    if (need && need !== neededFor) vibrate([200, 100, 200]);
    neededFor = need;
    hold.apply();
  }

  function lockInfo(sv, vn) {
    const g = sv.game;
    const d = g.kind === 'disco' ? g.disco : null;
    const playing = sv.players.filter((p) => p.playing && p.online);
    const done = playing.filter((p) => p.answered).length;
    const needed = vn === 'won' || (vn === 'revealed' && !!(d?.bingo || (d?.doubts || []).length));
    const line = vn === 'answering' ? `${done} van ${playing.length} ${done === 1 ? 'heeft' : 'hebben'} geantwoord`
      : vn === 'won' ? 'Het spel is uit'
        : d?.bingo ? 'Bingo! Kies hoe het verder gaat' : (d?.doubts || []).length ? 'Er is een twijfelgeval' : 'De uitslag staat klaar';
    const auto = !needed && inDisco() && autoPlaying() && !d?.autoHeld && !d?.nextHeld;
    return { round: vn === 'won' ? '' : `${gameName(g.kind)}, ronde ${g.round}`, line, note: auto ? 'Het spel loopt vanzelf door' : '', needed };
  }

  function openMenu() {
    menuOpen = true;
    draw();
    root.querySelector('[data-testid="host-menu-close"]')?.focus({ preventScroll: true });
  }
  function closeMenu({ focus = true } = {}) {
    if (!menuOpen) return;
    menuOpen = false;
    hold.cancel();
    draw();
    if (focus) root.querySelector('[data-testid="host-menu-btn"]')?.focus({ preventScroll: true });
  }
  function lockScreen() {
    sheetOpen = false;
    closeMenu({ focus: false });
    locked = true;
    draw();
    root.querySelector('[data-testid="host-unlock"]')?.focus({ preventScroll: true });
  }
  function onHeld(id) {
    if (id === 'unlock') {
      locked = false;
      dockGuard.lock(SETTLE_VISIBLE_MS); // the finger is still on the glass
      draw();
      root.querySelector('[data-testid="host-menu-btn"]')?.focus({ preventScroll: true });
    } else if (id === 'stop') {
      closeMenu();
      stopGame();
    } else if (id === 'close') {
      menuOpen = false;
      closeRoom();
      draw();
    }
  }
  const hold = bindHold(root, onHeld);

  // ---------- actions that need care ----------
  function disarm() {
    if (!armed) return;
    clearTimeout(armed.timer);
    armed = null;
  }
  /** A removal that waits for "Toch niet" happens now (another action, or leaving the screen). */
  function flushRemoval() {
    if (!removal) return;
    const { id } = removal;
    dropRemoval();
    guard(() => session.remove(id));
  }
  function dropRemoval() {
    if (!removal) return;
    clearTimeout(removal.timer);
    removal = null;
  }
  function removeLater(id, name) {
    if (removal?.id === id) return;
    flushRemoval();
    removal = { id, name, until: Date.now() + REMOVE_MS, timer: setTimeout(() => { flushRemoval(); draw(); }, REMOVE_MS) };
    draw();
  }

  function stopGame() {
    flushRemoval();
    guard(() => session.toLobby());
    window.scrollTo(0, 0);
  }

  function takeBack(offerId) {
    if (removal && offerId === `remove-${removal.id}`) { dropRemoval(); draw(); return; }
    const u = canUndo() ? session.undoInfo() : null;
    if (!u || String(u.id) !== offerId || undoSent) return;
    // this tap is the gesture that lets the restored round play
    player.unlock();
    startedHere = true;
    wantUndone = { phase: u.phase, round: u.round, until: Date.now() + UNDO_RETRY_MS };
    undoSent = { id: offerId, timer: setTimeout(() => { undoSent = null; draw(); }, UNDO_RETRY_MS) };
    guard(() => session.undo());
    window.scrollTo(0, 0);
    draw();
  }

  function closeRoom() {
    const prepared = !!session.meta?.roomName;
    dropRemoval();
    player.stop();
    loadedFor = null;
    forgetMixShare(session.code);
    session.close();
    // a prepared room: the server empties it and keeps it (code, name, settings) for the account
    if (prepared) toast('Kamer leeggemaakt. Hij staat nog klaar in Mijn kamers.', { ms: 4000 });
  }

  /**
   * Quiz: tell the server the song plays here, so the thinking time starts. Again (at most
   * every 2 s) as long as the server's clock has not started, e.g. after a server restart.
   */
  function reportPlaying() {
    const r = session.room;
    const sv = spectator();
    if (!leads() || r?.phase !== 'answering' || r.game?.kind !== 'quiz' || sv?.game?.quiz?.startedAt) return;
    if (player.state.status !== 'playing') return;
    const key = `${r.code}:${r.game.round}`;
    if (reportedFor.key === key && Date.now() - reportedFor.at < 2000) return;
    if (session.quizPlaying?.(r.game.round)) reportedFor = { key, at: Date.now() };
  }

  // ---------- pieces ----------
  const left = (g) => (g.left ?? g.pile.length);

  /** Via the server: who leads, and the connection steps when the line is gone for a while. */
  function serverStatusHtml() {
    if (!viaServer) return '';
    const m = session.meta;
    let out = '';
    if (m && !m.leader) {
      out += `<div class="lead-banner" data-testid="room-lead-elsewhere">
        <p><b>${esc(m.leaderName)} heeft de leiding overgenomen.</b> De muziek speelt nu op die telefoon; daar tikt men ook op Onthul en Volgend nummer.</p>
        ${m.owner ? `<button class="btn btn-primary" type="button" data-action="reclaim" data-testid="room-reclaim">${icons.music}<span>Neem de leiding terug</span></button>` : ''}
      </div>`;
    }
    if (diagVisible(session.diag, session.status)) out += diagHtml(session.diag, { role: 'host', code: session.code });
    return out;
  }

  function connectingHtml() {
    const d = session.diag;
    const show = d && diagVisible(d, session.status);
    return `<div class="room-wait" data-testid="host-connecting">
      ${show ? '' : '<div class="room-spinner" aria-hidden="true"></div>'}
      <h2>${session.status === 'unreachable' ? 'Server niet bereikbaar' : session.code ? `Verbinden met kamer ${esc(session.code)}…` : 'Kamer maken…'}</h2>
      ${show ? diagHtml(d, { role: 'host', code: session.code }) : '<p class="muted">Even geduld, de server maakt de kamer klaar.</p>'}
    </div>`;
  }

  function statusHtml(sv) {
    const r = session.room;
    const offline = sv.players.filter((p) => !p.online).length;
    const roundInfo = r.game && r.phase !== 'lobby' && r.phase !== 'won' ? `<span class="room-round-chip" data-testid="room-round"><span class="room-round-game">${esc(gameName(r.game.kind))}, </span>ronde ${r.game.round}</span>` : '';
    // Discobingo: Automodus can be switched on and off during the game too
    const auto = r.game?.kind === 'disco' && ROUND_PHASES.has(r.phase) && canAutoPlay() && leads()
      ? `<label class="host-auto"><input type="checkbox" role="switch" name="autoPlay" aria-label="Automodus" ${r.settings.autoPlay === true ? 'checked' : ''} data-testid="disco-autoplay"><span>Auto</span></label>` : '';
    return `<div class="room-bar">
      ${connBadge(session.status, session.status === 'online' ? `Kamer open${offline ? ` · ${offline} offline` : ''}` : undefined)}
      ${roundInfo}${auto}
      ${r.phase === 'won' ? `<button class="btn btn-small btn-ghost room-share" type="button" data-action="share" data-testid="room-share">${icons.users}<span>QR</span></button>` : ''}
    </div>${serverStatusHtml()}`;
  }

  function joinBoxHtml(code) {
    const link = roomLink(code);
    return `<div class="joinbox" data-testid="room-joinbox">
      <div class="joinbox-text">
        <p class="joinbox-kicker">Doe mee met code</p>
        <p class="joinbox-code" data-testid="room-code-big" aria-label="Kamercode ${[...code].join(' ')}">${esc(code)}</p>
        <p class="joinbox-help">Open TimeTunesr, tik op <b>Doe mee</b> en vul de code in. Of scan de QR-code.</p>
      </div>
      <a class="joinbox-qr" href="${esc(link)}" data-testid="room-qr" aria-label="QR-code: ${esc(link)}">${qrSvg(link)}</a>
      <p class="joinbox-link"><span data-testid="room-link">${esc(link)}</span></p>
    </div>`;
  }

  /**
   * Via the server: open the big screen (a tv or laptop next to the room, in a new tab), its
   * link to copy, share the join link, and whether a big screen is connected.
   */
  function screenBoxHtml(code) {
    if (!viaServer) return '';
    const link = screenLink(code);
    const n = session.meta?.screens || 0;
    return `<div class="screenbox" data-testid="host-screenbox">
      <div class="screenbox-actions">
        <a class="btn btn-small btn-primary screenbox-open" href="${esc(link)}" target="_blank" rel="noopener" data-testid="host-open-screen">${tvIcon}<span>Open het grote scherm</span></a>
        <button class="btn btn-small btn-ghost screenbox-share" type="button" data-action="share-join" data-testid="host-share">${icons.share}<span>Deel</span></button>
      </div>
      <p class="screenbox-link"><span class="screenbox-url" data-testid="host-screen-link" title="Link van het grote scherm">${esc(link.replace(/^https?:\/\//, ''))}</span>
        <button type="button" class="btn btn-small btn-ghost screenbox-copy" data-action="copy-screen" data-testid="host-copy-screen" aria-label="Kopieer de link van het grote scherm">Kopieer</button></p>
      ${n > 0 ? `<p class="screenbox-on" data-testid="host-screen-connected" data-count="${n}" role="status"><i aria-hidden="true"></i>Groot scherm verbonden${n > 1 ? ` (${n})` : ''}</p>`
    : '<p class="screenbox-hint muted">Zet de kamer groot op een tv of laptop: daar staan de QR-code en het spel voor iedereen.</p>'}
    </div>`;
  }

  /** Share the join link: the share sheet where there is one (phones), otherwise copy it. */
  async function shareJoin() {
    const code = session.code;
    const link = roomLink(code);
    if (navigator.share) {
      try { await navigator.share({ title: 'TimeTunesr', text: `Doe mee met TimeTunesr: kamer ${code}`, url: link }); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    const ok = await copyText(link);
    toast(ok ? 'Link gekopieerd. Plak hem in de groepsapp.' : 'Kopiëren lukte niet.', { kind: ok ? 'info' : 'warn' });
  }

  function sheetHtml(code) {
    return `<div class="sheet-backdrop" data-testid="join-sheet" data-action="sheet-close">
      <div class="sheet" role="dialog" aria-label="Meedoen met deze kamer">
        ${joinBoxHtml(code)}
        ${screenBoxHtml(code)}
        <button class="btn btn-primary" type="button" data-action="sheet-close" data-testid="join-sheet-close">${icons.check}<span>Klaar</span></button>
      </div>
    </div>`;
  }

  function playersBlock(sv) {
    const n = sv.players.length;
    const answering = session.room.phase === 'answering';
    // who is away keeps the seat but is never waited for (as on the big screen)
    const playing = sv.players.filter((p) => p.playing && p.online);
    const done = playing.filter((p) => p.answered).length;
    const head = answering
      ? `<h2 class="room-h" data-testid="room-answered" data-done="${done}" data-total="${playing.length}">Geantwoord: ${done} van ${playing.length}</h2>`
      : `<h2 class="room-h">Spelers <span class="muted">(${n})</span></h2>`;
    const empty = n === 0 ? '<p class="muted" data-testid="room-empty">Nog niemand. Laat iedereen de code invullen of de QR-code scannen.</p>' : '';
    // playing along: the own avatar can change in the lobby (like a phone)
    const me = canPickAvatar() ? session.hostView()?.you : null;
    const pick = me ? `<button type="button" class="btn btn-small btn-ghost host-av-pick" data-action="avatar-open" data-testid="host-avatar-pick" data-avatar="${esc(me.avatar)}">${avatarHtml(me, { cls: 'host-av' })}<span>Jouw avatar wijzigen</span></button>` : '';
    // removing a player: here in the lobby, during a game in the menu
    return `${head}${empty}${n ? playersHtml(sv, { host: true, removable: session.room.phase === 'lobby', leaving: removal?.id }) : ''}${pick}${me && avatarOpen ? avatarSheetHtml(me.avatar) : ''}`;
  }
  const canPickAvatar = () => viaServer && session.room?.phase === 'lobby' && !!session.hostView?.()?.you && !!session.supports?.('party');

  function setupHtml() {
    const last = store.get(HOST_NAME_KEY, '') || '';
    const plays = store.get(HOST_PLAYS_KEY, true) !== false;
    const err = viaServer && session.error ? `<p class="warn" data-testid="host-error" data-code="${esc(session.error.code)}">${esc(session.error.message || 'Dat lukte niet.')}</p>` : '';
    return `<form class="setup host-setup" data-testid="host-setup-form" autocomplete="off">${err}
      <p class="lead">Dit toestel speelt de muziek; iedereen doet mee op de eigen telefoon.</p>
      ${hostSetupAccountHtml()}
      <div class="host-plays-box">
        <label class="check-row"><input type="checkbox" name="plays" data-testid="host-plays" ${plays ? 'checked' : ''}><span>Ik speel mee</span></label>
        <input type="text" name="name" maxlength="24" placeholder="Jouw naam" value="${esc(last)}" data-testid="host-name" aria-label="Jouw naam" class="host-name">
      </div>
      <button class="btn btn-primary btn-xl" type="submit" data-testid="host-create">${icons.plus}<span>Maak de kamer</span></button>
      ${viaServer ? '' : '<p class="muted small center p2p-note" data-testid="multi-p2p-note">Er is geen server ingesteld: de telefoons verbinden dan rechtstreeks met elkaar. Op sommige netwerken lukt dat niet.</p>'}
    </form>`;
  }

  /**
   * Discobingo's categories as the leader means them: several quick ticks each build on the
   * list the leader intends (kept until the server confirms it, or CATS_PENDING_MS), never on
   * an echo of an earlier tick that is still on its way.
   */
  let catsPending = null; // { cats, until }
  function shownCats() {
    const srv = normalizeCats(session.room?.settings?.cats);
    if (catsPending && Date.now() < catsPending.until && catsPending.cats.join() !== srv.join()) return catsPending.cats;
    catsPending = null;
    return srv;
  }
  function toggleCat(key, on) {
    const base = shownCats();
    const next = normalizeCats(on ? [...base, key] : base.filter((k) => k !== key), []);
    if (next.length < MIN_CATS) { toast(`Kies minstens ${MIN_CATS} categorieën.`, { kind: 'warn' }); keys.main = null; draw(); return; }
    catsPending = { cats: next, until: Date.now() + CATS_PENDING_MS };
    setTimeout(() => { keys.main = null; draw(); }, CATS_PENDING_MS + 50); // no answer: show what the server has
    guard(() => session.setSettings({ cats: next }));
    draw();
  }

  function lobbyHtml() {
    const s = { ...session.room.settings, cats: shownCats() };
    const opt = (val, title, sub) => `<label class="size-opt">
      <input type="radio" name="game" value="${val}" ${s.game === val ? 'checked' : ''} data-testid="room-game-${val}">
      <span class="size-box"><b>${title}</b><small>${sub}</small></span></label>`;
    // data-hl: the panel (host-lobby.js) a part belongs to
    return `<form class="setup room-settings" data-testid="room-settings" autocomplete="off">
      <fieldset>
        <legend>Welk spel?</legend>
        <div data-hl="spel">
        <div class="size-pick">
          <label class="size-opt room-disco-opt"><input type="radio" name="game" value="disco" ${s.game === 'disco' ? 'checked' : ''} ${viaServer ? '' : 'disabled'} data-testid="room-game-disco">
            <span class="size-box"><b>Discobingo</b><small>de discobal kiest de vraag, jij kiest je vakje op een 5×5-kaart</small></span></label>
          ${opt('bingo', 'Bingo', 'eigen bingokaart, eerst een volle rij')}
          ${opt('timeline', 'Tijdlijn', 'eigen tijdlijn, eerst het doel')}
          <label class="size-opt room-quiz-opt"><input type="radio" name="game" value="quiz" ${s.game === 'quiz' ? 'checked' : ''} ${viaServer ? '' : 'disabled'} data-testid="room-game-quiz">
            <span class="size-box"><b>Quiz</b><small>vier antwoorden per nummer, snelheid telt</small></span></label>
        </div>
        ${!viaServer ? '<p class="muted small" data-testid="room-quiz-server-only"><span data-testid="room-disco-server-only">Discobingo</span> en de quiz werken alleen via de kamerserver (die beoordeelt de antwoorden en houdt de klok bij), niet bij rechtstreeks verbinden.</p>' : ''}
        </div>
        ${s.game === 'disco' ? discoLobbyHtml(s, { have: cards.length, mix: viaServer && s.music === 'mix', autoPlay: canAutoPlay() }) : s.game === 'quiz' ? `<div data-hl="vragen">${quizSettingsHtml(s)}</div>` : s.game === 'bingo' ? `<div data-hl="kaart"><div class="size-pick room-sub">
          ${[[3, '3×3', 'snel potje'], [4, '4×4', 'standaard']].map(([n, t, sub]) => `<label class="size-opt"><input type="radio" name="size" value="${n}" ${s.size === n ? 'checked' : ''} data-testid="room-size-${n}"><span class="size-box"><b>${t}</b><small>${sub}</small></span></label>`).join('')}
        </div></div>` : `<div data-hl="doel"><div class="stepper room-sub">
          <button class="icon-btn" type="button" data-action="goal-minus" aria-label="Minder kaarten" data-testid="room-goal-minus">${icons.minus}</button>
          <output data-testid="room-goal-value"><b>${s.goal}</b> kaarten</output>
          <button class="icon-btn" type="button" data-action="goal-plus" aria-label="Meer kaarten" data-testid="room-goal-plus">${icons.plus}</button>
        </div><p class="muted small">Doel (standaard ${DEFAULT_GOAL}); de startkaart telt mee.</p></div>`}
      </fieldset>
    </form>`;
  }

  function quizSettingsHtml(s) {
    const pick = (name, list, cur, label, testid) => `<div class="seg room-seg" role="radiogroup">${list.map((v) => `<label class="seg-opt"><input type="radio" name="${name}" value="${v}" ${String(cur) === String(v) ? 'checked' : ''} data-testid="${testid}-${v}"><span>${label(v)}</span></label>`).join('')}</div>`;
    const types = { mix: 'Mix', year: 'Jaar', artist: 'Artiest', title: 'Titel' };
    const max = Math.min(s.questions, cards.length);
    const onlyYears = !quizTypes.artist || !quizTypes.title;
    return `<div class="room-sub room-quiz-settings" data-testid="room-quiz-settings">
      <p class="room-label">Aantal vragen</p>${pick('qcount', QUIZ_COUNTS, s.questions, (n) => `${n}`, 'room-quiz-count')}
      <p class="room-label">Soort vragen</p>${pick('qtype', Object.keys(types), s.qtype, (k) => types[k], 'room-quiz-type')}
      <p class="room-label">Bedenktijd</p>${pick('qtime', QUIZ_TIMES, s.think, (n) => `${n} s`, 'room-quiz-time')}
      <p class="muted small" data-testid="room-quiz-summary">${s.music === 'mix' && viaServer ? 'Muziek: <b>Mix van de groep</b>. De foute antwoorden bij artiest en titel komen uit jouw eigen muziek, zodat niemand vooraf de favorieten van een ander ziet.' : `Muziek: <b>${esc(deck.name || 'TimeTunesr-deck')}</b>. ${max < s.questions ? `Er staan maar ${cards.length} nummers in, dus ${max} vragen.` : `${max} vragen.`}`} Goed = 500 punten plus tot 500 voor snelheid, en een kleine bonus voor een reeks goede antwoorden.</p>
      ${onlyYears && s.qtype !== 'year' ? `<p class="warn small" data-testid="room-quiz-years-only">In deze muziek staan te weinig verschillende ${!quizTypes.artist ? 'artiesten' : 'titels'} voor vier antwoorden: die vragen worden jaarvragen.</p>` : ''}
    </div>`;
  }

  /** Via the server: the music of the game, the leader's own deck or the "Mix van de groep". */
  function musicHtml() {
    // without a server there is only the own music; the mix says so below it
    if (!viaServer) return `<p class="hl-music-line">${esc(deck.name || 'TimeTunesr-deck')} · ${cards.length} nummers</p>`;
    const r = session.room;
    const s = r.settings;
    const mix = session.meta?.mix;
    const src = playSource();
    const short = mixShortage(mix, s, r.players.length, src);
    const isMix = s.music === 'mix';
    const can = short.missing === 0;
    const lists = !!ms?.listsOffered?.(); // "Kies een playlist" (only with a list provider, mix-lists.js)
    const extra = src === 'preview' && (mix?.total || 0) > (mix?.preview || 0)
      ? ` ${(mix.total - mix.preview)} zonder Apple Music-fragment tellen niet mee bij fragmenten van 30 seconden.` : '';
    return `<div class="setup room-settings"><fieldset class="room-music" data-testid="room-music">
        <legend>Welke muziek?</legend>
        <div class="size-pick">
          <label class="size-opt"><input type="radio" name="music" value="deck" ${!isMix ? 'checked' : ''} data-testid="room-music-deck">
            <span class="size-box"><b>Jouw muziek</b><small data-testid="room-music-name">${esc(deck.name || 'TimeTunesr-deck')} · ${cards.length} nummers</small></span></label>
          <label class="size-opt"><input type="radio" name="music" value="mix" ${isMix ? 'checked' : ''} ${can || isMix ? '' : 'disabled'} data-testid="room-music-mix">
            <span class="size-box"><b>Mix van de groep</b><small data-testid="room-mix-have" data-have="${short.have}">${short.have} nummers van ${mix?.contributors || 0} ${mix?.contributors === 1 ? 'speler' : 'spelers'}</small></span></label>
        </div>
        <button class="btn btn-ghost btn-small room-music-other" type="button" data-action="music-other" data-testid="room-music-other">${icons.music}<span>Andere muziek kiezen</span></button>
        ${!isMix ? heldNoteHtml(deck) : ''}
        ${can ? (isMix ? `<p class="muted small" data-testid="room-mix-ok">Genoeg nummers: de server stelt de lijst eerlijk samen uit ${lists ? 'ieders playlists en favorieten' : 'ieders favorieten'} (dubbele één keer, zekere jaartallen eerst).${esc(extra)}</p>` : '')
    : `<p class="${isMix ? 'warn' : 'muted'} small mix-need" data-testid="room-mix-need" data-missing="${short.missing}">${isMix ? 'Te weinig nummers in de mix. ' : ''}Voor ${esc(gameName(s.game))}${s.game === 'bingo' ? ` ${s.size}×${s.size}` : s.game === 'quiz' ? ` (${s.questions} vragen)` : s.game === 'disco' ? '' : ` (doel ${s.goal})`} zijn er minstens ${short.need} nodig: nog ${short.missing}. ${(session.meta?.spotifyLinks?.length || 0) >= 2 ? 'Laat iedereen <b>koppelen via zijn link</b> en playlists of favorieten kiezen.' : lists ? 'Laat iedereen op de eigen telefoon <b>kiezen uit de eigen playlists</b> of zijn Spotify-favorieten delen.' : 'Laat spelers op hun eigen telefoon <b>Doe mijn favorieten erbij</b> kiezen.'}${esc(extra)}</p>`}
      </fieldset></div>`;
  }

  /** Songs the chosen game still needs: 0 = enough. */
  function songsMissing() {
    const r = session.room;
    const n = r.players.length;
    const g = r.settings.game;
    if (viaServer && r.settings.music === 'mix') return mixShortage(session.meta?.mix, r.settings, n, playSource()).missing;
    const need = g === 'quiz' ? QUIZ_MIN_SONGS : g === 'disco' ? Math.max(DISCO_MIN_SONGS, n + 2) : n + 2;
    return Math.max(0, need - cards.length);
  }

  /** The Muziek row: what plays, and in a few words what needs attention. */
  function musicRow() {
    const isMix = viaServer && session.room.settings.music === 'mix';
    const missing = songsMissing();
    const have = isMix ? mixShortage(session.meta?.mix, session.room.settings, session.room.players.length, playSource()).have : cards.length;
    const l = ms?.lists?.state;
    const step = ms?.linkState?.()?.step;
    let warn = missing ? `Te weinig nummers: nog ${missing}` : '';
    if (ms?.state.error || l?.phase === 'error') warn = 'Delen mislukt: tik voor uitleg';
    else if (step === 'refused') warn = 'Spotify-link geweigerd: tik';
    else if (['connecting', 'fetching', 'matching'].includes(ms?.state.phase) || ['reading', 'checking'].includes(l?.phase)) warn = [warn, 'jouw nummers worden gedeeld…'].filter(Boolean).join(' · ');
    return { text: `${isMix ? 'Mix van de groep' : deck.name || 'TimeTunesr-deck'} · ${have}`, warn };
  }

  function rowWarnings() {
    const s = session.room.settings;
    const years = s.game === 'quiz' && s.qtype !== 'year' && (!quizTypes.artist || !quizTypes.title);
    return years ? { vragen: 'deels jaarvragen' } : {};
  }

  function lobbyCta() {
    const r = session.room;
    const n = r.players.length;
    const serverOnly = !viaServer && (r.settings.game === 'quiz' || r.settings.game === 'disco');
    const missing = songsMissing();
    const ok = n >= 1 && !serverOnly && !missing;
    const why = serverOnly ? `${gameName(r.settings.game)} werkt alleen via de kamerserver.`
      : missing ? `Nog ${missing} ${missing === 1 ? 'nummer' : 'nummers'} nodig: tik op Muziek.` : '';
    return `<div class="sticky-cta">
      ${why ? `<p class="host-why" data-testid="room-start-why">${esc(why)}</p>` : ''}
      <button class="btn btn-primary btn-xl" type="button" data-action="start" data-testid="room-start" ${ok ? '' : 'disabled'}>${icons.play}<span>${n ? `Start ${esc(gameName(r.settings.game))}` : 'Wacht op spelers'}</span></button>
    </div>`;
  }

  /** "Nog bezig: Bram, Cas" or "Iedereen is klaar". */
  function waitingHtml(online, lateIds = []) {
    const late = new Set(lateIds);
    const busy = online.filter((p) => !p.answered).map((p) => (late.has(p.id) ? `${p.name} (kiest nog een vakje)` : p.name));
    const rest = busy.length - 3;
    const names = rest > 0 ? `${busy.slice(0, 3).join(', ')} en ${rest} ${rest === 1 ? 'andere' : 'anderen'}` : busy.join(', ');
    const text = !online.length ? 'Er is nu niemand online' : busy.length ? `Nog bezig: ${names}` : 'Iedereen is klaar';
    return `<p class="host-waiting${online.length && !busy.length ? ' is-all' : ''}" data-testid="host-waiting">${esc(text)}</p>`;
  }

  /** The second tap: who would miss out. */
  function armedText(online) {
    const busy = online.filter((p) => !p.answered).map((p) => p.name);
    if (!online.length) return 'Niemand heeft geantwoord: tik nog eens';
    const who = busy.length > 2 ? `${busy.length} spelers zijn` : busy.length === 2 ? `${busy.join(' en ')} zijn` : `${busy[0]} is`;
    return `${who} nog bezig: tik nog eens`;
  }

  function revealCta(sv) {
    const online = sv.players.filter((p) => p.playing && p.online);
    const ready = online.length > 0 && online.every((p) => p.answered);
    const done = online.filter((p) => p.answered).length;
    // Discobingo: everybody answered -> the shared, subtle countdown to the automatic reveal
    const d = sv.game.kind === 'disco' ? sv.game.disco : null;
    // a spelleider who plays along drives their own car
    const me = session.hostView?.()?.you;
    const auto = d && Number.isFinite(d.autoAt) ? `<div class="disco-auto-row" data-testid="disco-auto-row">${autoTimerHtml(d, serverNow(), { driver: me ? avatarOf(me) : '' })}<button class="btn btn-small btn-ghost" type="button" data-action="disco-hold" data-testid="disco-hold">Wacht nog</button></div>` : '';
    const held = d?.autoHeld ? '<p class="muted small disco-auto-held" data-testid="disco-auto-held">Deze ronde onthul je zelf.</p>' : '';
    const sure = !!armed && !ready;
    const label = ready ? 'Iedereen is klaar: onthul!' : sure ? armedText(online) : `Onthul (${done}/${online.length})`;
    const drain = sure ? `<span class="room-reveal-drain" aria-hidden="true"><i style="animation-duration:${ARM_MS}ms;animation-delay:${armed.until - ARM_MS - Date.now()}ms"></i></span>` : '';
    return `<div class="sticky-cta">
      ${auto}${held}${waitingHtml(online, d?.lateIds)}
      <button class="btn btn-primary btn-xl room-reveal ${ready ? 'is-ready' : ''}${sure ? ' is-armed' : ''}" type="button" data-action="reveal" data-testid="room-reveal" data-ready="${ready}"${sure ? ' data-armed="true"' : ''}>${sure ? '' : icons.eye}<span aria-live="polite">${esc(label)}</span>${drain}</button>
    </div>`;
  }

  /**
   * Discobingo: going on while online players still have to lay their chip asks first (an
   * in-app dialog naming them); away players and an empty list never ask. Then `go()`, now or
   * once everybody has chosen ("Wacht tot iedereen klaar is").
   */
  function goOnChecked(go, kind = 'next') {
    const sv = spectator();
    const names = sv?.game?.disco ? chipSummary(sv.game.disco).waiting : [];
    if (!names.length) { go(); return; }
    if (confirming) return;
    confirming = true;
    const round = session.room.game.round;
    // the game ends here: nobody keeps choosing, their chip is placed for them
    const auto = kind === 'finish' || !left(session.room.game);
    confirmGoOn(names, { auto, host: root.querySelector('[data-testid="screen-room-host"]') || root }).then((choice) => {
      confirming = false;
      if (!choice || session?.room?.phase !== 'revealed' || session.room.game.round !== round) return;
      if (choice === 'go') { go(); return; }
      waiting = { go, kind, round, until: 0, timer: 0 };
      startedHere = true;
      player.unlock(); // inside the tap: the next song may start by itself
      draw();
    });
  }

  // ---------- "Wacht tot iedereen klaar is" ----------
  const GO_ON_MS = 3000; // a chip may still be moved
  const WAIT_WORDS = { next: 'Volgend nummer', continue: 'Verder spelen', finish: 'Prijsuitreiking' };
  const secondsLeft = () => (waiting?.until ? Math.max(1, Math.ceil((waiting.until - Date.now()) / 1000)) : 0);

  function stopWaiting() {
    clearTimeout(waiting?.timer);
    waiting = null;
  }

  /** Before every draw: stop when the moment is gone, count down once nobody chooses. */
  function syncWaiting(sv) {
    if (!waiting) return;
    const r = session.room;
    const d = sv.game.kind === 'disco' ? sv.game.disco : null;
    const gone = !d || r.phase !== 'revealed' || r.game.round !== waiting.round || !leads() || (d.doubts || []).length
      || (waiting.kind === 'next' && d.bingo) || (waiting.kind !== 'next' && !d.bingo);
    if (gone) { stopWaiting(); return; }
    // Automodus may not go on over the heads of those still choosing
    if (Number.isFinite(d.nextAt)) guard(() => session.hold());
    clearTimeout(waiting.timer);
    if (chipSummary(d).waiting.length) { waiting.until = 0; return; }
    if (!waiting.until) waiting.until = Date.now() + GO_ON_MS;
    const ms = waiting.until - Date.now();
    // one draw per second for the number, then go
    waiting.timer = setTimeout(() => { if (waiting && Date.now() >= waiting.until) goOnNow(); else draw(); }, ms > 0 ? (ms % 1000 || 1000) + 5 : 0);
  }

  function goOnNow() {
    const go = waiting?.go;
    stopWaiting();
    if (go) go();
    draw();
  }

  function waitCta(sv) {
    const names = chipSummary(sv.game.disco).waiting;
    const n = secondsLeft();
    return `<div class="sticky-cta host-wait" data-testid="disco-wait-all" data-ready="${!names.length}">
      <p class="host-wait-main${names.length ? '' : ' is-all'}" role="status" data-testid="disco-wait-text">${names.length
    ? `<b>Wacht op ${esc(namesText(names))}…</b><small>Daarna gaat het vanzelf door.</small>`
    : `<b>Iedereen klaar!</b><small>${WAIT_WORDS[waiting.kind]} over ${n}…</small>`}</p>
      <div class="host-wait-actions">
        <button class="btn btn-primary" type="button" data-action="disco-wait-go" data-testid="disco-wait-go">Toch nu doorgaan</button>
        <button class="btn btn-ghost" type="button" data-action="disco-wait-stop" data-testid="disco-wait-stop">Stop</button>
      </div>
    </div>`;
  }

  // ---------- the leader who plays along, still choosing for an earlier round ----------
  /** The late view of the own host view, or null. */
  function lateOwn(hv) {
    const v = withLate(hv);
    return v && v !== hv ? v : null;
  }
  const lateKey = (v) => JSON.stringify(['late', v.lateNow, v.game.round, v.game.disco.choosable, v.game.disco.jokerSquares, v.game.disco.canKeep, v.game.mine, ownJoker, session.room.phase]);
  function lateOwnHtml(v) {
    return `<section class="host-own" data-testid="host-own" data-late="true"><h2 class="room-h">Kies eerst je vakje, ${esc(v.you.name)}</h2><p class="muted small" data-testid="disco-late">${esc(lateText(v, session.room.phase))}</p>${discoMyResultHtml(v)}${ownCard(v)}</section>`;
  }

  function hostResults(sv) {
    const g = session.room.game;
    return {
      ...sv,
      game: {
        ...sv.game,
        reveal: {
          ...sv.game.reveal,
          results: sv.game.reveal.results.map((x) => {
            const r = g.results[x.id];
            return { ...x, canOverride: !!r && !r.none && !r.pass, doubt: !!r?.doubt, typed: !!r?.typed, overridden: !!r?.overridden };
          }),
        },
      },
    };
  }

  function revealedHtml(sv) {
    const rw = sv.game.reveal?.roundWinners || [];
    return `${songHtml(sv)}
      ${rw.length ? `<p class="room-bingo-call" data-testid="room-round-winners">${sv.game.kind === 'bingo' ? 'Bingo' : 'Doel gehaald'}: ${rw.map(esc).join(' & ')}!</p>` : ''}
      <h2 class="room-h">Wie zat goed?</h2>
      ${roundResultsHtml(hostResults(sv), { host: true })}
      <p class="muted small">Twijfel bij een getypte artiest of titel? Tik op <em>Toch goed</em> of <em>Toch fout</em>.</p>
      <h2 class="room-h">Tussenstand</h2>
      ${standingsHtml(sv)}`;
  }

  function ownCard(hv) {
    const g = hv.game;
    if (g.kind === 'disco') {
      const d = g.disco;
      // the joker: switched on here, or the chip already lies on another colour
      const right = hv.phase === 'revealed' && g.reveal?.mine?.correct && !d.waitingForHost;
      const onJoker = right && Number.isInteger(d.choice) && g.mine.card[d.choice] !== d.cat;
      const jokerOn = right && (d.jokerSquares || []).length > 0 && (ownJoker === g.round || onJoker);
      // a "troostvakje" (for "weet ik niet"): every open square, no joker involved
      const gift = hv.phase === 'revealed' && !!d.gift;
      const choosing = (right || gift) && (d.choosable.length > 0 || jokerOn);
      const keep = right && d.canKeep
        ? '<button type="button" class="btn btn-small btn-ghost" data-action="host-joker-keep" data-testid="disco-joker-keep">Joker bewaren</button>' : '';
      const toggle = right && (d.jokerSquares || []).length > 0 && !g.mine.bingo
        ? `<p class="host-joker"><button type="button" class="btn btn-small btn-ghost" data-action="host-joker" data-testid="host-joker-toggle" data-on="${jokerOn}" aria-pressed="${jokerOn}">🃏 ${onJoker ? 'Joker terug' : jokerOn ? 'Joker uit' : 'Zet joker in'}</button>${keep}
          <small class="muted">${onJoker ? 'Je joker is weg zodra de volgende ronde begint; verplaats je fiche terug om hem te houden.' : 'Met je joker mag je fiche op elke kleur.'}</small></p>` : '';
      return `${toggle}${discoCardHtml(g.mine, { mode: choosing ? 'choose' : 'show', choosable: d.choosable, joker: jokerOn ? d.jokerSquares : [], jokerChips: onJoker ? [d.choice] : [], choice: d.choice, cat: gift ? null : d.cat, testid: 'host-disco-card', name: hv.you?.name })}${cardStatsHtml(g.mine, d.win)}`;
    }
    if (g.kind === 'bingo') return viewBingoCard(hv, { highlight: g.reveal?.mine && !g.reveal.mine.none && !g.reveal.mine.pass ? g.reveal.mine.index : null });
    return `<details class="final-tl"><summary>Jouw tijdlijn · ${g.mine.timeline.length} van ${g.goal}</summary>${viewTimeline(g.mine.timeline)}</details>`;
  }

  function nextCta() {
    const g = session.room.game;
    if (g.kind === 'quiz') {
      const last = spectator()?.game?.quiz?.reveal?.last;
      return `<div class="sticky-cta">
      <button class="btn btn-primary btn-xl" type="button" data-action="next" data-testid="room-next">${last ? `${icons.trophy}<span>Naar het podium</span>` : `${icons.music}<span>Volgende vraag</span>`}</button>
    </div>`;
    }
    const win = g.roundWinners.length > 0;
    return `<div class="sticky-cta">
      <button class="btn btn-primary btn-xl" type="button" data-action="next" data-testid="room-next">${win ? `${icons.trophy}<span>Naar de uitslag</span>` : left(g) ? `${icons.music}<span>Volgend nummer</span>` : `${icons.trophy}<span>Nummers op: naar de uitslag</span>`}</button>
    </div>`;
  }

  function wonHtml(sv) {
    const quiz = sv.game.kind === 'quiz';
    const hv = session.hostView();
    return `${confettiHtml()}
      ${quiz ? quizPodiumHtml(sv) : sv.game.kind === 'disco' ? `${winnerHtml(sv)}
      ${stagesHtml(sv.game.disco, { testid: 'host-stages' })}
      ${sv.game.disco?.awards?.length ? `<section class="host-awards" data-testid="host-awards-box"><h2 class="room-h">Prijzen</h2>${awardsListHtml(sv.game.disco.awards, { testid: 'host-awards', itemTestid: 'host-award', cls: 'is-host' })}</section>` : ''}
      ${discoProgressHtml(sv)}
      ${hv?.game?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw kaart, ${esc(hv.you.name)}</h2>${ownCard(hv)}</section>` : ''}` : `${winnerHtml(sv)}
      ${standingsHtml(sv)}`}`;
  }

  function wonCta(sv) {
    return `<div class="sticky-cta host-won-cta">
      <button class="btn btn-primary btn-xl" type="button" data-action="again" data-testid="room-again">${icons.restart}<span>${sv.game.kind === 'quiz' ? 'Nog een quiz' : 'Nog een potje'}</span></button>
      <button class="btn btn-ghost" type="button" data-action="lobby" data-testid="room-to-lobby">${icons.users}<span>${sv.game.kind === 'disco' && session.hostView()?.game?.mine ? 'Naar de lobby' : 'Ander spel kiezen'}</span></button>
    </div>`;
  }

  /**
   * The next round, from a tap or a thrown disco ball: called inside that gesture (audio).
   * False = not started (the "nog geen fiche" question came first, or it failed).
   */
  function nextRound({ ask = true } = {}) {
    let started = false;
    const go = () => {
      flushRemoval();
      startedHere = true;
      player.unlock();
      guard(() => { session.next(); started = true; });
      window.scrollTo(0, 0);
    };
    if (inDisco() && ask) goOnChecked(go); else go();
    return started;
  }

  // Discobingo: throwing the disco ball instead of tapping "Draai de discobal"
  const swipe = createSwipeSpin({
    root,
    // the button says what may happen; everything that keeps a tap off keeps a swipe off too
    canStart: () => !!session?.room && inDisco() && session.room.phase === 'revealed' && leads()
      && !locked && !menuOpen && !sheetOpen && !confirming && !dockGuard.locked() && !playScreen.busy
      && !!root.querySelector('[data-testid="room-next"][data-state="spin"]'),
    round: () => session?.room?.game?.round,
    categories: () => catsOf(spectator()?.game?.disco?.cats),
    stage: () => (playScreen.on ? playScreen.stage : stage),
    onStart: () => nextRound(),
  });

  // ---------- events ----------
  function guard(fn) {
    try { fn(); } catch (e) { toast(e.message, { kind: 'warn' }); }
  }

  function onClick(e) {
    if (lobby.onClick(e)) return;
    if (playScreen.on && playScreen.onClick(e, { closeMenu: () => closeMenu({ focus: false }) })) return;
    const pick = e.target.closest('[data-action="quiz-pick"]');
    if (pick && root.contains(pick)) {
      const g = session.room?.game;
      if (!pick.disabled && g?.kind === 'quiz') {
        quizSending = g.round;
        guard(() => session.answer({ choice: Number(pick.dataset.choice) }));
        vibrate(20);
        draw();
      }
      return;
    }
    const sq = e.target.closest('[data-action="disco-stamp"]');
    if (sq && root.contains(sq)) {
      const hv = withLate(session.hostView()); // a chip from an earlier round may be laid during the next
      if (hv?.phase === 'revealed' && hv.game?.disco && Number(sq.dataset.index) !== hv.game.disco.choice) { guard(() => session.stamp(Number(sq.dataset.index), sq.dataset.joker === 'true' ? { joker: true } : undefined)); vibrate(25); }
      return;
    }
    if (session.room?.phase === 'answering' && inDisco() && e.target.closest('[data-testid="host-own"]')) { if (dctl.onClick(e)) return; } else if (session.room?.phase === 'answering' && session.room.game?.kind !== 'quiz' && e.target.closest('[data-testid="host-own"]') && ctl.onClick(e)) return;
    const a = e.target.closest('[data-action]');
    if (!a || !root.contains(a)) return;
    const act = a.dataset.action;
    if (act.startsWith('pv-')) return; // the hidden player handles these
    switch (act) {
      case 'progress-toggle': progressOpen = !a.parentElement.open; break;
      case 'share': sheetOpen = true; draw(); break;
      case 'menu': openMenu(); break;
      case 'menu-close':
        if (a.classList.contains('sheet-backdrop') && e.target !== a) return;
        closeMenu(); break;
      case 'menu-share':
        closeMenu({ focus: false });
        sheetOpen = true; draw();
        root.querySelector('[data-testid="join-sheet-close"]')?.focus({ preventScroll: true });
        break;
      case 'lock': lockScreen(); break;
      case 'stop': closeMenu(); stopGame(); break;
      case 'undo': takeBack(a.dataset.offer); break;
      case 'avatar-open': avatarOpen = true; draw(); break;
      case 'avatar-close': avatarOpen = false; draw(); break;
      case 'avatar-pick':
        avatarOpen = false;
        if (!session.setAvatar?.(a.dataset.avatar)) toast('Dat lukte niet. Probeer het zo nog eens.', { kind: 'warn' });
        draw();
        break;
      case 'host-joker': {
        const hv = withLate(session.hostView());
        const g = hv?.game;
        if (g?.disco && hv.phase === 'revealed') {
          if (Number.isInteger(g.disco.choice) && g.mine.card[g.disco.choice] !== g.disco.cat) { guard(() => session.stamp(null)); ownJoker = null; } else ownJoker = ownJoker === g.round ? null : g.round;
          keys.own = null;
          draw();
        }
        break;
      }
      case 'host-joker-keep': guard(() => session.keepJoker()); vibrate(15); break;
      case 'disco-wait-go': goOnNow(); break;
      // playing along: no dialog, the strip offers both ways on
      case 'hp-go-now': nextRound({ ask: false }); break;
      case 'hp-wait': {
        const round = session.room.game.round;
        waiting = { go: () => nextRound({ ask: false }), kind: 'next', round, until: 0, timer: 0 };
        startedHere = true;
        player.unlock(); // inside the tap: the next song may start by itself
        draw();
        break;
      }
      case 'disco-wait-stop': stopWaiting(); draw(); break;
      case 'sheet-close':
        if (a.classList.contains('sheet-backdrop') && e.target !== a) return;
        sheetOpen = false; draw(); break;
      case 'goal-minus':
      case 'goal-plus':
        guard(() => session.setSettings({ goal: session.room.settings.goal + (act === 'goal-plus' ? 1 : -1) }));
        break;
      case 'start':
      case 'again':
        flushRemoval();
        startedHere = true;
        player.unlock();
        refreshDeck(); // the songs checked up to this moment play along
        guard(() => (viaServer ? session.start(cards, { mix: session.room?.settings.music === 'mix', play: playSource() }) : session.start(cards)));
        window.scrollTo(0, 0);
        break;
      case 'reveal': {
        const sv = spectator();
        // not everybody is ready: the answer stays hidden until a second tap
        if (!everyoneReady(sv) && !armed) {
          const round = session.room.game.round;
          armed = { round, until: Date.now() + ARM_MS, timer: setTimeout(() => { armed = null; draw(); }, ARM_MS) };
          dockGuard.lock(ARM_SETTLE_MS); // a double tap does not count
          vibrate(15);
          draw();
          break;
        }
        disarm();
        flushRemoval();
        discoPlayFor = null; // revealed before the ball landed: the delayed start is off
        guard(() => session.reveal());
        vibrate(30);
        window.scrollTo(0, 0);
        break;
      }
      case 'override': guard(() => session.override(a.dataset.id)); break;
      case 'disco-judge': guard(() => session.judge(a.dataset.id, a.dataset.ok === '1')); vibrate(20); break;
      case 'disco-doubts': {
        const el = root.querySelector('#disco-doubts');
        if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus({ preventScroll: true }); el.classList.remove('is-called'); void el.offsetWidth; el.classList.add('is-called'); }
        break;
      }
      case 'next': nextRound(); break;
      case 'disco-hold': guard(() => session.hold()); break;
      case 'disco-continue': {
        const win = a.dataset.win;
        goOnChecked(() => { flushRemoval(); startedHere = true; player.unlock(); guard(() => session.goOn(win)); window.scrollTo(0, 0); }, 'continue');
        break;
      }
      case 'disco-finish': goOnChecked(() => { flushRemoval(); guard(() => session.finish()); }, 'finish'); break;
      case 'lobby': stopGame(); break;
      case 'remove': removeLater(a.dataset.id, a.dataset.name); break;
      case 'retry': session.retry(); break;
      case 'share-join': shareJoin(); break;
      case 'copy-screen':
        copyText(screenLink(session.code)).then((ok) => toast(ok ? 'Link van het grote scherm gekopieerd.' : 'Kopiëren lukte niet.', { kind: ok ? 'info' : 'warn' }));
        break;
      case 'copy-diag':
        session.copyDiag?.().then((ok) => toast(ok ? 'Diagnose gekopieerd. Plak hem in een bericht.' : 'Kopiëren lukte niet.', { kind: ok ? 'info' : 'warn' }));
        break;
      case 'reclaim': guard(() => session.reclaim()); break;
      case 'music-other': {
        // the hub in pick mode; this phone stays in the room meanwhile (the session is parked)
        const code = session.room?.code || session.code;
        if (!code || !setPick({ kind: 'room', code, back: '#/spelleider' })) { navigate('#/playlists'); break; }
        parking = true;
        navigate('#/playlists');
        break;
      }
      case 'mix-share': ms?.share(); break;
      case 'mix-withdraw': ms?.withdraw(); break;
      default:
    }
  }

  function onChange(e) {
    const t = e.target;
    if (onMixChange(ms, e)) { draw(); return; }
    if (t.name === 'music') guard(() => session.setSettings({ music: t.value === 'mix' ? 'mix' : 'deck' }));
    else if (t.name === 'game') guard(() => session.setSettings({ game: t.value }));
    else if (t.name === 'size') guard(() => session.setSettings({ size: Number(t.value) }));
    else if (t.name === 'qcount') guard(() => session.setSettings({ questions: Number(t.value) }));
    else if (t.name === 'qtype') guard(() => session.setSettings({ qtype: t.value }));
    else if (t.name === 'qtime') guard(() => session.setSettings({ think: Number(t.value) }));
    else if (t.name === 'win') guard(() => session.setSettings({ win: t.value }));
    else if (t.name === 'dcat') toggleCat(t.value, !!t.checked);
    else if (t.name === 'autoReveal') guard(() => session.setSettings({ autoReveal: !!t.checked }));
    else if (t.name === 'autoPlay') {
      // the tap that switches it on also unlocks the audio for the rounds the server starts
      if (t.checked) player.unlock();
      guard(() => session.setSettings({ autoPlay: !!t.checked }));
    }
  }

  function onSubmit(e) {
    if (!e.target.matches('.host-setup')) return;
    e.preventDefault();
    const f = e.target;
    const plays = f.plays.checked;
    const nm = f.name.value.trim();
    if (plays && !nm) { toast('Vul je naam in, of speel niet mee.', { kind: 'warn' }); f.name.focus(); return; }
    if (nm) store.set(HOST_NAME_KEY, nm);
    store.set(HOST_PLAYS_KEY, plays);
    // via the server: the first room with this version starts on Discobingo, once (also for
    // somebody who hosted Bingo before); after that the stored choice wins as usual
    if (viaServer && !store.get(DISCO_DEFAULT_KEY, false)) {
      const st = store.get(SETTINGS_KEY, {}) || {};
      store.set(SETTINGS_KEY, { ...st, game: PREFERRED_GAME });
      store.set(DISCO_DEFAULT_KEY, true);
    }
    player.unlock();
    session.create({ hostPlays: plays, hostName: nm });
  }

  function onKey(e) {
    // Escape closes the menu; Tab stays inside the menu or the locked screen
    if (locked || menuOpen) {
      const box = root.querySelector(locked ? '[data-testid="host-locked"]' : '.host-menu');
      if (e.key === 'Escape' && !locked) closeMenu();
      else if (e.key === 'Tab' && box) {
        const all = [...box.querySelectorAll('button:not(:disabled), a[href]')];
        const at = all.indexOf(document.activeElement);
        e.preventDefault();
        all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      }
      return;
    }
    if (!avatarOpen && lobby.onKey(e)) return;
    if (e.key === 'Escape' && sheetOpen) { sheetOpen = false; draw(); }
    if (e.key === 'Escape' && avatarOpen) { avatarOpen = false; draw(); }
    if (playScreen.on) { playScreen.onKeyDown(e); return; }
    if (inDisco()) dctl.onKeyDown(e); else ctl.onKeyDown(e);
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  const onInput = (e) => (playScreen.on ? playScreen.onInput(e) : inDisco() ? dctl.onInput(e) : ctl.onInput(e));
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKey);
  const onBodyKey = (e) => { if ((menuOpen || locked || lobby.current) && !root.contains(e.target)) onKey(e); };
  document.addEventListener('keydown', onBodyKey);
  // back on this tab: a finger on its way may still land
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    dockGuard.lock(SETTLE_VISIBLE_MS);
    rowsGuard.lock(SETTLE_VISIBLE_MS);
    draw();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pagehide', flushRemoval);
  const offMixPanel = bindMixPanel(root, () => ms); // "Kies een playlist" (room-mix.js)

  const releaseAwake = keepAwake(); // the host plays the music: keep the screen (and the connection) alive
  if (!resumed && (viaServer ? storedServerHost() : storedRoom())) session.resume();
  draw();
  // back from the hub with a new choice: the room plays "Jouw muziek" (the list just chosen)
  if (picked) {
    const applyPick = () => {
      if (!picked || !session?.room || session.room.phase !== 'lobby') return false;
      if (picked === session.room.code && session.room.settings?.music === 'mix') guard(() => session.setSettings({ music: 'deck' }));
      picked = null;
      return true;
    };
    if (!applyPick()) { const offPick = session.subscribe(() => { if (applyPick()) offPick?.(); }); }
  }
  // the connection steps count seconds while something is busy
  const ticker = viaServer ? setInterval(() => { if (session && (session.connecting || diagVisible(session.diag, session.status))) draw(); }, 1000) : 0;
  // the quiz clock runs on screen between server messages; when it runs out the buttons close
  const quizTicker = setInterval(() => {
    if (session?.room) tickUndoBar(root, removal ? Date.now() : serverNow());
    // Discobingo's countdown to the automatic reveal moves on between server messages
    if (session && inDisco() && (session.room.phase === 'answering' || session.room.phase === 'revealed')) tickAutoTimers(root, serverNow());
    if (!session || !inQuiz() || session.room.phase !== 'answering') return;
    reportPlaying();
    if (tickQuizClocks(root, serverNow())) draw();
  }, 250);
  const offPlayer = player.subscribe(() => { if (session && inQuiz()) reportPlaying(); });

  // the year check goes on in the lobby: newly checked songs join the deck (and the count)
  const offPlaylists = playlists.subscribe(() => {
    if (!session || ROUND_PHASES.has(currentView())) return;
    refreshDeck();
    draw();
  });
  if (deck?.kind === 'playlist') enrich.prioritise(deck.id);

  window.__ttHost = { get session() { return session; }, get cards() { return cards; } };
  const alerts = createHostAlerts({ root, getSession: () => session }); // "opvallende activiteit"

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('input', onInput);
    root.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', onBodyKey);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pagehide', flushRemoval);
    flushRemoval(); // leaving the screen: "Toch niet" is gone, so it happens now
    alerts.destroy();
    hold.destroy();
    stopWaiting();
    dockGuard.destroy();
    rowsGuard.destroy();
    disarm();
    clearTimeout(undoTimer);
    clearTimeout(undoSent?.timer);
    offMixPanel();
    releaseAwake();
    clearInterval(ticker);
    clearInterval(quizTicker);
    offPlayer();
    offPlaylists();
    offReact?.();
    hostFloats.destroy();
    document.body.classList.remove('tt-quiz', 'tt-disco', 'tt-host', 'tt-host-play', 'tt-host-end');
    swipe.destroy();
    lobby.destroy();
    playScreen.destroy();
    stage?.destroy();
    if (unmountPv) unmountPv();
    music?.destroy(); // the user's Spotify volume back, the fragment at full volume
    music = null;
    unsub?.();
    ms?.destroy();
    if (parking && session) parkSession(session);
    else session.destroy();
    session = null;
    unsub = null;
    player.stop();
  };
}
