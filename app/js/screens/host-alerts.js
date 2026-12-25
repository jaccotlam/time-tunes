// "Opvallende activiteit" on the spelleider's phone: the notice after a reveal, the line in
// the ⋯ menu and the overview behind it. The server counts and decides who is due
// (server/watch.mjs; session.watchInfo()). This module stands on its own: it follows the
// session and the page, and draws in its own layer, so room-host.js only creates it.
// Without a room server there is nothing to show.
import { esc, toast, icons } from '../ui.js';

/** The notice's buttons react after this long, so a double tap meant for the screen under it does nothing. */
const SETTLE_MS = 800;
/** Anything that already lies over the screen: the notice waits. */
const BUSY = '[data-testid="host-menu"], [data-testid="host-panel"], [data-testid="host-locked"], [data-testid="disco-confirm"], .sheet-backdrop, .ph-sheet-wrap.is-open, .av-sheet-wrap, .hl-panel';
const RESULT_PHASES = new Set(['revealed', 'won']);

const icon = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5v5.5M12 16.4v.1" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
const times = (n) => `${n} keer`;

function noticeHtml(players) {
  const text = players.map((p) => `<p data-testid="host-alert-line"><b>${esc(p.name)}</b> verliet ${times(p.rounds.length)} de app terwijl het nummer speelde en gaf kort daarna het goede antwoord.</p>`).join('');
  const mutes = players.map((p) => `<button type="button" class="btn btn-ghost" data-ha="mute" data-id="${esc(p.id)}" data-testid="host-alert-mute">Niet meer melden voor ${esc(p.name)}</button>`).join('');
  return `<div class="ha-wrap is-notice">
    <section class="ha-box" role="alertdialog" aria-modal="true" aria-labelledby="ha-title" aria-describedby="ha-text" tabindex="-1" data-testid="host-alert">
      <h2 id="ha-title">${icon}<span>Opvallende activiteit</span></h2>
      <div class="ha-body" id="ha-text">${text}
        <p class="ha-small">Dit hoeft niets te betekenen: een binnenkomend bericht of een haperende verbinding geeft hetzelfde beeld.</p>
      </div>
      <div class="ha-actions">
        <button type="button" class="btn btn-primary" data-ha="ok" data-testid="host-alert-ok">Begrepen</button>
        ${mutes}
      </div>
    </section>
  </div>`;
}

function overviewHtml(players) {
  const list = players.map((p) => `<li data-testid="host-watch-player" data-name="${esc(p.name)}">
      <div class="ha-player"><b>${esc(p.name)}</b><span>${times(p.rounds.length)}</span></div>
      <ul class="ha-rounds">${p.rounds.map((r) => `<li><span>Ronde ${r.round}</span><span>${r.away} s weg</span><span>${r.after ? `antwoord na ${r.after} s` : 'meteen antwoord'}</span></li>`).join('')}</ul>
      <label class="ha-switch"><span>Meldingen voor ${esc(p.name)}</span><input type="checkbox" role="switch" data-ha="toggle" data-id="${esc(p.id)}" data-testid="host-watch-toggle"${p.muted ? '' : ' checked'}></label>
    </li>`).join('');
  return `<div class="ha-wrap is-overview" data-ha="close">
    <section class="ha-box" role="dialog" aria-modal="true" aria-labelledby="ha-title" data-testid="host-watch">
      <header class="ha-head"><h2 id="ha-title">Opvallende activiteit</h2><button type="button" class="icon-btn" data-ha="close" data-testid="host-watch-close" aria-label="Sluiten">${icons.close}</button></header>
      <div class="ha-body">
        <p class="ha-small">Na het begin van het nummer uit de app of offline geweest, en kort na terugkomst goed geantwoord. Dit hoeft niets te betekenen: een binnenkomend bericht of een haperende verbinding geeft hetzelfde beeld.</p>
        <ul class="ha-list">${list}</ul>
      </div>
    </section>
  </div>`;
}

/** root: the spelleider's screen (for the menu); getSession(): the host session. Returns { destroy }. */
export function createHostAlerts({ root, getSession }) {
  const layer = document.createElement('div');
  layer.className = 'ha-layer';
  document.body.appendChild(layer);
  let overview = false;
  let drawn = ''; // what the layer shows now
  let notice = ''; // whom the open notice is about
  let settleUntil = 0;
  let settleTimer = 0;
  let queued = false;
  let gone = false;
  const read = new Map(); // id -> times: closed here, the server's answer still on its way

  const info = () => getSession()?.watchInfo?.() || null;

  function busy() {
    const s = getSession();
    if (s?.spectatorView?.()?.game?.disco?.doubts?.length) return true;
    return [...document.querySelectorAll(BUSY)].some((el) => !layer.contains(el) && el.checkVisibility({ checkVisibilityCSS: true }));
  }

  /** The line in the spelleider's menu, only when there is something. */
  function menuLine(players) {
    const menu = root.querySelector('.host-menu');
    if (!menu) return;
    let li = menu.querySelector('.ha-menu');
    if (!players.length) { li?.remove(); return; }
    const n = players.reduce((sum, p) => sum + p.rounds.length, 0);
    if (!li) {
      li = document.createElement('li');
      li.className = 'ha-menu';
      li.innerHTML = `<button type="button" class="host-menu-item" data-ha="open" data-testid="host-menu-watch">${icon}<span><b>Opvallende activiteit</b></span><em class="ha-count" data-testid="host-watch-count"></em></button>`;
      menu.querySelector('.host-menu-list')?.appendChild(li);
    }
    const count = li.querySelector('.ha-count');
    if (count && count.textContent !== String(n)) count.textContent = String(n);
  }

  function lockButtons() {
    const on = Date.now() < settleUntil;
    for (const b of layer.querySelectorAll('.ha-wrap.is-notice button')) if (b.disabled !== on) b.disabled = on;
  }

  function sync() {
    if (gone) return;
    const players = info()?.players || [];
    menuLine(players);
    if (!players.length) { overview = false; read.clear(); }
    let html = '';
    if (overview) html = overviewHtml(players);
    else {
      const due = RESULT_PHASES.has(getSession()?.room?.phase) ? players.filter((p) => p.due && !(read.get(p.id) >= p.rounds.length)) : [];
      if (due.length && !busy()) html = noticeHtml(due);
    }
    const about = !overview && html ? html : '';
    if (html !== drawn) {
      const at = layer.querySelector('.ha-body')?.scrollTop || 0;
      const focused = layer.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      drawn = html;
      layer.innerHTML = html;
      const body = layer.querySelector('.ha-body');
      if (body) body.scrollTop = at;
      if (focused) layer.querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
      if (about && about !== notice) {
        settleUntil = Date.now() + SETTLE_MS;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(lockButtons, SETTLE_MS + 10);
        layer.querySelector('.ha-box').focus({ preventScroll: true });
      }
    }
    notice = about;
    lockButtons();
  }

  function later() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; sync(); });
  }

  function send(msg) {
    if (getSession()?.watch?.(msg)) return true;
    toast('Even geen verbinding met de server. Probeer het zo opnieuw.', { kind: 'warn' });
    return false;
  }

  function onClick(e) {
    const a = e.target.closest('[data-ha]');
    if (!a) return;
    if (a.dataset.ha === 'open') {
      // the menu closes the normal way, then the overview opens
      root.querySelector('[data-testid="host-menu-close"]')?.click();
      overview = true;
      sync();
      layer.querySelector('[data-testid="host-watch-close"]')?.focus({ preventScroll: true });
    } else if (a.dataset.ha === 'close') {
      if (a.classList.contains('ha-wrap') && e.target !== a) return;
      overview = false;
      sync();
      root.querySelector('[data-testid="host-menu-btn"]')?.focus({ preventScroll: true });
    } else if (a.dataset.ha === 'ok') {
      const due = (info()?.players || []).filter((p) => p.due);
      if (!due.length || !send({ seen: Object.fromEntries(due.map((p) => [p.id, p.rounds.length])) })) return;
      for (const p of due) read.set(p.id, p.rounds.length);
      sync();
    } else if (a.dataset.ha === 'mute') {
      const p = (info()?.players || []).find((x) => x.id === a.dataset.id);
      if (!p || !send({ pid: p.id, mute: true })) return;
      read.set(p.id, p.rounds.length);
      sync();
    }
  }

  function onChange(e) {
    const t = e.target.closest('[data-ha="toggle"]');
    if (!t) return;
    if (!send({ pid: t.dataset.id, mute: !t.checked })) { t.checked = !t.checked; return; }
    read.delete(t.dataset.id);
  }

  function onKey(e) {
    if (!layer.firstChild) return;
    if (e.key === 'Escape' && overview) { overview = false; sync(); return; }
    if (e.key !== 'Tab') return;
    const all = [...layer.querySelectorAll('button:not(:disabled), input')];
    e.preventDefault();
    all[(all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
  }

  layer.addEventListener('click', onClick);
  layer.addEventListener('change', onChange);
  root.addEventListener('click', onClick); // the menu line
  document.addEventListener('keydown', onKey);
  const watcher = new MutationObserver(later);
  watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  const off = getSession()?.subscribe?.(later);
  later();

  return {
    destroy() {
      gone = true;
      off?.();
      watcher.disconnect();
      clearTimeout(settleTimer);
      root.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
      layer.remove();
    },
  };
}
