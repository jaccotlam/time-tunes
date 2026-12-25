// De lobby van de spelleider op één telefoonscherm (app/js/screens/host-lobby.js):
//  - "Ik speel mee" staat standaard aan en de laatste keuze wordt onthouden;
//  - met vier spelers erbij past alles zonder paginascroll (op 320×568 mag het midden scrollen),
//    zonder horizontale scroll, met de startknop in beeld en tikdoelen van minstens 44 px;
//  - elk paneel gaat open en dicht (✕, ernaast tikken, Escape, omlaag vegen);
//  - de instellingen komen bij de server aan en een open paneel blijft open, op dezelfde
//    scrollstand, als er iets van de server komt;
//  - te weinig nummers en rechtstreeks verbinden: de reden blijft zichtbaar.
import { pathToFileURL } from 'node:url';
import { startServer, launch, assert, shot, FIXTURE_DECK } from './helpers.mjs';
import {
  startRoomServer, startSignal, phone, createRoom, joinRoom, waitForPlayers, serverHost,
  lobbyPanel, closeLobbyPanel,
} from './multi-helpers.mjs';

const SIZES = [[390, 844], [375, 667], [360, 640], [320, 568]];

/** What is wrong with the screen as it is now ('' list = fine). */
const layout = (page, { midMayScroll = false } = {}) => page.evaluate((mayScroll) => {
  const out = [];
  const doc = document.documentElement;
  if (doc.scrollHeight > window.innerHeight) out.push(`page scrolls (${doc.scrollHeight} > ${window.innerHeight})`);
  if (doc.scrollWidth > window.innerWidth) out.push(`horizontal scroll (${doc.scrollWidth})`);
  for (const el of document.querySelectorAll('.hl-mid, .hl-body')) {
    if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) out.push(`${el.className} scrolls sideways`);
  }
  const mid = document.querySelector('.hl-mid');
  if (mid && !mayScroll && mid.scrollHeight > mid.clientHeight + 1) out.push(`the middle scrolls (${mid.scrollHeight} > ${mid.clientHeight})`);
  const main = document.querySelector('[data-testid="room-start"], [data-testid="host-create"]');
  if (main) {
    const b = main.getBoundingClientRect();
    if (b.top < 0 || b.bottom > window.innerHeight + 1) out.push('the main button is out of view');
  }
  return out;
}, midMayScroll);

/** Everything one can tap (in the open panel, else on the screen) is at least 44 px. */
const smallTargets = (page) => page.evaluate(() => {
  const panel = document.querySelector('.hl-panel:not([hidden])');
  const scope = panel || document.querySelector('.screen-room-host');
  const bad = [];
  for (const el of scope.querySelectorAll('button, a[href], input, select, summary')) {
    // a radio or checkbox is tapped through its label
    const target = el.matches('input[type="radio"], input[type="checkbox"]') ? el.closest('label') || el : el;
    if (!target.getClientRects().length || el.closest('[inert]')) continue;
    const b = target.getBoundingClientRect();
    if (b.height < 43.5 || b.width < 43.5) bad.push(`${el.dataset.testid || el.className || el.tagName} ${Math.round(b.width)}×${Math.round(b.height)}`);
  }
  return bad;
});

async function atEverySize(page, label) {
  // the fade-in of a new screen moves it 6 px: wait until it stands
  await page.waitForFunction(() => (document.querySelector('.screen')?.getAnimations() || []).every((a) => a.playState === 'finished'));
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    const wrong = await layout(page, { midMayScroll: h < 600 });
    const small = await smallTargets(page);
    assert(!wrong.length && !small.length, `${label} at ${w}×${h}: fits, start in view, targets of 44 px (${[...wrong, ...small].join('; ')})`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

const openPanels = (page) => page.locator('.hl-panel:not([hidden])').count();
const closed = (page) => page.waitForFunction(() => !document.querySelector('.hl-panel:not([hidden])'));

/** A finger that drags the head of the open panel down. */
async function swipeDown(page) {
  const b = await page.locator('.hl-panel:not([hidden]) .hl-head h2').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const x = b.x + 10;
  let y = b.y + 8;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 0; i < 8; i++) { y += 30; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Open the panel of `name`, look at it, and close it in all the ways there are. */
async function openAndClose(page, name) {
  await lobbyPanel(page, name);
  assert(await openPanels(page) === 1, `panel "${name}" opens`);
  assert(await page.evaluate(() => !!document.activeElement?.closest('.hl-panel')), `panel "${name}": the focus is inside`);
  await page.waitForTimeout(320); // it slides in
  const wrong = await layout(page, { midMayScroll: true });
  const small = await smallTargets(page);
  assert(!wrong.length && !small.length, `panel "${name}": no page or sideways scroll, targets of 44 px (${[...wrong, ...small].join('; ')})`);
  await page.getByTestId('lobby-panel-close').locator('visible=true').click();
  await closed(page);
  assert(await page.evaluate((n) => document.activeElement?.dataset.lobby === n, name), `panel "${name}": ✕ closes it, the focus goes back to what opened it`);
  await lobbyPanel(page, name);
  await page.waitForTimeout(320);
  await page.mouse.click(12, 12);
  await closed(page);
  await lobbyPanel(page, name);
  await page.keyboard.press('Escape');
  await closed(page);
  assert(true, `panel "${name}": a tap beside it and Escape close it too`);
}

async function lobby(browser, rooms, server) {
  const host = await phone(browser, rooms, { seed: 7, discoCats: null });
  const H = host.page;
  await H.goto(`${server.url}#/spelleider`);
  await H.getByTestId('host-setup-form').waitFor();
  assert(await H.getByTestId('host-plays').isChecked() && await H.getByTestId('host-name').isVisible(), 'make a room: "Ik speel mee" is on, the name field under it');
  await atEverySize(H, 'make a room');
  const code = await createRoom(H, { hostPlays: true, name: 'Jacco' });
  await atEverySize(H, 'lobby, nobody else yet');
  const pages = [];
  for (const n of ['Anouk', 'Bram', 'Cas', 'Dirk']) {
    const p = await phone(browser, rooms);
    await joinRoom(p.page, server.url, code, n, { via: 'link' });
    pages.push(p.page);
  }
  await waitForPlayers(H, 5);
  assert(await H.getByTestId('lobby-chip').count() === 5, 'the players as chips: the spelleider and four players');
  assert(/5 spelers/.test(await H.getByTestId('lobby-players').textContent()), 'with the number of players');
  await atEverySize(H, 'Discobingo lobby with four players');
  await shot(H, 'host-lobby-disco');

  for (const n of ['uitnodigen', 'spelers', 'spel', 'categorieen', 'win', 'auto', 'muziek']) await openAndClose(H, n);
  await lobbyPanel(H, 'spel');
  await H.waitForTimeout(320);
  await swipeDown(H);
  await closed(H);
  assert(true, 'a panel can be swiped down');

  // ----- the panels keep what was there, and the settings reach the server -----
  const settings = async () => (await serverHost(H)).room.settings;
  const arrives = async (key, want) => {
    await H.waitForFunction(([k, w]) => JSON.stringify(window.__ttHost.session.room.settings[k]) === w, [key, JSON.stringify(want)], { timeout: 10000 });
    assert(true, `the server has ${key} = ${JSON.stringify(want)}`);
  };
  await lobbyPanel(H, 'uitnodigen');
  assert(await H.getByTestId('room-qr').isVisible() && await H.getByTestId('host-share').isVisible() && await H.getByTestId('host-open-screen').isVisible(), 'Uitnodigen: the big QR code, "Deel" and the big screen');
  await lobbyPanel(H, 'spelers');
  assert(await H.locator('[data-testid^="room-remove-"]').count() === 4 && await H.getByTestId('host-avatar-pick').isVisible(), 'Spelers: the list with the crosses and "Jouw avatar wijzigen"');
  await H.getByTestId('host-avatar-pick').click();
  await H.getByTestId('avatar-sheet').waitFor();
  await H.keyboard.press('Escape');
  await H.getByTestId('avatar-sheet').waitFor({ state: 'detached' });
  assert(await openPanels(H) === 1, 'Escape closes the avatar picker first, the panel stays');
  await closeLobbyPanel(H);

  await lobbyPanel(H, 'win');
  await H.getByTestId('room-disco-win-line2').check();
  await arrives('win', 'line2');
  assert(/2 lijnen/.test(await H.getByTestId('lobby-row-win').textContent()), 'the row says the new choice');
  await lobbyPanel(H, 'auto');
  await H.getByTestId('room-disco-auto').uncheck();
  await arrives('autoReveal', false);
  await H.getByTestId('room-disco-autoplay').check();
  await arrives('autoPlay', true);
  assert(/Automodus/.test(await H.getByTestId('lobby-row-auto').textContent()), '"Vanzelf verder" says Automodus');

  // a server message while a panel is open and scrolled: a player comes in
  await closeLobbyPanel(H);
  await H.setViewportSize({ width: 360, height: 480 });
  await lobbyPanel(H, 'categorieen');
  await H.waitForTimeout(320);
  const at = await H.locator('.hl-panel:not([hidden]) .hl-body').evaluate((e) => { e.scrollTop = 120; return e.scrollTop; });
  assert(at > 0, 'a small screen: the panel scrolls');
  const eva = await phone(browser, rooms);
  await joinRoom(eva.page, server.url, code, 'Eva', { via: 'link' });
  await waitForPlayers(H, 6);
  await H.waitForFunction(() => document.querySelectorAll('[data-testid="lobby-chip"]').length === 6);
  assert(await openPanels(H) === 1 && await H.locator('.hl-panel:not([hidden]) .hl-body').evaluate((e) => e.scrollTop) === at, 'a player comes in: the panel stays open, where it was');
  await H.locator('.dcat[data-cat="decade"]').click(); // the tile: the box lies under its icon
  await H.waitForFunction(() => window.__ttHost.session.room.settings.cats.includes('decade') === document.querySelector('[data-testid="room-dcat-decade"]').checked);
  assert(await openPanels(H) === 1, 'and a setting of its own leaves it open too');
  await closeLobbyPanel(H);
  await H.setViewportSize({ width: 390, height: 844 });

  // ----- the other games -----
  for (const [game, part, label] of [['quiz', 'vragen', 'Quiz'], ['bingo', 'kaart', 'Bingo'], ['timeline', 'doel', 'Tijdlijn']]) {
    await lobbyPanel(H, 'spel');
    await H.getByTestId(`room-game-${game}`).check();
    await arrives('game', game);
    await closeLobbyPanel(H);
    await H.getByTestId(`lobby-row-${part}`).waitFor();
    assert((await H.getByTestId('room-start').textContent()).includes(`Start ${label}`), `the start button: Start ${label}`);
    await atEverySize(H, `${label} lobby`);
    await openAndClose(H, part);
    await lobbyPanel(H, part);
    if (game === 'quiz') {
      await H.getByTestId('room-quiz-time-30').check();
      await H.getByTestId('room-quiz-count-15').check();
      await H.getByTestId('room-quiz-type-year').check();
      await arrives('think', 30);
      await arrives('questions', 15);
      await arrives('qtype', 'year');
      assert(/15 · Jaar · 30 s/.test(await H.getByTestId('lobby-row-vragen').textContent()), 'the row "Vragen" says it all');
    } else if (game === 'bingo') {
      await H.getByTestId('room-size-3').check();
      await arrives('size', 3);
    } else {
      const goal = (await settings()).goal;
      await H.getByTestId('room-goal-minus').click();
      await arrives('goal', goal - 1);
    }
    await closeLobbyPanel(H);
  }
  assert(!host.page.errors.length, `no page errors (${host.page.errors.join('; ')})`);

  // ----- the last choice of "Ik speel mee" is remembered -----
  await H.getByTestId('host-menu-btn').click();
  await H.getByTestId('host-close').click({ delay: 1100 });
  await H.getByTestId('host-setup-form').waitFor();
  assert(await H.getByTestId('host-plays').isChecked(), 'played along: on the next time');
  await createRoom(H, { hostPlays: false });
  await H.getByTestId('host-menu-btn').click();
  await H.getByTestId('host-close').click({ delay: 1100 });
  await H.getByTestId('host-setup-form').waitFor();
  assert(!(await H.getByTestId('host-plays').isChecked()) && !(await H.getByTestId('host-name').isVisible()), 'did not play along: off the next time, no name field');
  await host.context.close();
}

/** Too few songs: the reason stays on the main screen. */
async function tooFew(browser, rooms, server) {
  const host = await phone(browser, rooms, { discoCats: null });
  const deck = JSON.parse(FIXTURE_DECK);
  await host.context.route('**/data/deck.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...deck, cards: deck.cards.slice(0, 10) }) }));
  const H = host.page;
  await H.goto(`${server.url}#/spelleider`);
  await createRoom(H, { hostPlays: true, name: 'Jacco' });
  await H.getByTestId('room-start-why').waitFor();
  assert(await H.getByTestId('room-start').isDisabled() && /Nog 15 nummers nodig/.test(await H.getByTestId('room-start-why').textContent()), 'a deck of 10 songs: start is off and says why');
  assert(/nog 15/.test(await H.getByTestId('lobby-warn-muziek').textContent()), 'and the row "Muziek" says it too');
  await atEverySize(H, 'lobby with too few songs');
  await shot(H, 'host-lobby-too-few');
  await host.context.close();
}

/** Without a room server (PeerJS): the same screen, the server-only things explained. */
async function p2p(browser, server) {
  const signal = await startSignal();
  try {
    const host = await phone(browser, signal);
    const H = host.page;
    await H.goto(`${server.url}#/spelleider`);
    await H.getByTestId('host-setup-form').waitFor();
    await atEverySize(H, 'make a room without a server');
    await createRoom(H);
    await atEverySize(H, 'lobby without a server');
    await lobbyPanel(H, 'spel');
    assert(await H.getByTestId('room-game-disco').isDisabled() && await H.getByTestId('room-quiz-server-only').isVisible(), 'Discobingo and Quiz are off, with the reason');
    await lobbyPanel(H, 'muziek');
    assert(await H.getByTestId('mix-server-only').isVisible(), 'the mix needs the server');
    await lobbyPanel(H, 'uitnodigen');
    assert(await H.getByTestId('room-qr').isVisible() && await H.getByTestId('host-screenbox').count() === 0, 'Uitnodigen: the QR code, no big screen');
  } finally {
    await signal.stop();
  }
}

export default async function run() {
  const server = await startServer();
  const rooms = await startRoomServer();
  const browser = await launch();
  try {
    await lobby(browser, rooms, server);
    await tooFew(browser, rooms, server);
    await p2p(browser, server);
    console.log('\nhost-lobby e2e passed');
  } finally {
    await browser.close();
    server.stop();
    await rooms.stop();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) run().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
