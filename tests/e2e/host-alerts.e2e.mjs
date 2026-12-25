// "Opvallende activiteit" through the Node room server, in real seconds. Two players leave the
// app while the song plays and answer right away when back, two rounds in a row. Checked:
// the notice only after the reveal, never over the menu, its tap lock, "Niet meer melden",
// "Begrepen", the overview in the menu, and nothing of it on the phones or the big screen.
// Then the same on the screen of a spelleider who plays along.
//
// Screenshots: $E2E_OUT/alerts-<what>-<size>.png.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, startServer, assert, OUT } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, received, serverHost } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';

const SIZES = [[390, 844], [360, 640]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tid = (p, id) => p.getByTestId(id);

/** The app goes to the background (or comes back), as the browser reports it. */
const visibility = (page, state) => page.evaluate((s) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);

/** Wait until the ball has landed, leave for a moment, come back and answer right. */
async function trick(H, players, round) {
  for (const P of players) await tid(P, 'screen-room-player').getByTestId('disco-answer').waitFor({ timeout: 25000 });
  await H.waitForFunction((r) => window.__ttHost.session.spectatorView()?.game?.round === r && window.__ttHost.session.spectatorView().phase === 'answering', round);
  await sleep(300);
  for (const P of players) await visibility(P, 'hidden');
  await sleep(4600);
  for (const P of players) await visibility(P, 'visible');
  const { song } = await serverHost(H);
  for (const P of players) {
    const scope = tid(P, 'screen-room-player');
    await P.locator('[data-testid="conn-status"][data-state="reconnecting"]').waitFor({ state: 'detached' });
    await scope.getByTestId('disco-year-input').fill(String(song.year));
    await scope.getByTestId('disco-lock').click();
    await P.waitForFunction(() => !!window.__ttRoom.session.view.game.answer);
  }
}

/** Lay this round's chip (else the next round first asks for it). */
async function chip(P) {
  await P.waitForFunction(() => window.__ttRoom.session.view.phase === 'revealed' && window.__ttRoom.session.view.game.disco.choosable?.length);
  await P.evaluate(() => { const s = window.__ttRoom.session; s.stamp(s.view.game.disco.choosable[0]); });
  await P.waitForFunction(() => window.__ttRoom.session.view.game.disco.choice != null);
}

const noticeCount = (H) => tid(H, 'host-alert').count();
const revealNow = (H) => H.evaluate(() => window.__ttHost.session.reveal());
const phase = (H, p) => H.waitForFunction((x) => window.__ttHost.session.spectatorView()?.phase === x, p);

/** The box fits the screen and every button is at least 44 px; with a screenshot per size. */
async function fits(H, testid, name) {
  for (const [w, h] of SIZES) {
    await H.setViewportSize({ width: w, height: h });
    await sleep(150);
    const bad = await H.evaluate(([id, vw, vh]) => {
      const box = document.querySelector(`[data-testid="${id}"]`);
      const out = [];
      const r = box.getBoundingClientRect();
      if (r.top < -0.5 || r.bottom > vh + 0.5 || r.left < -0.5 || r.right > vw + 0.5) out.push('box off screen');
      if (document.documentElement.scrollWidth > vw) out.push('page scrolls sideways');
      for (const b of box.querySelectorAll('button, .ha-switch')) {
        const q = b.getBoundingClientRect();
        if (q.height < 43.5) out.push(`${b.textContent.trim()} only ${Math.round(q.height)} px`);
        if (!b.closest('.ha-body') && (q.bottom > vh + 0.5 || q.top < -0.5)) out.push(`${b.textContent.trim()} off screen`);
      }
      return out;
    }, [testid, w, h]);
    assert(!bad.length, `${name} ${w}x${h}: ${bad.join('; ') || 'fits'}`);
    await H.screenshot({ path: join(OUT, `alerts-${name}-${w}x${h}.png`), animations: 'disabled' });
  }
  await H.setViewportSize({ width: 390, height: 844 });
}

export default async function run() {
  const server = await startServer();
  const rs = await startRoomServer();
  const browser = await launch();
  const all = [];
  const phones = (pages) => async (opts = {}) => {
    const p = await phone(browser, rs, opts);
    await installFakeItunes(p.context);
    // the spelleider reveals by hand, years are typed: predictable in real time
    await p.context.addInitScript(() => localStorage.setItem('timetunesr.multiSettings.v1', JSON.stringify({ cats: ['exact', 'year'], autoReveal: false })));
    pages.push(p);
    all.push(p);
    return p.page;
  };
  const noErrors = (pages) => { for (const p of pages) assert(!p.page.errors.length, `no page errors (${p.page.errors.join('; ')})`); };

  // ---------- the ordinary spelleider screen ----------
  async function ordinary() {
    const pages = [];
    const newPhone = phones(pages);
    const H = await newPhone({ seed: 7, deviceScaleFactor: 2 });
    await H.goto(`${server.url}#/spelleider`);
    const code = await createRoom(H);
    const [A, B] = [await newPhone(), await newPhone()];
    await joinRoom(A, server.url, code, 'Anouk', { via: 'link' });
    await joinRoom(B, server.url, code, 'Bram', { via: 'link' });
    await waitForPlayers(H, 2);
    const D = await newPhone({ viewport: { width: 1280, height: 720 }, isMobile: false, hasTouch: false });
    await D.goto(`${server.url}#/scherm/${code}`);
    await tid(D, 'screen-display').waitFor();
    await tid(H, 'room-start').click();

    await trick(H, [A, B], 1);
    await revealNow(H);
    await phase(H, 'revealed');
    await sleep(300);
    assert(await noticeCount(H) === 0, 'one time: no notice yet');
    await tid(H, 'host-menu-btn').click();
    assert(await tid(H, 'host-watch-count').textContent() === '2', 'the menu line counts: 2');
    await tid(H, 'host-menu-close').click();
    for (const P of [A, B]) await chip(P);
    await H.evaluate(() => window.__ttHost.session.next());

    await trick(H, [A, B], 2);
    assert(await noticeCount(H) === 0, 'during the question nothing shows');
    await tid(H, 'host-menu-btn').click();
    await revealNow(H);
    await phase(H, 'revealed');
    await sleep(400);
    assert(await noticeCount(H) === 0, 'after the reveal, but not over the open menu');
    await tid(H, 'host-menu-close').click();
    await tid(H, 'host-alert').waitFor();
    assert(await tid(H, 'host-alert-ok').isDisabled(), 'tap lock: the buttons wait a moment');
    const text = await tid(H, 'host-alert').textContent();
    assert(/Opvallende activiteit/.test(text) && /Anouk verliet 2 keer de app terwijl het nummer speelde en gaf kort daarna het goede antwoord\./.test(text) && /Bram verliet 2 keer/.test(text), 'one notice for both players');
    assert(/Dit hoeft niets te betekenen/.test(text), 'and no accusation');
    await H.waitForFunction(() => !document.querySelector('[data-testid="host-alert-ok"]').disabled);
    await fits(H, 'host-alert', 'notice');
    await H.locator('[data-testid="host-alert-mute"][data-id]', { hasText: 'Bram' }).click();
    await H.waitForFunction(() => document.querySelectorAll('[data-testid="host-alert-line"]').length === 1);
    assert(await H.getByTestId('host-alert-mute').textContent() === 'Niet meer melden voor Anouk', 'Bram muted: Anouk stays');
    await H.waitForFunction(() => !document.querySelector('[data-testid="host-alert-ok"]').disabled);
    await fits(H, 'host-alert', 'notice-one');
    await tid(H, 'host-alert-ok').click();
    await tid(H, 'host-alert').waitFor({ state: 'detached' });
    await H.waitForFunction(() => window.__ttHost.session.watchInfo().players.every((p) => !p.due));
    assert(true, '"Begrepen": the server knows, it does not come back');

    await tid(H, 'host-menu-btn').click();
    await tid(H, 'host-menu-watch').waitFor();
    assert(await tid(H, 'host-watch-count').textContent() === '4', 'the menu line counts: 4');
    await H.screenshot({ path: join(OUT, 'alerts-menu-390x844.png'), animations: 'disabled' });
    await tid(H, 'host-menu-watch').click();
    await tid(H, 'host-watch').waitFor();
    assert(await tid(H, 'host-menu').count() === 0, 'the menu closes for the overview');
    const rows = await tid(H, 'host-watch').textContent();
    assert(/Ronde 1\d s weg/.test(rows) && /Ronde 2/.test(rows) && /antwoord na \d+ s|meteen antwoord/.test(rows), 'per player: round, seconds away, seconds to the answer');
    const sw = (name) => H.locator(`[data-testid="host-watch-player"][data-name="${name}"] input`);
    assert(!(await sw('Bram').isChecked()) && await sw('Anouk').isChecked(), 'the switches: Bram off, Anouk on');
    await fits(H, 'host-watch', 'overview');
    await sw('Bram').check();
    await H.waitForFunction(() => window.__ttHost.session.watchInfo().players.every((p) => !p.muted));
    await sw('Anouk').uncheck();
    await H.waitForFunction(() => window.__ttHost.session.watchInfo().players.some((p) => p.muted));
    assert(true, 'notices off and on per player');
    await tid(H, 'host-watch-close').click();
    await tid(H, 'host-watch').waitFor({ state: 'detached' });

    for (const [P, who] of [[A, 'Anouk'], [B, 'Bram']]) {
      const msgs = JSON.stringify(await received(P));
      assert(!/"(watch|due|muted)":/.test(msgs) && !/Opvallende/.test(await P.locator('body').textContent()), `${who}: nothing on the phone or in its messages`);
    }
    const screen = JSON.stringify(await D.evaluate(() => window.__ttScreen.session.received || []));
    assert(!/"(watch|due|muted)":/.test(screen) && !/Opvallende/.test(await D.locator('body').textContent()), 'nothing on the big screen');
    noErrors(pages);
  }

  // ---------- the spelleider who plays along ----------
  async function along() {
    const pages = [];
    const newPhone = phones(pages);
    const S = await newPhone({ seed: 7, deviceScaleFactor: 2 });
    await S.goto(`${server.url}#/spelleider`);
    const code2 = await createRoom(S, { hostPlays: true, name: 'Sanne' });
    const C = await newPhone();
    await joinRoom(C, server.url, code2, 'Christiaan-Jan', { via: 'link' });
    await waitForPlayers(S, 1);
    await tid(S, 'room-start').click();
    for (const round of [1, 2]) {
      await trick(S, [C], round);
      await revealNow(S);
      await phase(S, 'revealed');
      if (round === 1) { await chip(C); await S.evaluate(() => window.__ttHost.session.next()); }
    }
    await tid(S, 'host-alert').waitFor();
    assert(/Christiaan-Jan verliet 2 keer/.test(await tid(S, 'host-alert').textContent()), 'playing along: the same notice');
    await S.waitForFunction(() => !document.querySelector('[data-testid="host-alert-ok"]').disabled);
    await fits(S, 'host-alert', 'along-notice');
    await tid(S, 'host-alert-ok').click();
    await tid(S, 'host-alert').waitFor({ state: 'detached' });
    await S.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
    await tid(S, 'host-menu-btn').click();
    await tid(S, 'host-menu-watch').click();
    await tid(S, 'host-watch').waitFor();
    await fits(S, 'host-watch', 'along-overview');
    await tid(S, 'host-watch-close').click();
    noErrors(pages);
  }

  try {
    await Promise.all([ordinary(), along()]); // two rooms side by side: half the waiting
  } finally {
    await browser.close();
    server.stop();
    await rs.stop();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await run();
