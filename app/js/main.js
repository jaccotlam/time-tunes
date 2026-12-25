// App bootstrap: hash router, service worker, install prompt.
import { loadDeck } from './deck.js';
import * as player from './player.js';
import { esc, icons } from './ui.js';
import * as startScreen from './screens/start.js';
import * as scanScreen from './screens/scan.js';
import * as cardScreen from './screens/card.js';
import * as gameScreen from './screens/game.js';
import * as printScreen from './screens/print.js';
import * as rulesScreen from './screens/rules.js';
import * as bingoScreen from './screens/bingo.js';
import * as settingsScreen from './screens/settings.js';
import * as spotifyShareScreen from './screens/spotify-share.js';
import * as spotify from './spotify.js';
import * as playlistsScreen from './screens/playlists.js';
import * as playlistScreen from './screens/playlist.js';
import * as roomHostScreen from './screens/room-host.js';
import * as roomPlayerScreen from './screens/room-player.js';
import * as roomScreenScreen from './screens/room-screen.js';
import * as accountScreen from './screens/account.js';
import * as myRoomsScreen from './screens/my-rooms.js';
import { initAccount } from './screens/account-bits.js';
import * as enrich from './enrich.js';
import { startUsage } from './usage.js';

/**
 * Screens where a round is played: the background work (enrich.js) waits meanwhile. The
 * spelleider screen (room-host) is not in it: it pauses the work itself, only while a round is
 * in progress, so the year check goes on while the room waits in the lobby.
 */
const PLAY_SCREENS = new Set(['game', 'bingo', 'card', 'scan', 'room-player', 'room-screen']);

/** The maker's page: its code (and stylesheet) is only loaded when somebody goes there. */
const beheerScreen = {
  name: 'beheer',
  render(root, ctx) {
    let off = null;
    let gone = false;
    root.innerHTML = '';
    import('./screens/beheer.js').then((m) => { if (!gone) off = m.render(root, ctx); }).catch(() => {
      if (!gone) root.innerHTML = '<p class="boot">Deze pagina kon niet worden geladen. Controleer je internet en ververs.</p>';
    });
    return () => { gone = true; off?.(); };
  },
};

const routes = [
  { re: /^#?\/?$/, screen: startScreen, needsDeck: false },
  { re: /^#\/scan\/?$/, screen: scanScreen, needsDeck: true },
  { re: /^#\/c\/(~?[0-9A-Za-z]+)\/?$/, screen: cardScreen, needsDeck: true },
  { re: /^#\/spel\/?$/, screen: gameScreen, needsDeck: true },
  { re: /^#\/print(?:\/([A-Za-z0-9_-]+))?\/?$/, screen: printScreen, needsDeck: true },
  { re: /^#\/regels\/?$/, screen: rulesScreen, needsDeck: false },
  { re: /^#\/beheer\/?$/, screen: beheerScreen, needsDeck: false },
  { re: /^#\/bingo\/?$/, screen: bingoScreen, needsDeck: true },
  { re: /^#\/instellingen(?:\/(spotify))?\/?$/, screen: settingsScreen, needsDeck: false },
  { re: /^#\/spotify-delen\/.*$/, screen: spotifyShareScreen, needsDeck: false },
  { re: /^#\/playlists\/?$/, screen: playlistsScreen, needsDeck: false },
  { re: /^#\/playlists\/([A-Za-z0-9_-]+)\/?$/, screen: playlistScreen, needsDeck: false },
  { re: /^#\/pl\/(.+)$/, screen: playlistsScreen, needsDeck: false },
  { re: /^#\/spelleider\/?$/, screen: roomHostScreen, needsDeck: true },
  { re: /^#\/kamer(?:\/([A-Za-z]{4}))?\/?$/, screen: roomPlayerScreen, needsDeck: false },
  // the big screen (tv / laptop) of a room: display only; #/scherm alone asks for the code
  { re: /^#\/scherm(?:\/([A-Za-z0-9]{1,8}))?\/?$/, screen: roomScreenScreen, needsDeck: false },
  // accounts: log in / make an account / recover; the overview when logged in
  { re: /^#\/account(?:\/(nieuw|vergeten))?\/?$/, screen: accountScreen, needsDeck: false },
  // Mijn kamers: the list, Klaarzetten (nieuw), and per room Deel / Bewerk
  { re: /^#\/account\/kamers(?:\/(nieuw|[A-Za-z]{4})(?:\/(deel|bewerk))?)?\/?$/, screen: myRoomsScreen, needsDeck: false },
];

const root = document.getElementById('app');
let cleanup = null;
let renderSeq = 0;

export const install = { prompt: null, listeners: new Set() };
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  install.prompt = e;
  install.listeners.forEach((fn) => fn());
});

export function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

async function route() {
  const seq = ++renderSeq;
  const hash = location.hash || '#/';
  const match = routes.map((r) => ({ r, m: hash.match(r.re) })).find((x) => x.m);
  if (typeof cleanup === 'function') {
    try { cleanup(); } catch (e) { console.error(e); }
  }
  cleanup = null;
  if (!match) { navigate('#/'); return; }

  let deck = null;
  if (match.r.needsDeck) {
    try {
      deck = await loadDeck();
    } catch {
      if (seq !== renderSeq) return;
      renderDeckError();
      return;
    }
    if (seq !== renderSeq) return;
  } else {
    loadDeck().catch(() => {});
  }
  root.dataset.route = match.r.screen.name;
  if (PLAY_SCREENS.has(match.r.screen.name)) enrich.pause('game');
  else enrich.resume('game');
  document.body.dataset.route = match.r.screen.name;
  window.scrollTo(0, 0);
  cleanup = match.r.screen.render(root, { deck, params: match.m.slice(1), navigate, install });
  const h = root.querySelector('h1, h2');
  if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
}

function renderDeckError() {
  root.innerHTML = `<section class="screen screen-center" data-testid="screen-deck-error">
    <div class="panel">
      <h1>Kaarten niet geladen</h1>
      <p>Het kaartendeck kon niet worden geladen. Controleer je internetverbinding en probeer het opnieuw.</p>
      <div class="stack">
        <button class="btn btn-primary" data-testid="deck-retry" id="retry">${icons.restart}<span>Opnieuw proberen</span></button>
        <a class="btn btn-ghost" href="#/">${icons.home}<span>Naar start</span></a>
      </div>
    </div>
  </section>`;
  root.querySelector('#retry').addEventListener('click', () => route());
}

// iOS: unlock audio inside the first real user gesture.
const unlockOnce = () => {
  player.unlock();
  window.removeEventListener('pointerdown', unlockOnce, true);
  window.removeEventListener('keydown', unlockOnce, true);
};
window.addEventListener('pointerdown', unlockOnce, true);
window.addEventListener('keydown', unlockOnce, true);

// Back from the Spotify login (?code=..&state=..): cleans the URL before routing.
spotify.handleRedirect();

// Logged in on this device: fetch the account and keep saving changes, in the background (the
// app does not wait for it; offline this simply fails and is retried). Before the first route,
// so its listener hears a revoked session before any screen does.
initAccount();

window.addEventListener('hashchange', route);
route();

// "Anoniem gebruik meetellen": after the first screen, never waited for.
startUsage();

// Years and fragments for the stored playlists, in the background for as long as the app is
// open (paused during a round, and while a song plays).
enrich.start();
// A browser that was closed in the middle of a volume fade left Spotify quiet. fade.js keeps a
// marker for that case; put the user's own volume back once at the next start. Without a marker
// this does nothing (no request to Spotify).
if (spotify.isConnected()) {
  import('./fade.js')
    .then((f) => f.recoverSpotifyVolume({ info: spotify.volumeInfo, setVolume: spotify.setVolume }))
    .catch(() => { /* never in the way of starting the app */ });
}
player.subscribe((s) => {
  if (s.status === 'playing' || s.status === 'loading') enrich.pause('audio');
  else enrich.resume('audio');
});

// Service worker: network-first app shell, so updates always win when online.
if ('serviceWorker' in navigator && window.isSecureContext && !/[?&]nosw\b/.test(location.search)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      if (reg && reg.update) reg.update().catch(() => {});
    }).catch((err) => console.warn('Service worker niet geregistreerd:', err));
  });
}

window.addEventListener('offline', () => document.body.classList.add('is-offline'));
window.addEventListener('online', () => document.body.classList.remove('is-offline'));
if (navigator.onLine === false) document.body.classList.add('is-offline');

// expose for debugging / e2e
window.__tt = { navigate, player, esc, spotify, enrich };
