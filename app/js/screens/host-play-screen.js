// The DOM side of the spelleider who plays along (room-host.js): a player's screen embedded
// (disco-phone.js or host-phone.js), the panel that is open, play/pause in the bar, the warning when the
// music does not play and the music player inside the menu. Which step it is and what the
// strip shows: host-play.js.
import * as player from '../player.js';
import { createDiscoPhone } from './disco-phone.js';
import { createTablePhone } from './host-phone.js';
import { playerViewHtml, mountPlayerView } from './playerview.js';
import { hostStep, panelHtml, toolsHtml, musicWarningHtml } from './host-play.js';
import { patch, roundResultsHtml, standingsHtml, quizRankingHtml } from './room-ui.js';
import { icons, vibrate } from '../ui.js';
import { menuIcon } from './host-dock.js';

/** The music may take this long to start before the screen says so. */
const MUSIC_GRACE_MS = 3000;
/** An answer on its way that got no reply within this time may be sent again. */
const PENDING_MS = 4000;
/** The viewport lost this much height: the keyboard is open. */
const KEYBOARD_PX = 150;

/** The regie panel of Quiz, Bingo and Tijdlijn: verdicts (Toch goed / Toch fout) and the stand. */
function tableRegieHtml(sv) {
  if (!sv.game.reveal) return '';
  if (sv.game.kind === 'quiz') return `${quizRankingHtml(sv)}<h3 class="room-h">Deze vraag</h3>${roundResultsHtml(sv)}`;
  return `${roundResultsHtml(sv, { host: true })}<p class="muted small">Twijfel bij een getypte artiest of titel? Tik op <em>Toch goed</em> of <em>Toch fout</em>.</p>
    <h3 class="room-h">Tussenstand</h3>${standingsHtml(sv)}`;
}

/**
 * getSession(): the host session; redraw(); onLand(); flick(round): the swipe of the ball;
 * mixHtml(); guard(fn): run an action, a refusal becomes a toast; lockTap(ms): the tap guard;
 * ctl (the answer form of Bingo and Tijdlijn) and sending(): a quiz answer is on its way.
 */
export function createPlayScreen({ root, getSession, redraw, onLand, flick, mixHtml, guard, lockTap, ctl, sending, big = false }) {
  let dp = null;
  let section = null;
  let unmountPv = null;
  let offPlayer = null;
  let panel = null; // 'players' | 'regie'
  let panelFor = '';
  let status = 'idle';
  let quietSince = 0; // the music should play, and does not yet
  let quietTimer = 0;
  let pending = null; // { round, answer, at }
  let tallest = 0;
  let answering = false;
  let disco = true;

  const viewport = () => window.visualViewport?.height || window.innerHeight;
  function typing() {
    if (!section) return;
    tallest = Math.max(tallest, viewport());
    const field = document.activeElement?.matches?.('input[type="text"]') && section.contains(document.activeElement);
    section.classList.toggle('is-typing', !!field && viewport() < tallest - KEYBOARD_PX);
  }
  const onFocus = () => setTimeout(typing, 0);
  window.visualViewport?.addEventListener('resize', typing);
  window.addEventListener('resize', typing);

  const tablePhone = () => createTablePhone({
    getView: () => getSession()?.hostView() || null,
    ctl,
    sending,
    serverNow: () => getSession()?.serverNow?.() ?? Date.now(),
  });
  const discoPhone = () => createDiscoPhone({
    getSession: () => {
      const s = getSession();
      const view = s?.hostView() || null;
      const g = view?.game;
      if (pending && (!g || g.round !== pending.round || g.answer || Date.now() - pending.at > PENDING_MS)) pending = null;
      return s && { view, status: s.status, pending, supports: (f) => s.supports?.(f), keepsSeat: false };
    },
    send: (answer) => {
      const s = getSession();
      const g = s.hostView()?.game;
      // (a second answer replaces the first one: only the first is shown as "on its way")
      if (g && !g.answer) pending = { round: g.round, answer, at: Date.now() };
      guard(() => s.answer(answer));
    },
    stamp: (index, opts) => guard(() => getSession().stamp(index, opts)),
    keepJoker: () => guard(() => getSession().keepJoker()),
    leave: () => {},
    mixHtml,
    serverNow: () => getSession()?.serverNow?.() ?? Date.now(),
    host: { big, flick, onLand, cardTestid: 'host-disco-card' },
  });

  function onPlayer(s) {
    status = s.status;
    const b = section?.querySelector('[data-testid="host-play-toggle"]');
    if (!b) return;
    const trouble = status === 'blocked' || status === 'error';
    b.dataset.status = status;
    b.setAttribute('aria-label', status === 'playing' ? 'Muziek pauzeren' : trouble ? 'De muziek start niet: opnieuw' : 'Muziek afspelen');
  }

  /** The text of the warning, or '' while the music is fine (or not expected). */
  function musicTrouble(landed) {
    const stuck = answering && landed && ['idle', 'ready', 'loading'].includes(status);
    if (!stuck) { quietSince = 0; clearTimeout(quietTimer); quietTimer = 0; }
    else if (!quietSince) { quietSince = Date.now(); quietTimer = setTimeout(redraw, MUSIC_GRACE_MS + 30); }
    if (status === 'blocked') return player.state.error === 'spotify-device' ? 'Geen Spotify-apparaat om op te spelen.' : 'De muziek start niet vanzelf.';
    if (status === 'error') return player.state.error === 'offline' ? 'Geen internet: de muziek kan niet laden.' : 'De muziek start niet.';
    return stuck && Date.now() - quietSince >= MUSIC_GRACE_MS ? 'De muziek speelt nog niet.' : '';
  }

  function closePanel({ focus = false } = {}) {
    if (!panel) return false;
    const was = panel;
    panel = null;
    redraw();
    if (focus) section?.querySelector(`[data-action="hp-panel"][data-panel="${was}"]`)?.focus({ preventScroll: true });
    return true;
  }

  const api = {
    get on() { return !!dp; },
    get landed() { return dp?.stage ? dp.stage.landed : true; },
    get stage() { return dp?.stage || null; },
    /** A panel or a sheet lies over the screen. */
    get busy() { return !!panel || !!dp?.sheet; },

    /** Build the screen in `root` for a game of `kind`. */
    mount(code, kind) {
      api.unmount();
      disco = kind === 'disco';
      dp = disco ? discoPhone() : tablePhone();
      root.innerHTML = dp.html(code, {
        tools: toolsHtml(menuIcon),
        // the strip has its own place; the music player waits out of sight (its Spotify device sheet shows)
        after: `<div data-region="cta" data-testid="host-strip"></div><div data-region="panel"></div><div data-region="sheet"></div>
          <div class="hp-park"><div class="hp-music" data-region="pv">${playerViewHtml({ compact: true })}</div></div>
          <div data-region="menu"></div><div data-region="lock"></div>`,
      });
      section = root.firstElementChild;
      dp.mount(section);
      unmountPv = mountPlayerView(section.querySelector('[data-region="pv"]'));
      offPlayer = player.subscribe((s) => {
        const before = status;
        onPlayer(s);
        if (before !== status) queueMicrotask(() => { if (dp) redraw(); });
      });
      section.addEventListener('focusin', onFocus);
      section.addEventListener('focusout', onFocus);
      tallest = viewport();
    },
    unmount() {
      if (!dp) return;
      offPlayer?.();
      unmountPv?.();
      dp.destroy();
      clearTimeout(quietTimer);
      dp = section = unmountPv = offPlayer = null;
      panel = null;
      quietSince = quietTimer = 0;
      pending = null;
    },

    /** Draw the player's part; returns the banner over it (connection, music). */
    draw() {
      const s = getSession();
      answering = s.room.phase === 'answering';
      dp.draw();
      const sig = `${s.room.phase}|${s.room.game.round}`;
      if (sig !== panelFor) { panel = null; panelFor = sig; }
      const warn = musicTrouble(api.landed);
      section.classList.toggle('has-music-warn', !!warn);
      return `${dp.statusHtml(s.status, null, false)}${warn ? musicWarningHtml(warn) : ''}`;
    },
    step(waiting) {
      const s = getSession();
      return hostStep({ hv: s.hostView(), sv: s.spectatorView(), landed: api.landed, editing: dp.editing, waiting });
    },
    /** The open panel (kept, with its scroll, while the server sends news). */
    drawPanel(el, ctx) {
      const at = el.querySelector('.hp-panel-body')?.scrollTop || 0;
      if (patch(el, panel ? panelHtml(panel, {
        ...ctx, mix: panel === 'mix' ? mixHtml() : null, regie: panel === 'regie' && !disco ? tableRegieHtml(ctx.sv) : '',
      }) : '') && at) {
        const body = el.querySelector('.hp-panel-body');
        if (body) body.scrollTop = at;
      }
    },

    /** The extra rows of the spelleider's menu (the music player moves into the slot). */
    menuTop({ autoPlay = null }) {
      const item = (page, testid, label) => `<li><button type="button" class="host-menu-item" data-action="hp-sheet" data-page="${page}" data-testid="${testid}">${page === 'mix' ? icons.users : page === 'stand' ? icons.trophy : icons.music}<span><b>${label}</b></span></button></li>`;
      return `<div class="hp-menu-music" data-slot="music"></div>
        ${autoPlay == null ? '' : `<label class="host-auto hp-menu-auto"><span>Automodus</span><input type="checkbox" role="switch" name="autoPlay" aria-label="Automodus" ${autoPlay ? 'checked' : ''} data-testid="disco-autoplay"></label>`}
        <ul class="hp-menu-pages">${disco ? `${item('card', 'host-menu-card', 'Mijn kaart')}${item('stand', 'host-menu-stand', 'Stand')}` : ''}${mixHtml() != null ? item('mix', 'host-menu-mix', 'Mix van de groep') : ''}</ul>`;
    },
    /** Before the menu is drawn again: the player out of it; after: back in. */
    parkMusic() { const m = section?.querySelector('.hp-music'); if (m) section.querySelector('.hp-park').appendChild(m); },
    placeMusic() {
      const slot = section?.querySelector('[data-slot="music"]');
      const m = section?.querySelector('.hp-music');
      if (slot && m && m.parentElement !== slot) slot.appendChild(m);
    },

    /** Handled here? (the player's own buttons included) */
    onClick(e, { closeMenu }) {
      const a = e.target.closest('[data-action]');
      if (!a || !section?.contains(a)) return false;
      switch (a.dataset.action) {
        case 'hp-panel':
          panel = a.dataset.panel;
          lockTap(500); // the second tap of a double tap does nothing in the panel
          redraw();
          section.querySelector('[data-testid="host-panel-close"]')?.focus({ preventScroll: true });
          return true;
        case 'hp-panel-close':
          if (a.classList.contains('hp-panel-wrap') && e.target !== a) return false;
          closePanel({ focus: true });
          return true;
        case 'hp-play':
          player.toggle(); // inside the tap (iOS, Spotify)
          return true;
        case 'hp-music-retry':
          player.play();
          vibrate(10);
          return true;
        case 'hp-sheet':
          closeMenu();
          // (Quiz, Bingo and Tijdlijn have only the mix here, in a panel of its own)
          if (disco) dp.openSheet(a.dataset.page);
          else { panel = a.dataset.page; redraw(); }
          return true;
        default: {
          const handled = dp.onClick(e);
          // "Wijzig" and "tik verder" change the step without a word from the server
          if (handled) redraw();
          return handled;
        }
      }
    },
    onInput(e) {
      dp?.onInput(e);
      // another text than the one sent: the strip must drop "Onthul" at once
      if (dp && !disco) redraw();
    },
    onKeyDown(e) {
      if (panel) {
        if (e.key === 'Escape') closePanel({ focus: true });
        else if (e.key === 'Tab') {
          const all = [...section.querySelectorAll('.hp-panel button:not(:disabled)')];
          if (!all.length) return;
          e.preventDefault();
          all[(all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
        }
        return;
      }
      dp?.onKeyDown(e);
    },
    closePanel,
    destroy() {
      api.unmount();
      window.visualViewport?.removeEventListener('resize', typing);
      window.removeEventListener('resize', typing);
    },
  };
  return api;
}
