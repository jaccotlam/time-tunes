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
import { icons, esc, toast, vibrate, store } from '../ui.js';
import { playerViewHtml, mountPlayerView } from './playerview.js';
import {
  patch, connBadge, playersHtml, standingsHtml, answerPanelHtml, answerController, myResultHtml, songHtml,
  roundResultsHtml, winnerHtml, confettiHtml, viewBingoCard, viewTimeline, gameName, qrSvg, roomLink, appBase,
  keepAwake, diagHtml, diagKey, diagVisible,
  quizQuestionHtml, quizRevealHtml, quizPodiumHtml, quizLeft, tickQuizClocks,
} from './room-ui.js';
import {
  createDiscoStage, discoLandedAt, discoController, discoAnswerHtml, discoCardHtml, cardStatsHtml, spinWaitHtml,
  discoMyResultHtml, regieHtml, discoProgressHtml, nextButtonHtml, discoLobbyHtml,
  bingoStopHtml, chipSummary, confirmGoOn, autoTimerHtml, tickAutoTimers, stagesHtml, autoPlayHtml,
} from './room-disco.js';
import { createRoundMusic, FADE_OUT_MS } from '../fade.js';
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
const SETTINGS_KEY = 'timetunesr.multiSettings.v1';
/** Set once the lobby has switched to Discobingo for this phone (version 2 default, one time). */
const DISCO_DEFAULT_KEY = 'timetunesr.multiDiscoDefault.v1';
/** A laptop or tv: the big ball keeps turning while the song plays. */
const wide = () => typeof matchMedia === 'function' && matchMedia('(min-width: 900px)').matches;
/** The big screen of a room (tv / laptop): no query string, so a Spotify return (?code=) never travels along. */
const screenLink = (code) => `${appBase()}#/scherm/${code}`;
const tvIcon = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="2.5" y="4.5" width="19" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 20.5h8M12 17v3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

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
  let ms = null; // this phone's own "Doe mijn favorieten erbij" (room server only)
  let msFor = '';
  let avatarOpen = false; // the spelleider who plays along picks an avatar (lobby)
  let ownJoker = null; // round in which the spelleider (playing along) switched the joker on
  // the players' reactions, small and short in a corner of this tab
  const hostFloats = createFloatLayer(document.body, { small: true, max: 5, testid: 'host-reaction' });
  const offReact = session.onReaction?.((r) => hostFloats.push(r));
  const regions = {};
  const keys = {};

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

  function skeleton(vn) {
    if (unmountPv) { unmountPv(); unmountPv = null; }
    stage?.destroy();
    stage = null;
    for (const k of Object.keys(regions)) delete regions[k];
    const r = session.room;
    const code = r?.code || session.code || '';
    // a prepared room (account) is emptied, not ended: the button says so
    const quit = r ? `<button class="btn btn-small btn-ghost" type="button" data-action="close-room" data-testid="host-close">${session.meta?.roomName ? 'Leegmaken' : 'Sluiten'}</button>` : '<span class="topbar-spacer"></span>';
    let body = {
      setup: '<div data-region="main"></div>',
      connecting: '<div data-region="main"></div>',
      lobby: `<div data-region="status"></div><div data-region="prep"></div><div data-region="join"></div><div data-region="players"></div><div data-region="main"></div><div data-region="mix"></div><div data-region="cta"></div>`,
      answering: `<div data-region="status"></div><div data-region="quiz"></div>
        <div class="place-player" data-region="pv">${playerViewHtml({ compact: true })}</div>
        <div data-region="players"></div><div data-region="own"></div><div data-region="mix"></div><div data-region="cta"></div>`,
      revealed: `<div data-region="status"></div><div data-region="main"></div>
        <div class="place-player" data-region="pv">${playerViewHtml({ compact: true })}</div>
        <div data-region="own"></div><div data-region="players"></div><div data-region="mix"></div><div data-region="cta"></div>`,
      won: '<div data-region="status"></div><div data-region="main"></div><div data-region="players"></div><div data-region="mix"></div>',
    }[vn];
    const quiz = r?.game?.kind === 'quiz' && vn !== 'lobby';
    const disco = r?.game?.kind === 'disco' && vn !== 'lobby';
    // Discobingo: on a laptop / tv the ball (and the song after the reveal) on the left, the controls on the right
    const pv = `<div class="place-player" data-region="pv">${playerViewHtml({ compact: true })}</div>`;
    const discoBody = {
      answering: `<div data-region="status"></div>
        <div class="disco-host">
          <div class="disco-host-show"><div class="disco-stage-host" data-region="stage"></div><div data-region="song"></div><div data-region="progress"></div></div>
          <div class="disco-host-ctl">${pv}<div data-region="players"></div><div data-region="own"></div><div data-region="mix"></div><div data-region="cta"></div></div>
        </div>`,
      revealed: `<div data-region="status"></div>
        <div class="disco-host">
          <div class="disco-host-show"><div class="disco-stage-host" data-region="stage"></div><div data-region="song"></div><div data-region="progress"></div></div>
          <div class="disco-host-ctl"><div data-region="main"></div>${pv}<div data-region="own"></div><div data-region="players"></div><div data-region="mix"></div><div data-region="cta"></div></div>
        </div>`,
    }[vn];
    if (disco && discoBody) body = discoBody;
    document.body.classList.toggle('tt-quiz', quiz); // wide screens: the quiz big enough to read from the couch
    document.body.classList.toggle('tt-disco', disco);
    root.innerHTML = `<section class="screen screen-room screen-room-host view-${vn}${quiz ? ' is-quiz' : ''}${disco ? ' is-disco' : ''}" data-testid="screen-room-host" data-view="${vn}" data-code="${esc(code)}">
      <header class="topbar">
        <a class="icon-btn" href="#/" aria-label="Naar start" data-testid="back-home">${icons.home}</a>
        <h1 class="topbar-title">${r || vn === 'connecting' ? `Kamer <span class="room-code-inline" data-testid="room-code">${esc(code)}</span>` : 'Maak een kamer'}</h1>
        ${quit}
      </header>
      ${body}
      <div data-region="sheet"></div>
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
    stage.sync(sv.game.disco, { now: serverNow(), phase: session.room.phase, round: sv.game.round });
    return stage.landed;
  }
  const discoLanded = () => (stage ? stage.landed : serverNow() >= discoLandedAt(spectator()?.game?.disco));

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
    const kind = session.room?.game?.kind || '';
    if (vn !== viewName || kind !== drawnKind) { viewName = vn; drawnKind = kind; skeleton(vn); window.scrollTo(0, 0); }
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
    region('status', JSON.stringify([session.status, r.code, r.phase, r.game?.round, r.game?.kind, serverKey]), () => statusHtml(sv));
    region('join', JSON.stringify([r.code, m?.screens || 0]), () => joinBoxHtml(r.code) + screenBoxHtml(r.code));
    region('prep', JSON.stringify([m?.roomName || '', accountName()]), () => hostLobbyAccountHtml({ roomName: m?.roomName || '' }));
    region('players', JSON.stringify([sv.players, r.phase, avatarOpen, canPickAvatar(), session.hostView?.()?.you?.avatar]), () => playersBlock(sv));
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
      region('main', JSON.stringify([r.settings, shownCats(), r.players.length, mixMeta, leads(), dk]), lobbyHtml);
      region('cta', JSON.stringify([r.players.length, r.settings, leads(), mixMeta, dk]), () => (leads() ? lobbyCta() : ''));
    } else if (vn === 'answering' && kind === 'disco') {
      region('progress', JSON.stringify([sv.game.disco.progress]), () => `<h2 class="room-h">Voortgang</h2>${discoProgressHtml(sv)}`);
      const hv = session.hostView();
      region('own', `${dctl.key()}|${landed}`, () => (hv ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord, ${esc(hv.you.name)}</h2>${landed ? discoAnswerHtml(hv, dctl.local) : spinWaitHtml()}${hv.game?.mine ? discoCardHtml(hv.game.mine, { cat: landed ? hv.game.disco.cat : null, testid: 'host-disco-card', name: hv.you.name }) : ''}</section>` : ''));
      region('cta', JSON.stringify([sv.players, leads(), sv.game.disco.autoAt, sv.game.disco.autoHeld, r.settings.autoPlay, canAutoPlay()]), () => (leads() ? revealCta(sv) : ''));
    } else if (vn === 'answering' && kind === 'quiz') {
      const now = serverNow();
      const q = sv.game.quiz;
      region('quiz', JSON.stringify([sv.game.round, q.options, q.deadline, q.answered, q.playing]), () => quizQuestionHtml(sv, { serverNow: now }));
      const hv = session.hostView();
      const hq = hv?.game?.quiz;
      if (quizSending != null && (hq?.choice != null || hv?.game?.round !== quizSending)) quizSending = null;
      region('own', JSON.stringify([hv?.game?.round, hq?.choice, !!hq?.deadline, quizLeft(hq, now) > 0, !!hv?.game?.mine, quizSending]), () => (hv ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord, ${esc(hv.you.name)}</h2>${quizQuestionHtml(hv, { selectable: true, serverNow: now, sending: quizSending != null, testid: 'quiz-own-question', own: true })}</section>` : ''));
      region('cta', JSON.stringify([sv.players, leads()]), () => (leads() ? revealCta(sv) : ''));
      reportPlaying();
    } else if (vn === 'answering') {
      const hv = session.hostView();
      region('own', `${ctl.key()}`, () => (hv ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord, ${esc(hv.you.name)}</h2>${answerPanelHtml(hv, ctl.choice)}</section>` : ''));
      region('cta', JSON.stringify([sv.players, leads()]), () => (leads() ? revealCta(sv) : ''));
    } else if (vn === 'revealed' && kind === 'quiz') {
      region('main', JSON.stringify([sv.game.quiz, sv.game.round]), () => `${quizRevealHtml(sv, { host: true })}`);
      const hv = session.hostView();
      region('own', JSON.stringify([hv?.game?.quiz?.reveal, hv?.game?.mine]), () => (hv?.game?.quiz?.reveal?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw antwoord</h2>${quizRevealHtml(hv, { onlyMine: true })}</section>` : ''));
      region('cta', JSON.stringify([sv.game.quiz.reveal?.last, leads()]), () => (leads() ? nextCta() : ''));
    } else if (vn === 'revealed' && kind === 'disco') {
      region('song', JSON.stringify([sv.game.reveal?.song]), () => songHtml(sv));
      region('progress', JSON.stringify([sv.game.disco.progress]), () => `<h2 class="room-h">Voortgang</h2>${discoProgressHtml(sv)}`);
      region('main', JSON.stringify([sv.game.reveal, sv.game.disco]), () => `${sv.game.disco.bingo ? `${confettiHtml()}${bingoStopHtml(sv)}` : ''}${stagesHtml(sv.game.disco)}${regieHtml(sv)}`);
      const hv = session.hostView();
      region('own', JSON.stringify([hv?.game?.reveal?.mine, hv?.game?.disco, hv?.game?.mine]), () => (hv?.game?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw ronde, ${esc(hv.you.name)}</h2>${discoMyResultHtml(hv)}${ownCard(hv)}</section>` : ''));
      region('cta', JSON.stringify([sv.game.disco, sv.game.reveal?.roundWinners, left(r.game), leads(), r.settings.autoPlay, canAutoPlay()]), () => (leads() ? nextButtonHtml({ ...sv, settings: r.settings }, { left: left(r.game), now: serverNow(), autoPlay: canAutoPlay() }) : ''));
    } else if (vn === 'revealed') {
      region('main', JSON.stringify([r.game.results, r.game.round, sv.players]), () => revealedHtml(sv));
      const hv = session.hostView();
      region('own', JSON.stringify([hv?.game]), () => (hv?.game?.mine ? `<section class="host-own" data-testid="host-own"><h2 class="room-h">Jouw ronde</h2>${myResultHtml(hv)}${ownCard(hv)}</section>` : ''));
      region('cta', JSON.stringify([r.game.roundWinners, left(r.game), leads()]), () => (leads() ? nextCta() : ''));
    } else if (vn === 'won') {
      region('main', JSON.stringify([r.game.winners, sv.players, leads(), sv.game.quiz?.ranking, sv.game.disco?.progress, session.hostView()?.game?.mine]), () => wonHtml(sv));
    }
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
    const roundInfo = r.game && r.phase !== 'lobby' && r.phase !== 'won' ? `<span class="room-round-chip" data-testid="room-round">${esc(gameName(r.game.kind))}, ronde ${r.game.round}</span>` : '';
    return `<div class="room-bar">
      ${connBadge(session.status, session.status === 'online' ? `Kamer open${offline ? ` · ${offline} offline` : ''}` : undefined)}
      ${roundInfo}
      ${r.phase !== 'lobby' ? `<button class="btn btn-small btn-ghost room-share" type="button" data-action="share" data-testid="room-share">${icons.users}<span>QR</span></button>` : ''}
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
    return `${head}${empty}${n ? playersHtml(sv, { host: true, removable: true }) : ''}${pick}${me && avatarOpen ? avatarSheetHtml(me.avatar) : ''}`;
  }
  const canPickAvatar = () => viaServer && session.room?.phase === 'lobby' && !!session.hostView?.()?.you && !!session.supports?.('party');

  function setupHtml() {
    const last = store.get(HOST_NAME_KEY, '') || '';
    const err = viaServer && session.error ? `<p class="warn" data-testid="host-error" data-code="${esc(session.error.code)}">${esc(session.error.message || 'Dat lukte niet.')}</p>` : '';
    return `<form class="setup host-setup" data-testid="host-setup-form" autocomplete="off">${err}
      <p class="lead">Iedereen speelt op zijn eigen telefoon. Dit toestel is de spelleider: het speelt de muziek (zet het op een speaker) en houdt de stand bij.</p>
      ${hostSetupAccountHtml()}
      <fieldset>
        <legend>Speel je zelf mee?</legend>
        <label class="check-row"><input type="checkbox" name="plays" data-testid="host-plays"><span>Ja, ik speel mee op dit toestel</span></label>
        <input type="text" name="name" maxlength="24" placeholder="Jouw naam" value="${esc(last)}" data-testid="host-name" aria-label="Jouw naam" class="host-name">
        <p class="muted small">Je ziet dan je eigen kaart of tijdlijn onder de knoppen van de spelleider.</p>
      </fieldset>
      <button class="btn btn-primary btn-xl" type="submit" data-testid="host-create">${icons.plus}<span>Maak de kamer</span></button>
      <p class="muted small center">De telefoons verbinden via internet. Iedereen heeft dus verbinding nodig, maar niet hetzelfde wifi.</p>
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
    return `<form class="setup room-settings" data-testid="room-settings" autocomplete="off">
      <fieldset>
        <legend>Welk spel?</legend>
        <div class="size-pick">
          <label class="size-opt room-disco-opt"><input type="radio" name="game" value="disco" ${s.game === 'disco' ? 'checked' : ''} ${viaServer ? '' : 'disabled'} data-testid="room-game-disco">
            <span class="size-box"><b>Discobingo</b><small>de discobal kiest de vraag, jij kiest je vakje op een 5×5-kaart</small></span></label>
          ${opt('bingo', 'Bingo', 'eigen bingokaart, eerst een volle rij')}
          ${opt('timeline', 'Tijdlijn', 'eigen tijdlijn, eerst het doel')}
          <label class="size-opt room-quiz-opt"><input type="radio" name="game" value="quiz" ${s.game === 'quiz' ? 'checked' : ''} ${viaServer ? '' : 'disabled'} data-testid="room-game-quiz">
            <span class="size-box"><b>Quiz</b><small>vier antwoorden per nummer, snelheid telt</small></span></label>
        </div>
        ${!viaServer ? '<p class="muted small" data-testid="room-quiz-server-only"><span data-testid="room-disco-server-only">Discobingo</span> en de quiz werken alleen via de kamerserver (die beoordeelt de antwoorden en houdt de klok bij), niet bij rechtstreeks verbinden.</p>' : ''}
        ${s.game === 'disco' ? discoLobbyHtml(s, { have: cards.length, mix: viaServer && s.music === 'mix', autoPlay: canAutoPlay() }) : s.game === 'quiz' ? quizSettingsHtml(s) : s.game === 'bingo' ? `<div class="size-pick room-sub">
          ${[[3, '3×3', 'snel potje'], [4, '4×4', 'standaard']].map(([n, t, sub]) => `<label class="size-opt"><input type="radio" name="size" value="${n}" ${s.size === n ? 'checked' : ''} data-testid="room-size-${n}"><span class="size-box"><b>${t}</b><small>${sub}</small></span></label>`).join('')}
        </div>` : `<div class="stepper room-sub">
          <button class="icon-btn" type="button" data-action="goal-minus" aria-label="Minder kaarten" data-testid="room-goal-minus">${icons.minus}</button>
          <output data-testid="room-goal-value"><b>${s.goal}</b> kaarten</output>
          <button class="icon-btn" type="button" data-action="goal-plus" aria-label="Meer kaarten" data-testid="room-goal-plus">${icons.plus}</button>
        </div><p class="muted small">Doel (standaard ${DEFAULT_GOAL}); de startkaart telt mee.</p>`}
      </fieldset>
      ${viaServer ? musicHtml() : ''}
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
    return `<fieldset class="room-music" data-testid="room-music">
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
      </fieldset>`;
  }

  function lobbyCta() {
    const r = session.room;
    const n = r.players.length;
    const isMix = viaServer && r.settings.music === 'mix';
    const serverOnly = r.settings.game === 'quiz' || r.settings.game === 'disco';
    const ok = n >= 1 && (serverOnly && !viaServer ? false
      : isMix ? mixShortage(session.meta?.mix, r.settings, n, playSource()).missing === 0
        : r.settings.game === 'quiz' ? cards.length >= QUIZ_MIN_SONGS
          : r.settings.game === 'disco' ? cards.length >= Math.max(DISCO_MIN_SONGS, n + 2) : cards.length >= n + 2);
    return `<div class="sticky-cta">
      <button class="btn btn-primary btn-xl" type="button" data-action="start" data-testid="room-start" ${ok ? '' : 'disabled'}>${icons.play}<span>${n ? `Start ${esc(gameName(r.settings.game))} (${n} ${n === 1 ? 'speler' : 'spelers'})` : 'Wacht op spelers'}</span></button>
    </div>`;
  }

  function revealCta(sv) {
    const online = sv.players.filter((p) => p.playing && p.online);
    const ready = online.length > 0 && online.every((p) => p.answered);
    const done = online.filter((p) => p.answered).length;
    // Discobingo: everybody answered -> the shared, subtle countdown to the automatic reveal
    const d = sv.game.kind === 'disco' ? sv.game.disco : null;
    const auto = d && Number.isFinite(d.autoAt) ? `<div class="disco-auto-row" data-testid="disco-auto-row">${autoTimerHtml(d, serverNow())}<button class="btn btn-small btn-ghost" type="button" data-action="disco-hold" data-testid="disco-hold">Wacht nog</button></div>` : '';
    const held = d?.autoHeld ? '<p class="muted small disco-auto-held" data-testid="disco-auto-held">Deze ronde onthul je zelf.</p>' : '';
    // Automodus can be switched on and off during the game too
    const autoPlay = d && canAutoPlay() ? autoPlayHtml(session.room.settings, { compact: true }) : '';
    return `<div class="sticky-cta">
      ${auto}${held}
      <button class="btn btn-primary btn-xl room-reveal ${ready ? 'is-ready' : ''}" type="button" data-action="reveal" data-testid="room-reveal" data-ready="${ready}">${icons.eye}<span>${ready ? 'Iedereen is klaar: onthul!' : `Onthul (${done}/${online.length})`}</span></button>
      ${autoPlay}
    </div>`;
  }

  /**
   * Discobingo: going on while online players still have to lay their chip asks first (an
   * in-app dialog naming them); away players and an empty list never ask. Then `go()`.
   */
  function goOnChecked(go) {
    const sv = spectator();
    const waiting = sv?.game?.disco ? chipSummary(sv.game.disco).waiting : [];
    if (!waiting.length) { go(); return; }
    if (confirming) return;
    confirming = true;
    confirmGoOn(waiting, { host: root.querySelector('[data-testid="screen-room-host"]') || root }).then((ok) => {
      confirming = false;
      if (ok && session?.room?.phase === 'revealed') go();
    });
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
            return { ...x, canOverride: !!r && !r.none && !r.pass, doubt: !!r?.doubt, typed: !!r?.typed };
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
      const choosing = right && (d.choosable.length > 0 || jokerOn);
      const toggle = right && (d.jokerSquares || []).length > 0 && !g.mine.bingo
        ? `<p class="host-joker"><button type="button" class="btn btn-small btn-ghost" data-action="host-joker" data-testid="host-joker-toggle" data-on="${jokerOn}" aria-pressed="${jokerOn}">🃏 ${onJoker ? 'Joker terug' : jokerOn ? 'Joker uit' : 'Zet joker in'}</button>
          <small class="muted">${onJoker ? 'Je joker is weg zodra de volgende ronde begint; verplaats je fiche terug om hem te houden.' : 'Met je joker mag je fiche op elke kleur.'}</small></p>` : '';
      return `${toggle}${discoCardHtml(g.mine, { mode: choosing ? 'choose' : 'show', choosable: d.choosable, joker: jokerOn ? d.jokerSquares : [], jokerChips: onJoker ? [d.choice] : [], choice: d.choice, cat: d.cat, testid: 'host-disco-card', name: hv.you?.name })}${cardStatsHtml(g.mine, d.win)}`;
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
      ${standingsHtml(sv)}`}
      ${leads() ? `<div class="stack">
        <button class="btn btn-primary btn-xl" type="button" data-action="again" data-testid="room-again">${icons.restart}<span>${quiz ? 'Nog een quiz' : 'Nog een potje'}</span></button>
        <button class="btn btn-ghost" type="button" data-action="lobby" data-testid="room-to-lobby">${icons.users}<span>Ander spel kiezen</span></button>
      </div>` : ''}`;
  }

  // ---------- events ----------
  function guard(fn) {
    try { fn(); } catch (e) { toast(e.message, { kind: 'warn' }); }
  }

  function onClick(e) {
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
      const hv = session.hostView();
      if (session.room?.phase === 'revealed' && hv?.game?.disco && Number(sq.dataset.index) !== hv.game.disco.choice) { guard(() => session.stamp(Number(sq.dataset.index), sq.dataset.joker === 'true' ? { joker: true } : undefined)); vibrate(25); }
      return;
    }
    if (session.room?.phase === 'answering' && inDisco() && e.target.closest('[data-testid="host-own"]')) { if (dctl.onClick(e)) return; } else if (session.room?.phase === 'answering' && session.room.game?.kind !== 'quiz' && e.target.closest('[data-testid="host-own"]') && ctl.onClick(e)) return;
    const a = e.target.closest('[data-action]');
    if (!a || !root.contains(a)) return;
    const act = a.dataset.action;
    if (act.startsWith('pv-')) return; // the hidden player handles these
    switch (act) {
      case 'share': sheetOpen = true; draw(); break;
      case 'avatar-open': avatarOpen = true; draw(); break;
      case 'avatar-close': avatarOpen = false; draw(); break;
      case 'avatar-pick':
        avatarOpen = false;
        if (!session.setAvatar?.(a.dataset.avatar)) toast('Dat lukte niet. Probeer het zo nog eens.', { kind: 'warn' });
        draw();
        break;
      case 'host-joker': {
        const hv = session.hostView();
        const g = hv?.game;
        if (g?.disco && session.room?.phase === 'revealed') {
          if (Number.isInteger(g.disco.choice) && g.mine.card[g.disco.choice] !== g.disco.cat) { guard(() => session.stamp(null)); ownJoker = null; } else ownJoker = ownJoker === g.round ? null : g.round;
          keys.own = null;
          draw();
        }
        break;
      }
      case 'sheet-close':
        if (a.classList.contains('sheet-backdrop') && e.target !== a) return;
        sheetOpen = false; draw(); break;
      case 'goal-minus':
      case 'goal-plus':
        guard(() => session.setSettings({ goal: session.room.settings.goal + (act === 'goal-plus' ? 1 : -1) }));
        break;
      case 'start':
      case 'again':
        startedHere = true;
        player.unlock();
        refreshDeck(); // the songs checked up to this moment play along
        guard(() => (viaServer ? session.start(cards, { mix: session.room?.settings.music === 'mix', play: playSource() }) : session.start(cards)));
        window.scrollTo(0, 0);
        break;
      case 'reveal':
        discoPlayFor = null; // revealed before the ball landed: the delayed start is off
        guard(() => session.reveal());
        vibrate(30);
        window.scrollTo(0, 0);
        break;
      case 'override': guard(() => session.override(a.dataset.id)); break;
      case 'disco-judge': guard(() => session.judge(a.dataset.id, a.dataset.ok === '1')); vibrate(20); break;
      case 'disco-doubts': {
        const el = root.querySelector('#disco-doubts');
        if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus({ preventScroll: true }); el.classList.remove('is-called'); void el.offsetWidth; el.classList.add('is-called'); }
        break;
      }
      case 'next': {
        const go = () => {
          startedHere = true;
          player.unlock();
          guard(() => session.next());
          window.scrollTo(0, 0);
        };
        if (inDisco()) goOnChecked(go); else go();
        break;
      }
      case 'disco-hold': guard(() => session.hold()); break;
      case 'disco-continue': {
        const win = a.dataset.win;
        goOnChecked(() => { startedHere = true; player.unlock(); guard(() => session.goOn(win)); window.scrollTo(0, 0); });
        break;
      }
      case 'disco-finish': goOnChecked(() => guard(() => session.finish())); break;
      case 'lobby': guard(() => session.toLobby()); break;
      case 'remove':
        if (window.confirm(`${a.dataset.name} uit de kamer verwijderen?`)) guard(() => session.remove(a.dataset.id));
        break;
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
      case 'close-room':
        if (session.meta?.roomName) {
          // a prepared room: the server empties it and keeps it (code, name, settings) for the account
          if (window.confirm('Kamer leegmaken? Iedereen gaat eruit en het spel stopt. De kamer blijft klaarstaan in Mijn kamers, met dezelfde code.')) { player.stop(); loadedFor = null; forgetMixShare(session.code); session.close(); toast('Kamer leeggemaakt. Hij staat nog klaar in Mijn kamers.', { ms: 4000 }); }
        } else if (window.confirm('Kamer sluiten? Het spel stopt voor iedereen.')) { player.stop(); loadedFor = null; forgetMixShare(session.code); session.close(); }
        break;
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
    if (e.key === 'Escape' && sheetOpen) { sheetOpen = false; draw(); }
    if (e.key === 'Escape' && avatarOpen) { avatarOpen = false; draw(); }
    if (inDisco()) dctl.onKeyDown(e); else ctl.onKeyDown(e);
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  const onInput = (e) => (inDisco() ? dctl.onInput(e) : ctl.onInput(e));
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKey);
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
  const quizTicker = viaServer ? setInterval(() => {
    // Discobingo's countdown to the automatic reveal moves on between server messages
    if (session && inDisco() && (session.room.phase === 'answering' || session.room.phase === 'revealed')) tickAutoTimers(root, serverNow());
    if (!session || !inQuiz() || session.room.phase !== 'answering') return;
    reportPlaying();
    if (tickQuizClocks(root, serverNow())) draw();
  }, 250) : 0;
  const offPlayer = player.subscribe(() => { if (session && inQuiz()) reportPlaying(); });

  // the year check goes on in the lobby: newly checked songs join the deck (and the count)
  const offPlaylists = playlists.subscribe(() => {
    if (!session || ROUND_PHASES.has(currentView())) return;
    refreshDeck();
    draw();
  });
  if (deck?.kind === 'playlist') enrich.prioritise(deck.id);

  window.__ttHost = { get session() { return session; }, get cards() { return cards; } };

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('input', onInput);
    root.removeEventListener('keydown', onKey);
    offMixPanel();
    releaseAwake();
    clearInterval(ticker);
    clearInterval(quizTicker);
    offPlayer();
    offPlaylists();
    offReact?.();
    hostFloats.destroy();
    document.body.classList.remove('tt-quiz', 'tt-disco');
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
