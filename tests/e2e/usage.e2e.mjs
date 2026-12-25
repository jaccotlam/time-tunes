// The usage log in the browser, with the Node room server: the app reports that it was opened
// (test hook for localhost), a game is played, the maker's page #/beheer with a wrong and the
// right key, the log, CSV and logging out, and switching it off in Instellingen.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { launch, startServer, phoneContext, assert, shot } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, reveal, lobbyPanel, closeLobbyPanel, SERVER_KEY } from './multi-helpers.mjs';

const KEY = 'proefsleutel-browsertest';
const USAGE_KEY = 'timetunesr.usage.v1';
const HOOK = 'timetunesr.usageTest.v1';

export default async function run() {
  const server = await startServer();
  process.env.USAGE_KEY_HASH = createHash('sha256').update(KEY).digest('hex');
  const rooms = await startRoomServer();
  delete process.env.USAGE_KEY_HASH;
  const browser = await launch();
  const posts = [];
  const watch = (context) => context.on('request', (r) => { if (r.method() === 'POST' && r.url() === `${rooms.url}/usage`) posts.push(r.postData()); });
  const hooked = async (context) => context.addInitScript((k) => localStorage.setItem(k, 'github'), HOOK);
  const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), USAGE_KEY);
  // past the 30 minutes, then load again: would the app report now?
  const openAgain = async (page) => {
    await page.evaluate((k) => { const v = JSON.parse(localStorage.getItem(k)); if (v?.sentAt) localStorage.setItem(k, JSON.stringify({ ...v, sentAt: 1 })); }, USAGE_KEY);
    await page.reload();
    await page.waitForTimeout(2300);
  };
  try {
    // without the test hook a local copy reports nothing
    const plain = await phone(browser, rooms);
    watch(plain.context);
    await plain.page.goto(server.url);
    await plain.page.getByTestId('screen-start').waitFor();

    const host = await phone(browser, rooms, { seed: 7 });
    watch(host.context);
    await hooked(host.context);
    const H = host.page;
    const answered = H.waitForResponse((r) => r.url() === `${rooms.url}/usage` && r.request().method() === 'POST');
    await H.goto(server.url);
    assert((await answered).status() === 204, 'the app reports that it was opened');
    assert(posts.length === 1, 'and only the hooked phone does (localhost without the hook: nothing)');
    const sent = JSON.parse(posts[0]);
    assert(Object.keys(sent).sort().join() === 'device,host,installed,kind,type,version' && /^[0-9a-f]{10}$/.test(sent.device), `only these fields are sent (${posts[0]})`);
    assert(sent.kind === 'android' && sent.installed === false && /^v3-\d+$/.test(sent.version) && sent.host === 'github', 'kind of device, browser, version, address');
    await H.reload();
    await H.waitForTimeout(2300);
    assert(posts.length === 1, 'within 30 minutes not again');

    await H.goto(`${server.url}#/spelleider`);
    const code = await createRoom(H);
    const P = (await phone(browser, rooms)).page;
    await joinRoom(P, server.url, code, 'Geheimpje');
    await waitForPlayers(H, 1);
    await lobbyPanel(H, 'spel');
    await H.getByTestId('room-game-bingo').check();
    await lobbyPanel(H, 'kaart');
    await H.getByTestId('room-size-3').check();
    await closeLobbyPanel(H);
    await H.getByTestId('room-start').click();
    await P.locator('[data-testid="play-panel"]').waitFor({ timeout: 20000 });
    await reveal(H);
    await P.locator('[data-view="revealed"]').first().waitFor({ timeout: 20000 });
    await H.getByTestId('host-menu-btn').click();
    await H.getByTestId('host-close').click({ delay: 1100 });

    // 60 more openings, so the log has a second page
    for (let i = 0; i < 59; i++) {
      await fetch(`${rooms.url}/usage`, { method: 'POST', body: JSON.stringify({ type: 'open', device: `aaaaaaaa${String(i % 7).padStart(2, '0')}`, kind: 'iphone', installed: true, version: 'v3-18', host: 'workers' }) });
    }

    const admin = await phoneContext(browser, { acceptDownloads: true });
    await admin.addInitScript(([k, v]) => localStorage.setItem(k, v), [SERVER_KEY, JSON.stringify(rooms.url)]);
    const A = await admin.newPage();
    const errors = [];
    A.on('pageerror', (e) => errors.push(e.message));
    await A.goto(server.url);
    await A.getByTestId('screen-start').waitFor();
    assert(await A.locator('a[href="#/beheer"]').count() === 0, 'the app has no link to #/beheer');
    assert(!(await A.evaluate(() => performance.getEntriesByType('resource').some((r) => /beheer/.test(r.name)))), 'its code and style are not loaded before you go there');
    await A.goto(`${server.url}#/beheer`);
    await A.getByTestId('beheer-key').waitFor();
    assert(await A.getByTestId('beheer-key').getAttribute('type') === 'password' && !(await A.getByTestId('beheer-remember').isChecked()), 'key field is a password, "Onthoud" is off');
    await A.getByTestId('beheer-key').fill('verkeerd');
    await A.getByTestId('beheer-submit').click();
    await A.getByTestId('beheer-error').waitFor();
    assert((await A.getByTestId('beheer-error').textContent()) === 'Die sleutel klopt niet.', 'a wrong key gets a clear message');
    await A.getByTestId('beheer-key').fill(KEY);
    await A.getByTestId('beheer-submit').click();
    await A.getByTestId('beheer-summary').waitFor();
    assert(await A.getByTestId('beheer-row').count() === 50, 'the newest 50 rows');
    await A.getByTestId('beheer-more').click();
    await A.waitForFunction(() => document.querySelectorAll('[data-testid="beheer-row"]').length > 50);
    // the end of the game is reported once "Terug" could no longer matter (closing: at once)
    const types = await A.locator('[data-testid="beheer-row"]').evaluateAll((els) => els.map((e) => e.dataset.type));
    for (const t of ['open', 'kamer', 'start', 'einde']) assert(types.includes(t), `the log holds "${t}"`);
    const cell = async (id) => Number(await A.getByTestId(id).textContent());
    assert(await cell('beheer-today-devices') === 8 && await cell('beheer-month-opens') === 60, 'devices and openings counted');
    assert(await cell('beheer-today-rooms') === 1 && await cell('beheer-today-games') === 1 && await cell('beheer-today-players') === 1, 'one room, one game, one player');
    assert(/Bingo[\s\S]*1 potje/.test(await A.getByTestId('beheer-game-bingo').textContent()), 'split per game');
    const text = await A.getByTestId('screen-beheer').textContent();
    assert(!text.includes('Geheimpje') && !text.includes(code), 'no name and no room code on the page');
    const small = await A.locator('.screen-beheer button, .screen-beheer a.icon-btn').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).length);
    assert(small === 0 && await A.evaluate(() => document.documentElement.scrollWidth <= 390), 'tap targets of 44 px, no sideways scrolling');
    await shot(A, 'usage-beheer');
    const download = A.waitForEvent('download');
    await A.getByTestId('beheer-csv').click();
    const csv = readFileSync(await (await download).path(), 'utf8');
    assert(csv.includes('"tijd (NL)";"soort"') && csv.includes('"einde"') && csv.split('\r\n').length > 62, 'CSV with all rows');
    await A.reload();
    await A.getByTestId('beheer-key').waitFor();
    assert(true, 'not remembered: the key is asked again');
    await A.getByTestId('beheer-remember').check();
    await A.getByTestId('beheer-key').fill(KEY);
    await A.getByTestId('beheer-submit').click();
    await A.getByTestId('beheer-summary').waitFor();
    await A.reload();
    await A.getByTestId('beheer-summary').waitFor();
    assert(true, 'remembered: straight to the log after a reload');
    await A.getByTestId('beheer-logout').click();
    await A.getByTestId('beheer-key').waitFor();
    assert(await A.evaluate(() => localStorage.getItem('timetunesr.beheerKey.v1') === null), 'Uitloggen forgets the key');
    assert(errors.length === 0, `no page errors (${errors.join('; ')})`);

    // ---------- off in Instellingen ----------
    await H.goto(`${server.url}#/instellingen`);
    const toggle = H.getByTestId('usage-toggle');
    assert(await toggle.isChecked(), 'counting is on by default');
    await toggle.uncheck();
    assert(JSON.stringify(await stored(H)) === '{"off":true}', 'off: the device number is gone');
    const before = posts.length;
    await H.reload();
    await H.waitForTimeout(2300);
    assert(posts.length === before && !(await H.getByTestId('usage-toggle').isChecked()), 'off stays off, nothing is sent');
    await H.getByTestId('usage-toggle').check();
    await openAgain(H);
    assert(posts.length === before + 1 && JSON.parse(posts.at(-1)).device !== sent.device, 'on again: a new device number');

    const gpc = await phone(browser, rooms);
    watch(gpc.context);
    await hooked(gpc.context);
    await gpc.context.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true }));
    const count = posts.length;
    await gpc.page.goto(`${server.url}#/instellingen`);
    await gpc.page.getByTestId('usage-toggle').waitFor();
    await gpc.page.waitForTimeout(2300);
    assert(posts.length === count && await gpc.page.getByTestId('usage-toggle').isDisabled() && !(await stored(gpc.page)), 'Global Privacy Control: nothing is sent or stored');
  } finally {
    await browser.close();
    await rooms.stop();
    server.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) run().catch((e) => { console.error(e); process.exit(1); });
