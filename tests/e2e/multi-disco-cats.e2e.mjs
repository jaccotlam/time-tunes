// Discobingo with categories chosen by the spelleider, through the Node room server:
//
//  1. the leader's lobby (a phone, 390 px): the catalogue as tiles, the default five ticked;
//     several quick ticks in a row all stick (each builds on the list the leader means, not on
//     an echo of the tick before), the last two can not be unticked, the choice ends up on the
//     server and on the player's lobby ("De vragen") and the big screen's lobby;
//  2. a game with Decennium and Even of oneven jaar only: the Decennium round shows all seven
//     decades as buttons (whatever the music), a right pick stamps a square; the two-button
//     round (Even of oneven) is judged and its truth shown; no horizontal scroll at 390 px.
import { join } from 'node:path';
import { launch, startServer, assert, OUT } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, serverHost, lobbyPanel, closeLobbyPanel } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';
import { decadeOf, DEFAULT_CATS } from '../../app/js/multi/disco.js';

// recent music on purpose: the decade buttons still show the sixties
const TRACKS = Array.from({ length: 30 }, (_, i) => ({
  n: i + 1,
  itunesId: 7700000 + i,
  title: `Nummer ${['een', 'twee', 'drie'][i % 3]} van ${i + 1}`,
  artist: `Band ${i + 1}`,
  year: 1995 + i,
  previewUrl: `https://audio-ssl.itunes.apple.com/fake/c${i}.m4a`,
}));

const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true, animations: 'disabled' });
const pview = (p) => p.evaluate(() => window.__ttRoom?.session?.view || null);
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const serverCats = (H) => H.evaluate(() => window.__ttHost?.session?.room?.settings?.cats || null);

async function catsPhone(browser, rooms, opts = {}, tracks = null) {
  const p = await phone(browser, rooms, { discoCats: null, ...opts });
  await installFakeItunes(p.context);
  if (tracks) {
    await p.context.addInitScript((list) => {
      if (localStorage.getItem('tt.catsInit')) return;
      localStorage.setItem('tt.catsInit', '1');
      localStorage.setItem('timetunesr.playlists.v1', JSON.stringify({ v: 1, lists: [{ id: 'nu', name: 'Recent', tracks: list }] }));
      localStorage.setItem('timetunesr.activeDeck.v1', JSON.stringify('nu'));
    }, tracks);
  }
  return p;
}

/**
 * Tick / untick tiles. The lobby is patched whenever the server echoes a setting, so the lookup
 * and the click happen in one evaluate (never on a detached node, never on the sticky start
 * button that may lie over a tile). `keys`: clicked in quick succession, no waiting in between.
 */
async function clickTiles(H, keys) {
  await H.evaluate((list) => {
    for (const k of list) document.querySelector(`[data-testid="room-dcat-${k}"]`)?.click();
  }, keys);
}
async function untilCats(H, want, label) {
  await H.waitForFunction((w) => {
    const c = window.__ttHost?.session?.room?.settings?.cats;
    const box = document.querySelector('[data-testid="room-dcats-summary"]');
    return c && c.join() === w.join() && box && Number(box.dataset.count) === w.length
      && w.every((k) => document.querySelector(`[data-testid="room-dcat-${k}"]`)?.checked);
  }, want, { timeout: 10000 }).catch(async () => { throw new Error(`ASSERT: ${label}: server has ${JSON.stringify(await serverCats(H))}, want ${JSON.stringify(want)}`); });
  assert(true, label);
}

export default async function run() {
  const rooms = await startRoomServer();
  const server = await startServer();
  const browser = await launch();
  try {
    const host = await catsPhone(browser, rooms, { seed: 7 }, TRACKS);
    const H = host.page;
    await H.goto(`${server.url}#/spelleider`);
    const code = await createRoom(H);
    await lobbyPanel(H, 'categorieen');
    await H.getByTestId('room-dcats').waitFor();
    // the catalogue, the default five
    const tiles = await H.locator('[data-testid^="room-dcat-"]').evaluateAll((els) => els.map((e) => [e.dataset.testid.slice(10), e.checked]));
    assert(tiles.length === 10, `ten category tiles (${tiles.length})`);
    assert(JSON.stringify(tiles.filter(([, on]) => on).map(([k]) => k)) === JSON.stringify(DEFAULT_CATS), `default: ${DEFAULT_CATS.join(', ')}`);
    assert(JSON.stringify(await serverCats(H)) === JSON.stringify(DEFAULT_CATS), 'the room on the server has the default five');
    assert(await H.getByTestId('room-dcats-summary').getAttribute('data-count') === '5', 'summary: 5 categories');
    assert(await noScroll(H), 'leader lobby at 390 px: no horizontal scroll');
    await shot(H, 'dcats-01-leader-lobby');

    // three quick ticks in a row: every one sticks
    await clickTiles(H, ['pivot', 'parity', 'words']);
    await untilCats(H, ['exact', 'artist', 'year', 'title', 'decade', 'pivot', 'words', 'parity'], 'three quick ticks all stick (none undone by an earlier echo)');
    // five quick unticks: down to Decennium and Even of oneven
    await clickTiles(H, ['exact', 'artist', 'year', 'title', 'pivot', 'words']);
    await untilCats(H, ['decade', 'parity'], 'six quick unticks all stick: Decennium and Even of oneven left');
    assert(await H.getByTestId('room-dcat-decade').isDisabled() && await H.getByTestId('room-dcat-parity').isDisabled(), 'the last two can not be unticked (minimum 2)');
    assert(/2 categorieën: 12 vakjes per kleur/.test(await H.getByTestId('room-dcats-summary').textContent()), 'summary: 12 squares per colour');
    const stored = await H.evaluate(() => JSON.parse(localStorage.getItem('timetunesr.multiSettings.v1')));
    assert(JSON.stringify(stored.cats) === JSON.stringify(['decade', 'parity']), 'the choice is kept as the lobby\'s last settings');
    await shot(H, 'dcats-02-leader-lobby-two');

    // the player and the big screen see the choice
    const P = (await catsPhone(browser, rooms)).page;
    await joinRoom(P, server.url, code, 'Anouk', { via: 'link' });
    // Bram answers last each round, so the automatic reveal waits until Anouk changed her answer
    const B = (await catsPhone(browser, rooms, { viewport: { width: 360, height: 640 } })).page;
    await joinRoom(B, server.url, code, 'Bram', { via: 'link' });
    await waitForPlayers(H, 2);
    await P.locator('[data-testid="lobby-cats"][data-count="2"]').waitFor();
    const chips = await P.locator('[data-testid="lobby-cats"] .cat-chip').evaluateAll((els) => els.map((e) => e.dataset.cat));
    assert(JSON.stringify(chips) === JSON.stringify(['decade', 'parity']), `the player's lobby names the two categories (${chips})`);
    assert(await noScroll(P), 'player lobby at 390 px: no horizontal scroll');
    await shot(P, 'dcats-03-player-lobby');
    const tv = await phone(browser, rooms, { viewport: { width: 1280, height: 720 }, isMobile: false, hasTouch: false });
    await tv.page.goto(`${server.url}#/scherm/${code}`);
    await tv.page.locator('[data-testid="screen-game"] .sl-cat').first().waitFor({ timeout: 15000 });
    const tvCats = await tv.page.locator('[data-testid="screen-game"] .sl-cat').count();
    assert(tvCats === 2, `the big screen's lobby shows the two categories (${tvCats})`);
    await shot(tv.page, 'dcats-04-screen-lobby');

    // the game: Decennium and Even of oneven only
    await closeLobbyPanel(H);
    await H.getByTestId('room-start').click();
    let decadeDone = false;
    let pairDone = false;
    for (let round = 1; round <= 6 && !(decadeDone && pairDone); round++) {
      await P.waitForFunction((r) => window.__ttRoom?.session?.view?.phase === 'answering' && window.__ttRoom.session.view.game.round === r, round, { timeout: 30000 });
      await P.locator('[data-testid="disco-moment"][data-moment="question"]').waitFor({ timeout: 20000 });
      const v = await pview(P);
      const cat = v.game.disco.cat;
      assert(JSON.stringify(v.game.disco.cats) === JSON.stringify(['decade', 'parity']), 'the game carries the chosen categories');
      assert(v.game.mine.card.filter((k) => k === 'decade').length === 12 && v.game.mine.card.filter((k) => k === 'parity').length === 12, 'the card: 12 squares of each');
      await H.waitForFunction((r) => window.__ttHost?.session?.room?.game?.round === r && !!window.__ttHost.session.currentSong(), round);
      const song = (await serverHost(H)).song;
      const picks = P.locator('[data-testid="disco-picks"] [data-testid^="disco-pick-"]');
      const labels = await picks.evaluateAll((els) => els.map((e) => e.textContent.trim()));
      let right;
      if (cat === 'decade') {
        assert(labels.length === 7 && labels[0] === 'Jaren 60 of ouder' && labels[6] === 'Jaren 20 (2020+)', `Decennium: all seven decades, also with only recent music (${labels.join(' | ')})`);
        right = decadeOf(song.year);
        await shot(P, 'dcats-05-phone-decade');
      } else {
        assert(JSON.stringify(labels) === JSON.stringify(['Even jaar', 'Oneven jaar']), `Even of oneven: two buttons (${labels})`);
        right = song.year % 2 === 0 ? 'even' : 'odd';
        await shot(P, 'dcats-06-phone-parity');
      }
      assert(await noScroll(P), `${cat} at 390 px: no horizontal scroll`);
      // a wrong tap first, then the right one: the answer changes until the reveal
      const wrong = cat === 'decade' ? (right === '60' ? '70' : '60') : right === 'even' ? 'odd' : 'even';
      await P.evaluate((w) => document.querySelector(`[data-testid="disco-pick-${w}"]`)?.click(), wrong);
      await P.waitForFunction((w) => window.__ttRoom?.session?.view?.game?.answer?.pick === w, wrong);
      await P.getByTestId('disco-edit').click();
      await P.evaluate((w) => document.querySelector(`[data-testid="disco-pick-${w}"]`)?.click(), right);
      await P.waitForFunction((w) => window.__ttRoom?.session?.view?.game?.answer?.pick === w, right);
      assert(true, `${cat}: tapped "${wrong}", then changed to the right "${right}"`);
      await B.locator('[data-testid="disco-moment"][data-moment="question"]').waitFor({ timeout: 20000 });
      assert(await noScroll(B), `${cat} at 360×640: no horizontal scroll`);
      if (cat === 'decade') await shot(B, 'dcats-05b-phone-decade-small');
      await B.getByTestId('disco-pass').click();
      // everybody answered: the result comes by itself (default on)
      await P.waitForFunction(() => window.__ttRoom?.session?.view?.phase === 'revealed', null, { timeout: 15000 });
      const rv = await pview(P);
      assert(rv.game.reveal.mine.verdict === 'right' && rv.game.reveal.mine.doubt === false, `${cat}: right, and never a doubt`);
      assert(rv.game.disco.truth, `${cat}: the truth after the reveal (${rv.game.disco.truth})`);
      await P.locator('[data-testid="disco-verdict"][data-verdict="right"]').waitFor({ timeout: 10000 });
      const explain = await P.getByTestId('disco-verdict-explain').textContent();
      assert(new RegExp(`^Jij koos .+; .*${song.year}`).test(explain.trim()), `the verdict says what was picked and the year: "${explain.trim()}"`);
      if (cat === 'decade') await shot(P, 'dcats-07-phone-decade-right');
      // the stamp
      await P.locator('[data-testid="disco-moment"][data-moment="choose"]').waitFor({ timeout: 10000 });
      const choosable = (await pview(P)).game.disco.choosable;
      assert(choosable.length > 0, `${cat}: squares to stamp`);
      await P.locator(`[data-testid="disco-card"] [data-testid="disco-sq-${choosable[0]}"]`).click();
      await P.waitForFunction((i) => window.__ttRoom?.session?.view?.game?.disco?.choice === i, choosable[0]);
      await H.waitForFunction((i) => window.__ttHost?.session?.spectatorView()?.game?.disco?.chips?.every((c) => c.state === 'placed'), null, { timeout: 10000 });
      const mine = (await pview(P)).game.mine;
      assert(mine.marks[choosable[0]] != null && mine.card[choosable[0]] === cat, `${cat}: a right pick stamped a ${cat} square`);
      await tv.page.locator('[data-testid="screen-truth"]').waitFor({ timeout: 10000 });
      if (cat === 'parity') await shot(tv.page, 'dcats-08-screen-parity-result');
      if (cat === 'decade') decadeDone = true; else pairDone = true;
      if (decadeDone && pairDone) break;
      await H.getByTestId('room-next').click();
    }
    assert(decadeDone && pairDone, 'a Decennium round and an Even-of-oneven round were played');
    for (const pg of [H, P, B, tv.page]) assert(!pg.errors.length, `no page errors: ${pg.errors.join(' | ')}`);
  } finally {
    await browser.close();
    server.stop();
    await rooms.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
