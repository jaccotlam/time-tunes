// The spelleider's lobby on one screen (room-host.js): a compact invite strip, the players as
// chips, one row per setting, and the panels (sheets) behind them. The panels are part of the
// lobby skeleton and only shown or hidden, so a server message patches their content without
// closing them or losing their scroll position.
import { icons, esc } from '../ui.js';
import { gameName, qrSvg, connBadge } from './room-ui.js';
import { avatarHtml } from './party-ui.js';
import { winLabel } from './room-disco.js';

/** name of a row / part -> the panel it lives in, and the panel's title. */
const PANELS = {
  uitnodigen: ['uitnodigen', 'Uitnodigen'],
  spelers: ['spelers', 'Spelers'],
  spel: ['opties', 'Welk spel?'],
  categorieen: ['opties', 'Categorieën'],
  win: ['opties', 'Eerste bingo bij'],
  auto: ['opties', 'Vanzelf verder'],
  vragen: ['opties', 'Vragen'],
  kaart: ['opties', 'Kaart'],
  doel: ['opties', 'Doel'],
  muziek: ['muziek', 'Welke muziek?'],
};

const panelHtml = (id, body) => `<div class="hl-panel" data-panel="${id}" data-testid="lobby-panel-${id}" hidden>
  <div class="hl-scrim" data-lobby="close" data-testid="lobby-scrim-${id}"></div>
  <section class="hl-sheet" role="dialog" aria-modal="true" aria-labelledby="hl-title-${id}">
    <header class="hl-head"><h2 id="hl-title-${id}"></h2>
      <button type="button" class="icon-btn" data-lobby="close" data-testid="lobby-panel-close" aria-label="Sluiten">${icons.close}</button></header>
    <div class="hl-body">${body}</div>
  </section>
</div>`;

const region = (name) => `<div data-region="${name}"></div>`;

/** The lobby between the top bar and the dock, and its panels. */
export function lobbyBodyHtml() {
  return `<div class="hl-mid">${region('status')}${region('prep')}
    <div class="hl-cols"><div class="hl-col">${region('strip')}${region('chips')}</div><div class="hl-col">${region('rows')}</div></div>
  </div>
  ${panelHtml('uitnodigen', `${region('join')}${region('prepnote')}`)}
  ${panelHtml('spelers', region('players'))}
  ${panelHtml('opties', region('main'))}
  ${panelHtml('muziek', `${region('music')}${region('mix')}`)}`;
}

/** The connection dot beside the room code (the words are for screen readers). */
export const dotHtml = (status, offline) => (status === 'online'
  ? connBadge(status, `Kamer open${offline ? ` · ${offline} offline` : ''}`) : '');

export function inviteHtml(code, link, screens) {
  return `<button type="button" class="hl-invite" data-lobby="uitnodigen" data-testid="lobby-invite" aria-haspopup="dialog">
    <span class="hl-invite-text"><small>Doe mee met code</small><b aria-label="Kamercode ${esc([...code].join(' '))}">${esc(code)}</b>
      ${screens > 0 ? '<span class="hl-invite-tv"><i aria-hidden="true"></i>Groot scherm verbonden</span>' : '<span>Tik voor link, delen en grote QR</span>'}</span>
    <span class="hl-invite-qr" aria-hidden="true">${qrSvg(link)}</span>
  </button>`;
}

export function chipsHtml(players, { leaving = null } = {}) {
  const n = players.length;
  return `<button type="button" class="hl-players" data-lobby="spelers" data-testid="lobby-players" aria-haspopup="dialog">
    <span class="hl-players-head"><b>${n} ${n === 1 ? 'speler' : 'spelers'}</b><span class="hl-chev" aria-hidden="true">›</span></span>
    ${n ? `<span class="hl-chips">${players.map((p) => `<span class="hl-chip${p.online ? '' : ' is-offline'}${leaving === p.id ? ' is-leaving' : ''}" data-testid="lobby-chip" data-name="${esc(p.name)}" data-online="${p.online}">${avatarHtml(p, { cls: 'hl-av', testid: 'lobby-chip-avatar' })}<span>${esc(p.name)}</span>${p.online ? '' : '<span class="sr-only"> (offline)</span>'}</span>`).join('')}</span>`
    : '<span class="hl-none">Nog niemand: laat iedereen de QR-code scannen.</span>'}
  </button>`;
}

const row = (name, label, value, warn = '') => `<button type="button" class="hl-row" data-lobby="${name}" data-testid="lobby-row-${name}" aria-haspopup="dialog">
  <span class="hl-row-label">${label}</span>
  <span class="hl-row-value"><span>${value}</span>${warn ? `<small data-testid="lobby-warn-${name}">${esc(warn)}</small>` : ''}</span>
  <span class="hl-chev" aria-hidden="true">›</span>
</button>`;

/**
 * The settings as rows. `s`: room settings (with the categories as shown), `music`: { text,
 * warn }, `warn`: { row name: short text } for what needs attention.
 */
export function rowsHtml(s, { music, warn = {} }) {
  const rows = [row('spel', 'Spel', esc(gameName(s.game)), warn.spel)];
  if (s.game === 'disco') {
    rows.push(
      row('categorieen', 'Categorieën', `<span class="hl-dots" aria-hidden="true">${s.cats.map((k) => `<i class="cat-${esc(k)}"></i>`).join('')}</span>${s.cats.length} gekozen`),
      row('win', 'Eerste bingo bij', esc(winLabel(s.win))),
      row('auto', 'Vanzelf verder', s.autoPlay === true ? 'Automodus' : s.autoReveal !== false ? 'Resultaat' : 'Uit'),
    );
  } else if (s.game === 'quiz') {
    const types = { mix: 'Mix', year: 'Jaar', artist: 'Artiest', title: 'Titel' };
    rows.push(row('vragen', 'Vragen', esc(`${s.questions} · ${types[s.qtype] || 'Mix'} · ${s.think} s`), warn.vragen));
  } else if (s.game === 'bingo') rows.push(row('kaart', 'Kaart', `${s.size}×${s.size}`));
  else rows.push(row('doel', 'Doel', `${s.goal} kaarten`));
  rows.push(row('muziek', 'Muziek', esc(music.text), music.warn));
  return `<div class="hl-rows">${rows.join('')}</div>`;
}

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select, summary';
const DRAG_CLOSE_PX = 90;

/** Opening and closing the panels of the lobby in `root`. */
export function createLobbyPanels(root) {
  let current = null; // the open row / part name
  let drag = null;
  const $ = (s) => root.querySelector(s);
  const panelEl = (name) => $(`.hl-panel[data-panel="${PANELS[name]?.[0]}"]`);

  function setInert(on) {
    for (const el of root.querySelectorAll('.screen-room-host > .topbar, .screen-room-host > .hl-mid, .screen-room-host > [data-region="cta"]')) el.inert = on;
  }

  /** After every draw: the open panel stays as it was, everything else is closed. */
  function apply() {
    const el = current && panelEl(current);
    if (!el) { current = null; return; }
    // the setting behind the panel is gone (another game): nothing left to show
    if (PANELS[current][0] === 'opties' && el.querySelector('[data-hl]') && !el.querySelector(`[data-hl~="${current}"]`)) { close(); return; }
    setInert(true);
  }

  function open(name) {
    const el = panelEl(name);
    if (!el) return;
    current = name;
    el.classList.remove('is-closing');
    el.dataset.part = name;
    el.querySelector('h2').textContent = PANELS[name][1];
    el.hidden = false;
    el.querySelector('.hl-sheet').style.transform = '';
    el.querySelector('.hl-body').scrollTop = 0;
    setInert(true);
    el.querySelector('[data-testid="lobby-panel-close"]').focus({ preventScroll: true });
  }

  function close({ focus = true } = {}) {
    if (!current) return;
    const name = current;
    const el = panelEl(name);
    current = null;
    drag = null;
    setInert(false);
    if (!el) return;
    if (reduced()) el.hidden = true;
    else {
      el.classList.add('is-closing');
      setTimeout(() => { if (el.classList.contains('is-closing')) { el.hidden = true; el.classList.remove('is-closing'); } }, 180);
    }
    if (focus) $(`[data-lobby="${name}"]`)?.focus({ preventScroll: true });
  }

  /** True when the tap was for the panels. */
  function onClick(e) {
    const b = e.target.closest('[data-lobby]');
    if (!b || !root.contains(b)) return false;
    if (b.dataset.lobby === 'close') close(); else open(b.dataset.lobby);
    return true;
  }

  /** Escape closes, Tab stays inside. True when handled. */
  function onKey(e) {
    if (!current) return false;
    if (e.key === 'Escape') { e.preventDefault(); close(); return true; }
    if (e.key === 'Tab') {
      const box = $('[data-testid="avatar-sheet"]') || panelEl(current);
      const all = [...box.querySelectorAll(FOCUSABLE)].filter((x) => x.getClientRects().length);
      if (!all.length) return false;
      const at = all.indexOf(document.activeElement);
      const next = at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + all.length) % all.length;
      e.preventDefault();
      all[next].focus();
      return true;
    }
    return false;
  }

  // swipe down: only from the top of the panel's content, and not from the avatar sheet
  function onTouchStart(e) {
    const sheet = e.target.closest?.('.hl-sheet');
    drag = null;
    if (!current || !sheet || e.touches.length !== 1 || e.target.closest('[data-testid="avatar-sheet"], select')) return;
    if (e.target.closest('.hl-body') && sheet.querySelector('.hl-body').scrollTop > 0) return;
    drag = { sheet, x: e.touches[0].clientX, y: e.touches[0].clientY, dy: 0, on: false };
  }
  function onTouchMove(e) {
    if (!drag) return;
    const dy = e.touches[0].clientY - drag.y;
    if (!drag.on) {
      const dx = Math.abs(e.touches[0].clientX - drag.x);
      if (Math.abs(dy) < 10 && dx < 10) return;
      if (dy < 0 || dx > dy) { drag = null; return; }
      drag.on = true;
    }
    drag.dy = Math.max(0, dy);
    if (e.cancelable) e.preventDefault();
    drag.sheet.style.transform = `translateY(${drag.dy}px)`;
  }
  function onTouchEnd() {
    if (!drag) return;
    const { sheet, dy, on } = drag;
    drag = null;
    if (on && dy > DRAG_CLOSE_PX) close();
    else sheet.style.transform = '';
  }
  root.addEventListener('touchstart', onTouchStart, { passive: true });
  root.addEventListener('touchmove', onTouchMove, { passive: false });
  root.addEventListener('touchend', onTouchEnd);
  root.addEventListener('touchcancel', onTouchEnd);

  return {
    get current() { return current; },
    open,
    close,
    apply,
    onClick,
    onKey,
    destroy() {
      current = null;
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', onTouchEnd);
    },
  };
}
