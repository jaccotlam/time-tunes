// The spelleider who plays Discobingo along: one phone screen per step (screens/host-play.js),
// through the Node room server with two players. Every step is checked on several phone sizes:
// no page scroll, the right main button, everything reachable.
//
//  round 1  spin, answer, "Onthul toch", "Onthul" with "Wacht nog", own chip, regie panel,
//           "Door zodra iedereen klaar is"
//  round 2  too early through the panel "Spelers", "Terug", "Nu door"
//  then     two doubts one at a time, menu (music player, Automodus), Automodus with "Wacht",
//           music that does not start, a bingo stop and the end.
//
// Screenshots: $E2E_OUT/play-<step>-<size>.png.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, startServer, assert, OUT } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, serverHost } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';
import { LINES } from '../../app/js/multi/disco.js';
import { artistVerdict, titleVerdict } from '../../app/js/multi/match.js';

const A1 = ['Blauwe', 'Gouden', 'Rode', 'Stille', 'Wilde', 'Zilveren', 'Zwarte', 'Kleine', 'Grote', 'Late'];
const A2 = ['Draaiers', 'Fietsers', 'Molens', 'Schaatsers', 'Bakkers', 'Stromen', 'Dromers', 'Zeilers', 'Vissers', 'Dansers'];
const TRACKS = Array.from({ length: 40 }, (_, i) => ({
  n: i + 1,
  itunesId: 8300000 + i,
  title: `${['Dansen', 'Zingen', 'Vliegen', 'Dromen', 'Lopen', 'Zwemmen'][i % 6]} ${['onder', 'boven', 'naast', 'langs', 'tussen', 'achter', 'voorbij'][i % 7]} ${['de sterren', 'het water', 'de regen', 'mijn straat', 'de maan'][i % 5]}`,
  artist: `${A1[i % 10]} ${A2[(i * 3 + Math.floor(i / 10)) % 10]}`,
  year: 1960 + ((i * 7) % 58),
  previewUrl: `https://audio-ssl.itunes.apple.com/fake/p${i}.m4a`,
}));
const BACKUP = 'timetunesr.multiServerBackup.v1';
const SIZES = [[390, 844], [375, 667], [360, 640], [320, 568]];
const LAPTOP = [1280, 800];
const ON_LAPTOP = ['02-answer', '05-choose', '07-regie', '11-doubt'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tid = (p, id) => p.getByTestId(id);
const own = (H) => H.locator('[data-testid="host-own"]');
const strip = (H) => tid(H, 'host-strip');
const hown = (H) => H.evaluate(() => window.__ttHost.session.hostView());
const hspec = (H) => H.evaluate(() => window.__ttHost.session.spectatorView());
const step = (H, s) => H.locator(`[data-testid="host-strip"][data-step="${s}"]`).waitFor({ state: 'attached', timeout: 25000 });
const settled = (H) => H.waitForFunction(() => !document.querySelector('[data-region="cta"].is-settling'));
const round = (p, n, host = false) => p.waitForFunction(([r, h]) => {
  const v = h ? window.__ttHost?.session?.hostView() : window.__ttRoom?.session?.view;
  return v?.phase === 'answering' && v.game.round === r;
}, [n, host], { timeout: 30000 });

/** No page scroll, the strip and the bar reachable with 44 px targets, the middle not cut off. */
async function check(H, name, { shot = true } = {}) {
  for (const [w, h] of ON_LAPTOP.includes(name) ? [...SIZES, LAPTOP] : SIZES) {
    await H.setViewportSize({ width: w, height: h });
    await sleep(120);
    await settled(H);
    // (a resize here is no keyboard: nothing has the focus, so the strip stays)
    await H.evaluate(() => { if (document.activeElement?.matches('input[type="text"]')) document.activeElement.blur(); });
    await H.locator('[data-testid="screen-room-host"]:not(.is-typing), [data-testid="screen-room-host"][data-view="won"]').first().waitFor();
    const bad = await H.evaluate(([vw, vh]) => {
      const out = [];
      const doc = document.documentElement;
      if (doc.scrollWidth > vw || doc.scrollHeight > vh) out.push(`page scrolls ${doc.scrollWidth}x${doc.scrollHeight}`);
      const open = document.querySelector('[data-testid="host-panel"], [data-testid="host-menu"]');
      const scope = open ? [open] : [...document.querySelectorAll('.ph-bar, [data-region="cta"], .ph-moment, .ph-banner')];
      for (const b of scope.flatMap((s) => [...s.querySelectorAll('button, input[type="text"]')])) {
        if (!b.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) continue;
        const r = b.getBoundingClientRect();
        const id = b.dataset.testid || b.className;
        // lists inside a panel or menu may scroll
        if (b.closest('.hp-panel-body, .host-menu')) continue;
        if (r.bottom > vh + 0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.left < -0.5) out.push(`${id} off screen (${Math.round(r.top)}-${Math.round(r.bottom)})`);
        else {
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (hit && !b.contains(hit) && !hit.closest('.toast, [data-testid="disco-toast"]')) out.push(`${id} covered by ${hit.className}`);
        }
        const min = b.classList.contains('dq') ? 36 : 43.5;
        if (r.height < min) out.push(`${id} only ${Math.round(r.height)} px high`);
      }
      const m = document.querySelector('.ph-moment');
      if (vw > 320 && m && !open && m.scrollHeight > m.clientHeight + 2) out.push(`the middle scrolls (${m.scrollHeight} in ${m.clientHeight})`);
      return out;
    }, [w, h]);
    assert(!bad.length, `${name} ${w}x${h}: ${bad.join('; ') || 'fits'}`);
    if (shot && (w === 390 || w === 360 || w === 1280)) await H.screenshot({ path: join(OUT, `play-${name}-${w}x${h}.png`), animations: 'disabled' });
  }
  await H.setViewportSize({ width: 390, height: 844 });
  await sleep(100);
}

/** Never "Onthul" or "Volgend" in reach while the spelleider still has to do something. */
async function noWayOn(H, what) {
  assert(await strip(H).locator('[data-testid="room-reveal"], [data-testid="room-next"], [data-testid="room-go-now"], [data-testid="room-wait-all"], [data-testid^="disco-go-"], [data-testid="disco-finish"]').count() === 0, `${what}: no way to reveal or go on in the strip`);
}

function doubtOf(kind, real) {
  const w = real.split(' ');
  const tries = kind === 'artist' ? [w[w.length - 1], w[0]] : [w.slice(0, -1).join(' '), w.slice(1).join(' ')];
  return tries.find((t) => (kind === 'artist' ? artistVerdict : titleVerdict)(t, real).verdict === 'doubt');
}

/** Answer on a player's phone or (host) on the spelleider's screen: 'right' | 'doubt' | 'pass'. */
async function answer(page, H, how = 'right', host = false) {
  const scope = host ? own(page) : tid(page, 'screen-room-player');
  await scope.getByTestId('disco-answer').waitFor({ timeout: 20000 });
  if (how === 'pass') await scope.getByTestId('disco-pass').click();
  else {
    const { song } = await serverHost(H);
    const cat = (await hspec(H)).game.disco.cat;
    const typed = cat === 'artist' || cat === 'title';
    await scope.getByTestId(typed ? 'disco-text-input' : 'disco-year-input').fill(how === 'doubt' ? doubtOf(cat, song[cat]) : typed ? song[cat] : String(song.year));
    await scope.getByTestId('disco-lock').click();
  }
  await page.waitForFunction((h) => !!(h ? window.__ttHost?.session?.hostView() : window.__ttRoom?.session?.view)?.game?.answer, host);
}

/** Lay the chip on a player's phone, away from a line. */
async function choose(page) {
  await page.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
  await page.locator('[data-testid="disco-card"][data-mode="choose"]').waitFor({ timeout: 10000 });
  const squares = await page.locator('[data-testid="disco-card"] [data-choosable="true"]').evaluateAll((els) => els.map((e) => Number(e.dataset.index)));
  const marks = await page.evaluate(() => window.__ttRoom.session.view.game.mine.marks);
  const full = (i) => Math.max(...LINES.filter((l) => l.includes(i)).map((l) => l.filter((c) => marks[c] != null || c === 12).length));
  const i = squares.sort((a, b) => full(a) - full(b) || a - b)[0];
  await page.locator(`[data-testid="disco-card"] [data-testid="disco-sq-${i}"]`).click();
  await page.waitForFunction((n) => window.__ttRoom.session.view.game.mine.marks[n] != null, i);
}

async function hostChoose(H) {
  await H.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
  const card = tid(H, 'host-disco-card');
  await H.locator('[data-testid="host-disco-card"][data-mode="choose"]').waitFor({ timeout: 10000 });
  await card.locator('[data-choosable="true"]').first().click();
  await H.waitForFunction(() => window.__ttHost.session.hostView().game.disco.choice != null);
}

/** Press a main button of the strip once it reacts again. */
async function press(H, id) {
  await settled(H);
  await tid(H, id).click();
}

/** Restart the server from the owner's backup, after `edit(game, ids)` changed the room. */
async function rewrite(H, rs, edit) {
  const r = (await hspec(H)).game.round;
  await H.waitForFunction(([k, n]) => {
    const s = JSON.parse(localStorage.getItem(k))?.snap?.room;
    return s?.phase === 'answering' && s.game.round === n;
  }, [BACKUP, r]);
  await rs.stop();
  const stored = await H.evaluate((k) => JSON.parse(localStorage.getItem(k)), BACKUP);
  const { room } = stored.snap;
  edit(room.game, Object.fromEntries(room.players.map((p) => [p.name, p.id])));
  await H.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [BACKUP, stored]);
  await rs.start();
}

export default async function run() {
  const server = await startServer();
  const rs = await startRoomServer();
  const browser = await launch();
  const pages = [];
  const newPhone = async (opts = {}) => {
    const p = await phone(browser, rs, opts);
    await installFakeItunes(p.context);
    pages.push(p);
    return p.page;
  };
  try {
    const H = await newPhone({ seed: 7, deviceScaleFactor: 2, discoCats: ['title', 'artist', 'year', 'exact'] });
    await H.context().addInitScript((list) => {
      localStorage.setItem('timetunesr.playlists.v1', JSON.stringify({ v: 1, lists: [{ id: 'feest', name: 'Feestmix', tracks: list }] }));
      localStorage.setItem('timetunesr.activeDeck.v1', JSON.stringify('feest'));
    }, TRACKS);
    await H.goto(`${server.url}#/spelleider`);
    const code = await createRoom(H, { hostPlays: true, name: 'Sanne' });
    const [A, B] = [await newPhone(), await newPhone()];
    await joinRoom(A, server.url, code, 'Anouk', { via: 'link' });
    await joinRoom(B, server.url, code, 'Bram', { via: 'link' });
    await waitForPlayers(H, 2);
    await tid(H, 'room-start').click();

    // ---------- round 1: every step of a plain round ----------
    await step(H, 'spin');
    await noWayOn(H, 'spin');
    await tid(H, 'host-undo').waitFor();
    await check(H, '01-spin');
    await step(H, 'answer');
    await own(H).getByTestId('disco-answer').waitFor();
    await noWayOn(H, 'my own question');
    assert(await tid(H, 'room-answered').getAttribute('data-total') === '3' && /0 van 3 klaar/.test(await tid(H, 'room-answered').textContent()), 'the thin line: "0 van 3 klaar"');
    await answer(A, H);
    await H.locator('[data-testid="room-answered"][data-done="1"]').waitFor();
    await check(H, '02-answer');
    assert(await tid(H, 'room-answered').isVisible(), 'the strip is there when nothing is typed');
    await H.waitForFunction(() => window.__ttHost.session.hostView().game.round === 1);
    // the keyboard (a lower viewport while typing) takes the strip away, never over the field
    const field = own(H).locator('input[type="text"]');
    await field.focus();
    await H.setViewportSize({ width: 390, height: 480 });
    await H.locator('[data-testid="screen-room-host"].is-typing').waitFor();
    assert(await own(H).getByTestId('disco-lock').isVisible() && !(await strip(H).isVisible()), 'typing: the strip is out of the way, "Indienen" in view');
    await field.blur();
    await H.setViewportSize({ width: 390, height: 844 });
    await answer(H, H, 'right', true);
    await step(H, 'others');
    assert(/Nog bezig: Bram/.test(await tid(H, 'host-waiting').textContent()) && /Onthul toch/.test(await tid(H, 'room-reveal').textContent()), 'I am done: "Nog bezig: Bram" and a small "Onthul toch"');
    await check(H, '03-others');
    await settled(H);
    await tid(H, 'room-reveal').click();
    await H.locator('[data-testid="room-reveal"][data-armed="true"]').waitFor();
    assert(/Bram is nog bezig: tik nog eens/.test(await tid(H, 'host-armed').textContent()) && (await hspec(H)).phase === 'answering', 'the first tap only warns');
    await check(H, '03b-others-armed', { shot: false });
    await H.locator('[data-testid="room-reveal"]:not([data-armed])').waitFor({ timeout: 8000 });
    await answer(B, H);
    await step(H, 'ready');
    await tid(H, 'disco-auto').waitFor();
    assert(await tid(H, 'room-reveal').getAttribute('data-ready') === 'true' && await tid(H, 'disco-hold').isVisible(), 'everybody: "Onthul", the race and "Wacht nog"');
    await H.screenshot({ path: join(OUT, 'play-04-ready-race-390x844.png') });
    await press(H, 'disco-hold');
    await tid(H, 'disco-auto-held').waitFor();
    await check(H, '04-ready');
    await press(H, 'room-reveal');
    await step(H, 'choose');
    await noWayOn(H, 'my chip first');
    assert(/Kies eerst je vakje/.test(await tid(H, 'host-must-choose').textContent()), '"Kies eerst je vakje"');
    await H.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
    await check(H, '05-choose');
    await hostChoose(H);
    await step(H, 'waitChoose');
    assert(/Door zodra iedereen klaar is/.test(await tid(H, 'room-wait-all').textContent()) && await tid(H, 'room-go-now').isVisible() && await tid(H, 'room-next').count() === 0, 'others choose: "Door zodra iedereen klaar is" and "Nu door"');
    await check(H, '06-wait-choose');
    // the panel "Regie": judge, scroll kept while the server sends news, closing
    await press(H, 'host-avatars');
    await tid(H, 'host-panel').waitFor();
    assert(await tid(H, 'disco-regie').isVisible() && await tid(H, 'disco-progress').count() === 1, 'the panel: regie and everybody\'s progress');
    await check(H, '07-regie');
    await H.setViewportSize({ width: 360, height: 640 });
    await H.locator('.hp-panel-body').evaluate((e) => { e.scrollTop = 120; });
    await choose(A);
    await H.waitForFunction(() => window.__ttHost.session.spectatorView().game.disco.chips.some((c) => c.name === 'Anouk' && c.state === 'placed'));
    assert(await H.locator('.hp-panel-body').evaluate((e) => e.scrollTop) > 60, 'a message of the server: the panel stays open where it was');
    await H.setViewportSize({ width: 390, height: 844 });
    await H.keyboard.press('Escape');
    await tid(H, 'host-panel').waitFor({ state: 'detached' });
    await press(H, 'room-wait-all');
    await step(H, 'wait');
    assert(/Wacht op Bram/.test(await tid(H, 'disco-wait-text').textContent()), 'waiting: says on whom');
    await check(H, '08-waiting');
    await choose(B);

    // ---------- round 2: too early through the panel, "Terug", "Nu door" ----------
    await round(H, 2, true);
    await step(H, 'spin');
    await tid(H, 'host-undo').waitFor();
    await step(H, 'answer');
    await noWayOn(H, 'round 2, my own question');
    await press(H, 'room-answered');
    await tid(H, 'host-panel').waitFor();
    assert(await H.getByTestId('host-panel-player').count() === 3 && /Nu onthullen/.test(await tid(H, 'hp-reveal-now').textContent()), 'the panel "Spelers": who is busy, and "Nu onthullen"');
    await check(H, '09-players');
    await sleep(600);
    await tid(H, 'hp-reveal-now').click();
    await H.locator('[data-testid="hp-reveal-now"][data-armed="true"]').waitFor();
    assert((await hspec(H)).phase === 'answering', 'one tap does not reveal');
    await sleep(700);
    await tid(H, 'hp-reveal-now').click();
    await H.waitForFunction(() => window.__ttHost.session.room.phase === 'revealed');
    await tid(H, 'host-panel').waitFor({ state: 'detached' });
    assert(true, 'the second tap reveals and the panel closes');
    await step(H, 'next');
    assert(await tid(H, 'room-next').getAttribute('data-state') === 'spin', 'nobody to wait for: "Draai de discobal"');
    await H.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
    await check(H, '10-next');
    await press(H, 'room-next');
    await round(H, 3, true);
    await tid(H, 'host-undo').waitFor();
    await press(H, 'host-undo-btn');
    await H.waitForFunction(() => window.__ttHost.session.room.phase === 'revealed' && window.__ttHost.session.room.game.round === 2);
    await step(H, 'next');
    assert(true, '"Terug": the result of round 2 again');
    await press(H, 'room-next');
    await round(H, 3, true);

    // ---------- round 3: "Nu door" while somebody chooses ----------
    await step(H, 'answer');
    await answer(A, H);
    await answer(B, H, 'pass');
    await answer(H, H, 'pass', true);
    await step(H, 'ready');
    await press(H, 'room-reveal');
    await step(H, 'waitChoose');
    await press(H, 'room-go-now');
    await round(H, 4, true);
    assert(await tid(H, 'disco-confirm').count() === 0, '"Nu door" goes on without a dialog');
    await choose(A);

    // ---------- two doubts, one at a time ----------
    let n = 4;
    for (;; n++) {
      await round(H, n, true);
      await step(H, 'answer');
      if (['artist', 'title'].includes((await hspec(H)).game.disco.cat)) break;
      await press(H, 'room-answered');
      await sleep(600);
      await tid(H, 'hp-reveal-now').click();
      await sleep(700);
      await tid(H, 'hp-reveal-now').click();
      await step(H, 'next');
      await press(H, 'room-next');
      if (n > 14) throw new Error('ASSERT: no typed category came up');
    }
    await answer(A, H, 'doubt');
    await answer(B, H, 'doubt');
    await answer(H, H, 'right', true);
    await step(H, 'ready');
    await press(H, 'room-reveal');
    await step(H, 'doubt');
    await noWayOn(H, 'a doubt is open');
    const first = await tid(H, 'host-doubt').getAttribute('data-name');
    assert(await tid(H, 'host-doubt').getAttribute('data-of') === '2' && /1 van 2/.test(await tid(H, 'host-doubt-count').textContent())
      && (await tid(H, 'host-doubt-typed').textContent()).length > 2 && (await tid(H, 'host-doubt-truth').textContent()).length > 2, 'one doubt: what was typed, what it had to be, "1 van 2"');
    await H.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
    await check(H, '11-doubt');
    await settled(H);
    await H.waitForFunction(() => !document.querySelector('[data-testid="host-doubt-good"]')?.disabled);
    await tid(H, 'host-doubt-good').click();
    await H.waitForFunction((name) => document.querySelector('[data-testid="host-doubt"]')?.dataset.name !== name, first);
    assert(await tid(H, 'host-doubt-good').isDisabled(), 'the next doubt slides in: its buttons wait a moment');
    assert(await tid(H, 'host-doubt').getAttribute('data-at') === '2', '"2 van 2"');
    await H.waitForFunction(() => !document.querySelector('[data-testid="host-doubt-bad"]').disabled);
    await tid(H, 'host-doubt-bad').click();
    await step(H, 'choose');
    await hostChoose(H);
    await choose(A).catch(() => {});

    // ---------- the menu and Automodus ----------
    await tid(H, 'host-menu-btn').click();
    await tid(H, 'host-menu').waitFor();
    assert(await tid(H, 'host-menu').getByTestId('player').isVisible() && await tid(H, 'host-menu').getByTestId('restart').isVisible() && await tid(H, 'disco-autoplay').isVisible(), 'the menu: the whole music player and Automodus');
    await check(H, '12-menu');
    await tid(H, 'host-menu-stand').click();
    await tid(H, 'disco-stand').waitFor();
    await tid(H, 'disco-sheet-close').click();
    await step(H, 'next');
    await press(H, 'room-next');
    n++;
    await round(H, n, true);
    await tid(H, 'host-menu-btn').click();
    await tid(H, 'disco-autoplay').check();
    await tid(H, 'host-menu-close').click();
    await step(H, 'answer');
    await answer(A, H, 'pass');
    await answer(B, H, 'pass');
    await answer(H, H, 'pass', true);
    await tid(H, 'disco-next-auto').waitFor({ timeout: 12000 });
    assert(/Volgend nummer over/.test(await tid(H, 'disco-next-auto').textContent()) && await tid(H, 'disco-hold-next').isVisible(), 'Automodus: "Volgend nummer over …" and "Wacht"');
    await H.screenshot({ path: join(OUT, 'play-13-auto-390x844.png') });
    await press(H, 'disco-hold-next');
    await tid(H, 'disco-next-held').waitFor();
    await check(H, '13-auto-held');
    await tid(H, 'host-menu-btn').click();
    await tid(H, 'disco-autoplay').uncheck();
    await tid(H, 'host-menu-close').click();

    // ---------- music that does not start ----------
    await press(H, 'room-next');
    n++;
    await round(H, n, true);
    await step(H, 'answer');
    await own(H).getByTestId('disco-answer').waitFor();
    await H.waitForFunction(() => document.querySelector('[data-testid="host-play-toggle"]').dataset.status === 'playing', null, { timeout: 15000 });
    await H.evaluate(() => {
      const a = document.getElementById('player');
      a.pause();
      a.dispatchEvent(new Event('error'));
    });
    await tid(H, 'host-music-warn').waitFor({ timeout: 8000 });
    await check(H, '14-music-trouble');
    await tid(H, 'host-music-retry').click();
    await tid(H, 'host-music-warn').waitFor({ state: 'detached', timeout: 15000 });
    assert(true, 'the music does not start: said on this screen, "Speel af" repairs it');

    // ---------- a bingo stop, then the end ----------
    let target = null;
    await rewrite(H, rs, (g, ids) => {
      const per = g.per[ids.Anouk];
      const line = LINES.find((l) => l.some((c) => c !== 12 && per.card[c] === g.disco.cat));
      target = line.find((c) => c !== 12 && per.card[c] === g.disco.cat);
      per.marks.forEach((m, i) => { if (i !== 12) per.marks[i] = line.includes(i) && i !== target ? g.pile[0] : null; });
    });
    await H.waitForFunction(() => window.__ttHost.session.status === 'online' && window.__ttHost.session.spectatorView().players.filter((p) => p.online).length === 3, null, { timeout: 30000 });
    await A.waitForFunction(() => window.__ttRoom.session.status === 'online', null, { timeout: 30000 });
    await B.waitForFunction(() => window.__ttRoom.session.status === 'online', null, { timeout: 30000 });
    await answer(A, H);
    await answer(B, H, 'pass');
    await answer(H, H, 'pass', true);
    await H.waitForFunction(() => window.__ttHost.session.room.phase === 'answering' || window.__ttHost.session.room.phase === 'revealed');
    await H.locator('[data-testid="room-reveal"]').click({ timeout: 2500 }).catch(() => {});
    await H.waitForFunction(() => window.__ttHost.session.room.phase === 'revealed', null, { timeout: 15000 });
    await A.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
    await A.locator(`[data-testid="disco-card"] [data-testid="disco-sq-${target}"]`).click();
    await step(H, 'bingo');
    assert(/Anouk heeft 1 lijn/.test(await tid(H, 'disco-stop-who').textContent()) && await tid(H, 'disco-go-line2').isVisible() && await tid(H, 'disco-go-full').isVisible() && await tid(H, 'disco-finish').isVisible(), 'bingo: who, and the three choices');
    await H.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 4000 }).catch(() => {});
    await check(H, '15-bingo');
    await press(H, 'disco-finish');
    await H.locator('[data-testid="screen-room-host"][data-view="won"]').waitFor({ timeout: 15000 });
    for (const [w, h] of SIZES) {
      await H.setViewportSize({ width: w, height: h });
      await sleep(200);
      for (const id of ['room-again', 'room-to-lobby']) {
        const b = await tid(H, id).boundingBox();
        assert(b && b.y >= 0 && b.y + b.height <= h && b.height >= 44, `the end ${w}x${h}: ${id} reachable without scrolling`);
      }
      if (w === 390 || w === 360) await H.screenshot({ path: join(OUT, `play-16-end-${w}x${h}.png`), animations: 'disabled' });
    }
    assert(pages.every((p) => !p.page.errors.length), `no page errors (${pages.flatMap((p) => p.page.errors).join('; ')})`);
  } finally {
    await browser.close();
    await rs.stop();
    server.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
