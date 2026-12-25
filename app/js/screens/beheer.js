// The maker's page (#/beheer, not linked anywhere): the usage log of the server, readable with
// the key only. Loaded on the first visit (main.js), with its own stylesheet.
import { icons, esc } from '../ui.js';
import { serverBase } from '../multi/server-session.js';

export const name = 'beheer';

export const KEY_STORE = 'timetunesr.beheerKey.v1';
const TZ = 'Europe/Amsterdam';
const GAME = { disco: 'Discobingo', quiz: 'Quiz', bingo: 'Bingo', timeline: 'Tijdlijn' };
const DEVICE = { iphone: 'iPhone', ipad: 'iPad', android: 'Android', computer: 'Computer', anders: 'Ander toestel' };
const HOST = { github: 'github.io', workers: 'workers.dev' };
const TYPE = { open: 'App geopend', kamer: 'Kamer gemaakt', start: 'Potje gestart', einde: 'Potje afgelopen', account: 'Account gemaakt' };
const METRICS = [['devices', 'Toestellen'], ['opens', 'Geopend'], ['games', 'Potjes']];
const PERIODS = [['today', 'Vandaag'], ['week', '7 dagen'], ['month', '30 dagen']];
const COUNTS = [['devices', 'Toestellen'], ['opens', 'Keer geopend'], ['rooms', 'Kamers'], ['games', 'Potjes'], ['players', 'Spelers'], ['accounts', 'Accounts erbij']];

const timeFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const clockFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
// sv-SE writes 2026-12-25 14:32:05, which spreadsheets read as a date
const csvTimeFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('nl-NL', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const dayText = (day) => dayFmt.format(new Date(`${day}T12:00:00Z`));
const num = (n) => Number(n || 0).toLocaleString('nl-NL');
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

/** What a row says besides its time and kind. */
export function rowDetails(r) {
  if (r.type === 'open') return [DEVICE[r.kind] || r.kind, r.installed ? 'geïnstalleerd' : 'in de browser', r.version, HOST[r.host] || r.host, `toestel ${r.device}`].join(' · ');
  if (r.type !== 'start' && r.type !== 'einde') return '';
  const parts = [GAME[r.game] || r.game, plural(r.players, 'speler', 'spelers')];
  if (r.type === 'einde') parts.push(plural(r.rounds, 'ronde', 'rondes'));
  if (r.minutes != null) parts.push(`${num(r.minutes)} min`);
  return parts.join(' · ');
}

/** A CSV cell: quoted, and never read as a formula by a spreadsheet. */
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rows) {
  const head = ['tijd (NL)', 'soort', 'toestel', 'toestelsoort', 'geinstalleerd', 'versie', 'adres', 'spel', 'spelers', 'rondes', 'minuten'];
  const line = (r) => [csvTimeFmt.format(r.t), r.type, r.device, r.kind, r.installed == null ? '' : (r.installed ? 'ja' : 'nee'), r.version, r.host ? HOST[r.host] || r.host : '', r.game ? GAME[r.game] || r.game : '', r.players, r.rounds, r.minutes];
  // semicolons and a BOM: what a Dutch spreadsheet opens in columns
  return `\uFEFF${[head, ...rows.map(line)].map((l) => l.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

const storedKey = () => { try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; } };
const storeKey = (k) => { try { if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); } catch { /* ignore */ } };

class Refused extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

async function fetchLog(key, query = '') {
  const base = serverBase();
  if (!base) throw new Refused('Er is geen server ingesteld, dus er is geen log.');
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Refused('Die sleutel klopt niet.', 401);
  let res;
  try {
    res = await fetch(`${base.http}/usage${query}`, { headers: { authorization: `Bearer ${key}` }, cache: 'no-store', credentials: 'omit' });
  } catch {
    throw new Refused('De server is niet bereikbaar. Controleer je internet en probeer het opnieuw.');
  }
  if (res.status === 401) throw new Refused('Die sleutel klopt niet.', 401);
  if (res.status === 429) throw new Refused('Te veel pogingen. Wacht een kwartier en probeer het opnieuw.', 429);
  if (res.status === 404) throw new Refused('Deze server houdt geen log bij.', 404);
  if (!res.ok) throw new Refused(`De server gaf een fout (${res.status}). Probeer het later opnieuw.`, res.status);
  try { return await res.json(); } catch { throw new Refused('De server gaf een onleesbaar antwoord.'); }
}

function styles() {
  if (document.getElementById('beheer-css')) return Promise.resolve();
  return new Promise((resolve) => {
    const link = document.createElement('link');
    link.id = 'beheer-css';
    link.rel = 'stylesheet';
    link.href = new URL('../../css/beheer.css', import.meta.url);
    link.onload = link.onerror = resolve;
    document.head.appendChild(link);
  });
}

export function render(root) {
  let alive = true;
  let key = storedKey();
  let data = null; // { now, summary, older, rows, next }
  let busy = false;
  let error = '';
  let metric = 'devices';

  const head = `<header class="topbar">
      <a class="icon-btn" href="#/" aria-label="Terug naar start" data-testid="back-home">${icons.back}</a>
      <h1 class="topbar-title">Beheer</h1>
      <span class="topbar-spacer"></span>
    </header>`;

  const errorHtml = () => (error ? `<p class="bh-error" role="alert" data-testid="beheer-error">${esc(error)}</p>` : '');

  function loginHtml() {
    return `<form class="bh-card bh-login" data-testid="beheer-login">
      <p>Het gebruikslog is alleen voor de maker van deze app.</p>
      <label class="bh-label" for="bh-key">Sleutel</label>
      <input id="bh-key" class="bh-input" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" maxlength="200" required data-testid="beheer-key">
      <label class="bh-check"><input type="checkbox" data-testid="beheer-remember"><span>Onthoud op dit toestel</span></label>
      ${errorHtml()}
      <button class="btn btn-primary" type="submit" data-testid="beheer-submit" ${busy ? 'disabled' : ''}>${busy ? 'Even kijken…' : 'Bekijk het log'}</button>
    </form>`;
  }

  function periodsHtml(s) {
    return `<section class="bh-card">
      <h2>Overzicht</h2>
      <table class="bh-table" data-testid="beheer-summary">
        <thead><tr><td></td>${PERIODS.map(([, l]) => `<th scope="col">${l}</th>`).join('')}</tr></thead>
        <tbody>${COUNTS.map(([k, l]) => `<tr><th scope="row">${l}</th>${PERIODS.map(([p]) => `<td data-testid="beheer-${p}-${k}">${num(s[p][k])}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </section>`;
  }

  function chartHtml(days) {
    const label = METRICS.find(([k]) => k === metric)[1];
    const max = Math.max(1, ...days.map((d) => d[metric]));
    return `<section class="bh-card">
      <h2>Per dag</h2>
      <div class="bh-seg" role="group" aria-label="Wat de grafiek telt">${METRICS.map(([k, l]) => `<button type="button" data-metric="${k}" data-testid="beheer-metric-${k}" aria-pressed="${k === metric}">${l}</button>`).join('')}</div>
      <p class="bh-max">Hoogste dag: <b>${num(Math.max(0, ...days.map((d) => d[metric])))}</b></p>
      <div class="bh-bars" role="img" aria-label="${esc(label)} per dag, de laatste 30 dagen" data-testid="beheer-chart">${days.map((d) => `<i style="height:${d[metric] ? Math.max(4, Math.round((d[metric] / max) * 100)) : 0}%" title="${esc(`${dayText(d.day)}: ${d[metric]}`)}"></i>`).join('')}</div>
      <div class="bh-axis"><span>${esc(dayText(days[0].day))}</span><span>${esc(dayText(days[Math.floor(days.length / 2)].day))}</span><span>Vandaag</span></div>
    </section>`;
  }

  function gamesHtml(games) {
    const list = Object.entries(games).sort((a, b) => b[1].games - a[1].games);
    const max = Math.max(1, ...list.map(([, g]) => g.games));
    const sub = (g) => {
      const parts = [];
      if (g.games) parts.push(`gem. ${num(Math.round((g.players / g.games) * 10) / 10)} spelers`);
      if (g.ended) parts.push(`${num(Math.round(g.rounds / g.ended))} rondes`);
      if (g.timed) parts.push(`${num(Math.round(g.minutes / g.timed))} min`);
      return parts.join(' · ');
    };
    return `<section class="bh-card" data-testid="beheer-games">
      <h2>Per spel <small>30 dagen</small></h2>
      ${list.length ? `<ul class="bh-games">${list.map(([k, g]) => `<li data-testid="beheer-game-${esc(k)}">
        <div class="bh-game-top"><b>${esc(GAME[k] || k)}</b><span>${esc(plural(g.games, 'potje', 'potjes'))}</span></div>
        <div class="bh-track"><i style="width:${Math.round((g.games / max) * 100)}%"></i></div>
        <small>${esc(sub(g))}</small></li>`).join('')}</ul>` : '<p class="muted">Nog geen potjes.</p>'}
    </section>`;
  }

  function logHtml() {
    // a game is reported a little after it happened: show the loaded rows by their own time
    const rows = [...data.rows].sort((a, b) => b.t - a.t);
    return `<section class="bh-card" data-testid="beheer-log">
      <h2>Log <small>nieuwste eerst, Nederlandse tijd</small></h2>
      ${rows.length ? `<ol class="bh-log">${rows.map((r) => `<li data-testid="beheer-row" data-type="${esc(r.type)}">
        <div class="bh-row-top"><b>${esc(TYPE[r.type] || r.type)}</b><time>${esc(timeFmt.format(r.t))}</time></div>
        ${rowDetails(r) ? `<small>${esc(rowDetails(r))}</small>` : ''}</li>`).join('')}</ol>` : '<p class="muted" data-testid="beheer-empty">Het log is nog leeg. Zodra iemand de app opent of een potje speelt, staat het hier.</p>'}
      ${data.next ? `<button class="btn btn-ghost btn-small" type="button" data-act="more" data-testid="beheer-more" ${busy ? 'disabled' : ''}>Toon meer</button>` : ''}
      <p class="small muted">Losse regels blijven ${num(data.retentionDays)} dagen; daarna alleen de dagtotalen.</p>
    </section>`;
  }

  function olderHtml() {
    if (!data.older.length) return '';
    return `<details class="bh-card bh-older" data-testid="beheer-older">
      <summary>Oudere dagen (alleen totalen)</summary>
      <ul class="bh-log">${data.older.map((d) => `<li><div class="bh-row-top"><b>${esc(dayText(d.day))} ${esc(d.day.slice(0, 4))}</b></div>
        <small>${esc([plural(d.devices, 'toestel', 'toestellen'), `${num(d.opens)} keer geopend`, plural(d.rooms, 'kamer', 'kamers'), plural(d.games, 'potje', 'potjes'), plural(d.players, 'speler', 'spelers')].join(' · '))}</small></li>`).join('')}</ul>
    </details>`;
  }

  function dashboardHtml() {
    return `<div class="bh-tools">
        <span class="muted small">Bijgewerkt om ${esc(clockFmt.format(data.now))}</span>
        <div class="bh-tool-row">
          <button class="btn btn-ghost btn-small" type="button" data-act="refresh" data-testid="beheer-refresh" ${busy ? 'disabled' : ''}>${icons.restart}<span>Vernieuw</span></button>
          <button class="btn btn-ghost btn-small" type="button" data-act="csv" data-testid="beheer-csv" ${busy ? 'disabled' : ''}><span>Download CSV</span></button>
          <button class="btn btn-ghost btn-small" type="button" data-act="logout" data-testid="beheer-logout"><span>Uitloggen</span></button>
        </div>
      </div>
      ${errorHtml()}
      <div class="bh-grid">
        <div class="bh-col">${periodsHtml(data.summary)}${chartHtml(data.summary.days)}${gamesHtml(data.summary.games)}</div>
        <div class="bh-col">${logHtml()}${olderHtml()}</div>
      </div>`;
  }

  function draw() {
    if (!alive) return;
    const y = window.scrollY;
    const focus = document.activeElement?.dataset?.testid;
    const typed = root.querySelector('#bh-key')?.value;
    const remember = root.querySelector('[data-testid="beheer-remember"]')?.checked;
    root.innerHTML = `<section class="screen screen-beheer" data-testid="screen-beheer">${head}${data ? dashboardHtml() : loginHtml()}</section>`;
    if (!data) {
      const input = root.querySelector('#bh-key');
      if (typed) input.value = typed;
      if (remember) root.querySelector('[data-testid="beheer-remember"]').checked = true;
    }
    if (focus) root.querySelector(`[data-testid="${focus}"]`)?.focus({ preventScroll: true });
    window.scrollTo(0, y);
  }

  /** Run one request; a refused key sends you back to the form. */
  async function run(fn) {
    if (busy) return false;
    busy = true;
    error = '';
    draw();
    let ok = false;
    try {
      await fn();
      ok = true;
    } catch (e) {
      error = e instanceof Refused ? e.message : 'Er ging iets mis.';
      if (e.status === 401) { key = ''; data = null; storeKey(''); }
    }
    busy = false;
    draw();
    return ok;
  }

  const load = () => run(async () => {
    const fresh = await fetchLog(key);
    if (alive && key) data = fresh;
  });

  const more = () => run(async () => {
    const page = await fetchLog(key, `?before=${encodeURIComponent(data.next)}`);
    if (data) data = { ...data, rows: [...data.rows, ...page.rows], next: page.next };
  });

  const download = () => run(async () => {
    const first = await fetchLog(key, '?limit=1000');
    const rows = [...first.rows];
    let next = first.next;
    while (next && alive) {
      const page = await fetchLog(key, `?limit=1000&before=${encodeURIComponent(next)}`);
      rows.push(...page.rows);
      next = page.next;
    }
    if (!alive) return;
    const url = URL.createObjectURL(new Blob([toCsv(rows.sort((a, b) => b.t - a.t))], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `timetunesr-log-${csvTimeFmt.format(Date.now()).slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  async function onSubmit(e) {
    e.preventDefault();
    const typed = root.querySelector('#bh-key').value.trim();
    const remember = root.querySelector('[data-testid="beheer-remember"]').checked;
    if (!typed) return;
    key = typed;
    if (await load() && data) storeKey(remember ? typed : '');
  }

  function onClick(e) {
    const el = e.target.closest('[data-act], [data-metric]');
    if (!el) return;
    if (el.dataset.metric) { metric = el.dataset.metric; draw(); return; }
    if (el.dataset.act === 'refresh') load();
    else if (el.dataset.act === 'more') more();
    else if (el.dataset.act === 'csv') download();
    else if (el.dataset.act === 'logout') {
      key = '';
      data = null;
      error = '';
      storeKey('');
      draw();
    }
  }

  styles().then(() => {
    if (!alive) return;
    root.addEventListener('submit', onSubmit);
    root.addEventListener('click', onClick);
    draw();
    if (key) load();
  });

  return () => {
    alive = false;
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('click', onClick);
  };
}
