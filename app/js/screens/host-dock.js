// The spelleider's phone: the pieces that keep a tap by accident harmless (the tap guard, the
// press-and-hold button, the "Terug" bar) and the menu and screen lock. room-host.js holds the
// state and decides; this file builds the HTML and handles the gestures.
import { icons, esc, vibrate } from '../ui.js';

export const HOLD_MS = 900;
/** How long "Houd ingedrukt" or "Tik nog eens om te bevestigen" stays. */
const HINT_MS = 2000;
const CONFIRM_MS = 4000;

const ico = (body) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
const dockIcons = {
  menu: ico('<circle cx="5" cy="12" r="2.1" fill="currentColor"/><circle cx="12" cy="12" r="2.1" fill="currentColor"/><circle cx="19" cy="12" r="2.1" fill="currentColor"/>'),
  lock: ico('<rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'),
  stop: ico('<rect x="6" y="6" width="12" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2.2"/>'),
  undo: ico('<path d="M9 7L4.5 11.5 9 16M5 11.5h9a5 5 0 0 1 0 10h-2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'),
};
export const menuIcon = dockIcons.menu;

/* ---------- tap guard ---------- */

/**
 * Buttons are off for a moment after what is under the thumb changed. `update(key, ms)` locks
 * when the key differs from the last one (never the first time); `apply(el)` puts the real
 * `disabled` attribute on the buttons in `el`, so a screen reader (and a test) waits too.
 */
export function createTapGuard(redraw) {
  let key = null;
  let until = 0;
  let from = 0;
  let timer = 0;
  let refocus = null; // the focused button that was switched off (keyboard)
  const lock = (ms) => {
    const now = Date.now();
    if (now + ms <= until) return;
    from = now;
    until = now + ms;
    clearTimeout(timer);
    timer = setTimeout(redraw, ms + 10);
  };
  return {
    lock,
    locked: () => Date.now() < until,
    update(next, ms) {
      if (next === key) return;
      const first = key === null;
      key = next;
      if (!first && ms > 0) lock(ms);
    },
    reset() { key = null; until = 0; clearTimeout(timer); },
    apply(el, selector = 'button') {
      if (!el) return;
      const on = Date.now() < until;
      if (el.classList.contains('is-settling') !== on) el.classList.toggle('is-settling', on);
      if (on) {
        // the sweep keeps its place when the region is drawn again meanwhile
        el.style.setProperty('--settle', `${until - from}ms`);
        el.style.setProperty('--settle-delay', `${from - Date.now()}ms`);
      }
      for (const b of el.querySelectorAll(selector)) {
        if (on && !b.disabled) {
          if (b === document.activeElement) refocus = b.dataset.testid;
          b.disabled = true;
          b.dataset.locked = '1';
        } else if (!on && b.dataset.locked) {
          b.disabled = false;
          delete b.dataset.locked;
          if (refocus && b.dataset.testid === refocus) { refocus = null; b.focus({ preventScroll: true }); }
        }
      }
    },
    destroy() { clearTimeout(timer); },
  };
}

/* ---------- press and hold ---------- */

export function holdHtml({ id, label, testid, cls = '', icon = '', ms = HOLD_MS }) {
  return `<button type="button" class="press ${cls}" data-hold="${esc(id)}" data-ms="${ms}" data-testid="${testid}" style="--hold:${ms}ms">
    <span class="press-fill" aria-hidden="true"></span>
    <span class="press-face">${icon}<span class="press-label">${esc(label)}</span><span class="press-hint" role="status"></span></span>
  </button>`;
}

/**
 * The gestures of every [data-hold] button under `root`: a pointer, Enter or space held for
 * data-ms does it; letting go earlier does nothing but say "Houd ingedrukt". A click without a
 * pointer or key (a screen reader) asks once more instead. The state survives a redraw.
 */
export function bindHold(root, onDone) {
  let cur = null; // { id, start, ms, timer, key }
  let hint = null; // { id, text, confirm, timer }
  const find = (id) => root.querySelector(`[data-hold="${id}"]`);

  function apply() {
    for (const b of root.querySelectorAll('[data-hold]')) {
      const holding = cur?.id === b.dataset.hold;
      if (holding !== b.classList.contains('is-holding')) {
        if (holding) b.style.setProperty('--hold-delay', `${cur.start - Date.now()}ms`);
        b.classList.toggle('is-holding', holding);
      }
      const h = !holding && hint?.id === b.dataset.hold ? hint.text : '';
      const el = b.querySelector('.press-hint');
      if (el && el.textContent !== h) el.textContent = h;
      b.classList.toggle('is-hint', !!h);
    }
  }
  function say(id, text, ms, confirm = false) {
    clearTimeout(hint?.timer);
    hint = { id, text, confirm, timer: setTimeout(() => { hint = null; apply(); }, ms) };
    apply();
  }
  function cancel({ tell = false } = {}) {
    if (!cur) return;
    const { id } = cur;
    clearTimeout(cur.timer);
    cur = null;
    if (tell) say(id, 'Houd ingedrukt', HINT_MS); else apply();
  }
  function done(id) {
    clearTimeout(cur?.timer);
    cur = null;
    clearTimeout(hint?.timer);
    hint = null;
    apply();
    vibrate(40);
    onDone(id);
  }
  function start(b, key = null) {
    if (b.disabled) return;
    cancel();
    clearTimeout(hint?.timer);
    hint = null;
    const id = b.dataset.hold;
    const ms = Number(b.dataset.ms) || HOLD_MS;
    cur = { id, ms, key, start: Date.now(), timer: setTimeout(() => done(id), ms) };
    apply();
  }
  const target = (e) => { const b = e.target.closest?.('[data-hold]'); return b && root.contains(b) ? b : null; };

  const onDown = (e) => { const b = target(e); if (b && e.button === 0) start(b); };
  const onUp = () => { if (cur && !cur.key) cancel({ tell: true }); };
  const onCancel = () => { if (cur && !cur.key) cancel(); };
  const onMove = (e) => {
    if (!cur || cur.key) return;
    const r = find(cur.id)?.getBoundingClientRect();
    if (!r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancel();
  };
  const onKeyDown = (e) => {
    const b = target(e);
    if (!b || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); // no click from the key itself
    if (!e.repeat) start(b, e.key);
  };
  const onKeyUp = (e) => {
    if (target(e) && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
    if (cur?.key === e.key) cancel({ tell: true });
  };
  const onClick = (e) => {
    const b = target(e);
    if (!b) return;
    e.preventDefault();
    if (e.detail !== 0) return; // a pointer: handled by holding
    const id = b.dataset.hold;
    if (hint?.confirm && hint.id === id) done(id);
    else say(id, 'Tik nog eens om te bevestigen', CONFIRM_MS, true);
  };
  const onMenu = (e) => { if (target(e)) e.preventDefault(); }; // long press: no context menu

  root.addEventListener('pointerdown', onDown);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('click', onClick);
  root.addEventListener('contextmenu', onMenu);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onCancel);
  return {
    apply,
    cancel,
    destroy() {
      cancel();
      clearTimeout(hint?.timer);
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('click', onClick);
      root.removeEventListener('contextmenu', onMenu);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onCancel);
    },
  };
}

/* ---------- the "Terug" bar ---------- */

/** "Het spel is gestart · Terug naar de lobby" for an undoInfo() of the session. */
export function undoTexts(what, { phase, backTo, round }) {
  switch (what) {
    case 'start': return ['Het spel is gestart', 'Terug naar de lobby'];
    case 'again': return ['Nieuw potje gestart', 'Terug naar de uitslag'];
    case 'next': return [phase === 'won' ? 'Naar de uitslag' : `Ronde ${round} gestart`, 'Terug'];
    case 'continue': return ['Verder gespeeld', 'Terug'];
    case 'finish': return ['Gestopt met dit potje', 'Terug'];
    case 'lobby': return backTo === 'won' ? ['Uitslag gesloten', 'Terug naar de uitslag'] : ['Potje gestopt', 'Terug naar het potje'];
    default: return ['Gedaan', 'Terug'];
  }
}

/** `until` and `ms` in the clock the caller ticks with (tickUndoBar); `id` marks the offer. */
export function undoBarHtml({ text, button, until, ms, now, id, busy = false }) {
  const part = Math.max(0, Math.min(1, (until - now) / ms));
  return `<div class="undo-bar" data-testid="host-undo" data-until="${until}" data-ms="${ms}">
    <p class="undo-text" role="status">${esc(text)}</p>
    <button type="button" class="btn btn-small btn-ghost undo-btn" data-action="undo" data-offer="${esc(id)}" data-testid="host-undo-btn" ${busy ? 'disabled' : ''}>${dockIcons.undo}<span>${esc(button)}</span></button>
    <span class="undo-line" aria-hidden="true"><i style="transform:scaleX(${part.toFixed(3)})"></i></span>
  </div>`;
}

export function tickUndoBar(root, now) {
  for (const el of root.querySelectorAll('.undo-bar')) {
    const part = Math.max(0, Math.min(1, (Number(el.dataset.until) - now) / (Number(el.dataset.ms) || 1)));
    const line = el.querySelector('.undo-line i');
    if (line) line.style.transform = `scaleX(${part.toFixed(3)})`;
  }
}

/* ---------- the menu (⋯) ---------- */

/**
 * `players`: the room's players, or null for none (the lobby keeps its own list). `lock`,
 * `share`, `home`: show that row. `stop`: 'tap' (there is a way back), 'hold' or null.
 * `close`: { label, explain }. `leaving`: the id of a player on the way out.
 */
export function menuHtml({ code, share, lock, players, leaving, stop, home, close, top = '' }) {
  const item = (action, testid, icon, label, sub = '') => `<li><button type="button" class="host-menu-item" data-action="${action}" data-testid="${testid}">${icon}<span><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></button></li>`;
  const stopText = '<span><b>Stop dit potje</b><small>Terug naar de lobby, iedereen blijft in de kamer</small></span>';
  const others = (players || []).map((p, i) => ({ p, i })).filter((x) => !x.p.host);
  return `<div class="sheet-backdrop is-bottom" data-testid="host-menu" data-action="menu-close">
    <div class="sheet host-menu" role="dialog" aria-modal="true" aria-labelledby="host-menu-title">
      <div class="host-menu-head">
        <h2 id="host-menu-title">Kamer ${esc(code)}</h2>
        <button type="button" class="icon-btn" data-action="menu-close" data-testid="host-menu-close" aria-label="Menu sluiten">${icons.close}</button>
      </div>
      ${top}
      <ul class="host-menu-list">
        ${share ? item('menu-share', 'host-menu-share', icons.users, 'Laat iemand meedoen', 'Code en QR-code') : ''}
        ${lock ? item('lock', 'host-lock', dockIcons.lock, 'Schermslot', 'Tikken doet niets tot je ontgrendelt') : ''}
      </ul>
      ${others.length ? `<h3 class="host-menu-h">Spelers</h3><ul class="host-menu-players">${others.map(({ p, i }) => `<li class="${leaving === p.id ? 'is-leaving' : ''}" data-name="${esc(p.name)}">
        <span class="host-menu-name">${esc(p.name)}${p.online ? '' : ' <small>(offline)</small>'}</span>
        <button type="button" class="btn btn-small btn-ghost" data-action="remove" data-id="${esc(p.id)}" data-name="${esc(p.name)}" data-testid="room-remove-${i}" aria-label="Verwijder ${esc(p.name)}" ${leaving === p.id ? 'disabled' : ''}>Verwijder</button>
      </li>`).join('')}</ul>` : ''}
      <ul class="host-menu-list">
        ${stop === 'tap' ? `<li><button type="button" class="host-menu-item" data-action="stop" data-testid="host-stop">${dockIcons.stop}${stopText}</button></li>`
    : stop === 'hold' ? `<li>${holdHtml({ id: 'stop', label: 'Houd ingedrukt: stop dit potje', testid: 'host-stop', cls: 'press-item', icon: dockIcons.stop })}<small class="host-menu-note">Terug naar de lobby, iedereen blijft in de kamer</small></li>` : ''}
        ${home ? `<li><a class="host-menu-item" href="#/" data-testid="back-home">${icons.home}<span><b>Naar het startscherm</b><small>De muziek stopt; je kamer blijft bestaan</small></span></a></li>` : ''}
      </ul>
      <div class="host-menu-danger">
        <p>${esc(close.explain)}</p>
        ${holdHtml({ id: 'close', label: close.label, testid: 'host-close', cls: 'press-danger' })}
      </div>
    </div>
  </div>`;
}

/* ---------- screen lock ---------- */

/** Over everything: the round and how far it is, never the song or an answer. */
export function lockHtml({ round, line, note, needed }) {
  return `<div class="host-locked${needed ? ' is-needed' : ''}" data-testid="host-locked" role="dialog" aria-modal="true" aria-label="Schermslot">
    <div class="host-locked-body">
      <span class="host-locked-ico" aria-hidden="true">${dockIcons.lock}</span>
      ${round ? `<p class="host-locked-round">${esc(round)}</p>` : ''}
      <p class="host-locked-line" data-testid="host-locked-line" role="status">${esc(line)}</p>
      ${note ? `<p class="host-locked-note">${esc(note)}</p>` : ''}
      ${needed ? '<p class="host-locked-need" data-testid="host-locked-need" role="alert">Je bent nodig: ontgrendel</p>' : ''}
    </div>
    ${holdHtml({ id: 'unlock', label: 'Houd ingedrukt om te ontgrendelen', testid: 'host-unlock', cls: 'press-unlock' })}
  </div>`;
}
