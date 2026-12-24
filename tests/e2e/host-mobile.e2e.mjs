// The spelleider's phone during a game (390 px, touch): a tap by accident does no harm.
//
//  1. Discobingo: a double tap on Onthul, revealing while somebody is still busy (second tap),
//     "Terug" after the next round (host, player and tv go back together, the music too), the
//     menu, the screen lock, removing a player with "Toch niet", closing by holding.
//  2. Quiz: "Terug" after the start, a new game and "Ander spel kiezen" from the winner screen;
//     back to the room from the start screen.
//  3. Discobingo: the bingo stop appears under a thumb that meant "Draai"; "Terug" after going on
//     and after stopping; Automodus with "Wacht".
//  4. Without a room server (PeerJS): "Terug" works there too.
import { startServer, launch, assert } from './helpers.mjs';
import { startRoomServer, startSignal, phone, createRoom, joinRoom, waitForPlayers, serverHost } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';
import { LINES } from '../../app/js/multi/disco.js';
import { pathToFileURL } from 'node:url';

const W = 390;
const A1 = ['Blauwe', 'Gouden', 'Rode', 'Stille', 'Wilde', 'Zilveren', 'Zwarte', 'Kleine', 'Grote', 'Late'];
const A2 = ['Draaiers', 'Fietsers', 'Molens', 'Schaatsers', 'Bakkers', 'Stromen', 'Dromers', 'Zeilers', 'Vissers', 'Dansers'];
const T1 = ['Dansen', 'Zingen', 'Vliegen', 'Dromen', 'Lopen', 'Zwemmen'];
const T2 = ['onder', 'boven', 'naast', 'langs', 'tussen', 'achter', 'voorbij'];
const T3 = ['de sterren', 'het water', 'de regen', 'mijn straat', 'de maan'];
const TRACKS = Array.from({ length: 80 }, (_, i) => ({
  n: i + 1, itunesId: 8100000 + i, title: `${T1[i % 6]} ${T2[i % 7]} ${T3[i % 5]}`, artist: `${A1[i % 10]} ${A2[(i * 3 + Math.floor(i / 10)) % 10]}`,
  year: 1960 + ((i * 7) % 62), previewUrl: `https://audio-ssl.itunes.apple.com/fake/p${i}.m4a`,
}));

const until = (H, fn, arg) => H.waitForFunction(fn, arg, { timeout: 20000 });
const phase = (H, p, r = null) => until(H, ([want, round]) => { const x = window.__ttHost?.session?.room; return x?.phase === want && (round == null || x.game.round === round); }, [p, r]);
const state = (H) => H.evaluate(() => { const r = window.__ttHost.session.room; return r ? { phase: r.phase, round: r.game?.round, players: r.players.length } : null; });
/** The main buttons react again (they are off for a moment after a change). */
const settled = (H) => until(H, () => !document.querySelector('[data-region="cta"].is-settling'));
const middle = async (H, id) => { const b = await H.getByTestId(id).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const undo = async (H) => { await settled(H); await H.getByTestId('host-undo-btn').click(); };
const fits = async (H, what) => assert(await H.evaluate((w) => document.documentElement.scrollWidth <= w, W), `${what}: no sideways scrolling at ${W} px`);
async function hold(H, id, ms = 1150) {
  const [x, y] = await middle(H, id);
  await H.mouse.move(x, y);
  await H.mouse.down();
  await H.waitForTimeout(ms);
  await H.mouse.up();
}

/** A room with a playlist of 80 songs and the named players. */
async function setup(ctx, game, names, settings = {}) {
  const host = await phone(ctx.browser, ctx.rooms, { seed: 7 });
  await installFakeItunes(host.context);
  await host.context.addInitScript(([tracks, g, more]) => {
    try {
      if (localStorage.getItem('test.ready')) return; // a reload keeps what the app stored
      localStorage.setItem('test.ready', '1');
      localStorage.setItem('timetunesr.playlists.v1', JSON.stringify({ v: 1, lists: [{ id: 'feest', name: 'Feestmix', tracks }] }));
      localStorage.setItem('timetunesr.activeDeck.v1', JSON.stringify('feest'));
      localStorage.setItem('timetunesr.multiDiscoDefault.v1', 'true');
      localStorage.setItem('timetunesr.multiSettings.v1', JSON.stringify({ game: g, cats: ['exact', 'artist', 'year', 'title'], goal: 4, ...more }));
    } catch { /* ignore */ }
  }, [TRACKS, game, settings]);
  const H = host.page;
  await H.goto(`${ctx.server.url}#/spelleider`);
  const code = await createRoom(H);
  const players = [];
  for (const n of names) {
    const p = await phone(ctx.browser, ctx.rooms, {});
    await joinRoom(p.page, ctx.server.url, code, n, { via: 'link' });
    players.push(p);
  }
  await waitForPlayers(H, names.length);
  const all = [host, ...players];
  return {
    H, code, P: players.map((p) => p.page),
    async done(what) {
      const errors = all.flatMap((p) => p.page.errors);
      assert(errors.length === 0, `${what}: no page errors (${errors.join('; ')})`);
      for (const p of all) await p.context.close();
    },
  };
}

const playerAt = (p, want, round) => p.waitForFunction(([w, r]) => { const v = window.__ttRoom?.session?.view; return v?.phase === w && v.game?.round === r; }, [want, round], { timeout: 20000 });
/** An answer for this round: right with `song`, else a wrong one. */
async function answer(p, round, song = null) {
  await playerAt(p, 'answering', round);
  await p.evaluate((s) => {
    const cat = window.__ttRoom.session.view.game.disco.cat;
    const yearly = cat === 'year' || cat === 'exact';
    window.__ttRoom.session.answer(s ? (yearly ? { guess: s.year } : { text: cat === 'artist' ? s.artist : s.title }) : yearly ? { guess: 1901 } : { text: 'zzz' });
  }, song);
}

async function mishaps(ctx) {
  const { H, P, code, done } = await setup(ctx, 'disco', ['Anouk', 'Bram', 'Cas'], { autoReveal: false });
  const tv = await phone(ctx.browser, ctx.rooms, { viewport: { width: 1280, height: 720 }, isMobile: false, hasTouch: false });
  const D = tv.page;
  await D.goto(`${ctx.server.url}#/scherm/${code}`);
  const tvAt = (want, round) => D.waitForFunction(([w, r]) => { const v = window.__ttScreen?.session?.view; return v?.phase === w && v.game?.round === r; }, [want, round], { timeout: 20000 });

  // ----- Onthul: twice in a row by accident, nobody ready -----
  await H.getByTestId('room-start').click();
  await phase(H, 'answering', 1);
  await settled(H);
  await fits(H, 'answering');
  const reveal = H.getByTestId('room-reveal');
  let [x, y] = await middle(H, 'room-reveal');
  await H.touchscreen.tap(x, y);
  await H.waitForTimeout(80);
  await H.touchscreen.tap(x, y);
  await H.waitForTimeout(400);
  assert((await state(H)).phase === 'answering' && await reveal.getAttribute('data-armed') === 'true', 'a double tap on Onthul while nobody is ready: the answer stays hidden, the button asks again');
  await until(H, () => !document.querySelector('[data-testid="room-reveal"][data-armed]'));
  assert(true, 'and after a few seconds the button is as before');
  await answer(P[0], 1);
  await answer(P[1], 1);
  await until(H, () => document.querySelector('[data-testid="room-answered"]')?.dataset.done === '2');
  await H.touchscreen.tap(x, y);
  await H.locator('[data-testid="room-reveal"][data-armed="true"]').waitFor();
  assert((await reveal.innerText()).includes('Cas is nog bezig'), 'one player busy: the button names who');
  await answer(P[2], 1);
  await H.locator('[data-testid="room-reveal"][data-ready="true"]:not([data-armed])').waitFor();
  await settled(H);

  // ----- everybody ready: the second tap of a double tap does not skip the result -----
  [x, y] = await middle(H, 'room-reveal');
  await H.touchscreen.tap(x, y);
  await H.waitForTimeout(80);
  await H.touchscreen.tap(x, y);
  await phase(H, 'revealed', 1);
  await H.waitForTimeout(1200);
  assert((await state(H)).phase === 'revealed' && (await state(H)).round === 1, 'a double tap on Onthul with everybody ready: the result stays, no next song');

  // ----- "Terug" after the next round: everybody goes back -----
  await settled(H);
  await H.getByTestId('room-next').click();
  await phase(H, 'answering', 2);
  await Promise.all([playerAt(P[0], 'answering', 2), tvAt('answering', 2)]);
  assert((await H.getByTestId('host-undo').innerText()).includes('Ronde 2 gestart'), 'the bar says what happened: Ronde 2 gestart');
  await undo(H);
  await Promise.all([phase(H, 'revealed', 1), playerAt(P[0], 'revealed', 1), tvAt('revealed', 1)]);
  assert(true, 'Terug: the host, a player and the tv are back at the result of round 1');
  assert(await H.getByTestId('host-undo').count() === 0, 'the bar is gone');
  await until(H, () => { const a = document.getElementById('player'); return !!a && !a.paused; });
  assert(true, 'the song of round 1 plays again');
  await P[0].locator('[data-moment]').first().waitFor();

  // ----- the menu -----
  await settled(H);
  await H.getByTestId('host-menu-btn').click();
  await fits(H, 'the menu');
  assert(await H.evaluate(() => document.activeElement?.dataset.testid) === 'host-menu-close', 'the menu takes the focus');
  await H.keyboard.press('Escape');
  assert(await H.getByTestId('host-menu').count() === 0 && await H.evaluate(() => document.activeElement?.dataset.testid) === 'host-menu-btn', 'Escape closes it and gives the focus back');
  await H.getByTestId('host-menu-btn').click();
  await H.getByTestId('host-stop').click();
  await phase(H, 'lobby');
  await undo(H);
  await phase(H, 'revealed', 1);
  assert(true, 'Stop dit potje, then Terug: back in the game');

  // ----- the screen lock -----
  await settled(H);
  await H.getByTestId('room-next').click();
  await phase(H, 'answering', 2);
  await H.getByTestId('host-menu-btn').click();
  await H.getByTestId('host-lock').click();
  await H.getByTestId('host-locked').waitFor();
  await fits(H, 'the lock');
  await H.touchscreen.tap(W / 2, 760);
  await H.getByTestId('host-unlock').click();
  assert(await H.getByTestId('host-locked').count() === 1 && (await state(H)).phase === 'answering', 'locked: taps do nothing, a short tap does not unlock');
  await answer(P[0], 2);
  await until(H, () => document.querySelector('[data-testid="host-locked-line"]')?.textContent.includes('1 van 3'));
  assert(true, 'the lock counts the answers along');
  await hold(H, 'host-unlock');
  await H.getByTestId('host-locked').waitFor({ state: 'detached' });
  assert(true, 'press and hold unlocks');

  // ----- removing a player -----
  await H.getByTestId('host-menu-btn').click();
  await H.getByTestId('room-remove-2').click();
  await H.getByTestId('host-menu-close').click();
  await H.getByTestId('host-undo-btn').click();
  await H.waitForTimeout(5600); // longer than the delay of a removal
  assert((await state(H)).players === 3, 'Verwijder, then Toch niet: Cas stays');
  await H.getByTestId('host-menu-btn').click();
  await H.getByTestId('room-remove-2').click();
  await until(H, () => window.__ttHost.session.room.players.length === 2);
  assert(true, 'without Toch niet Cas is out after a few seconds');

  // ----- closing the room -----
  await H.getByTestId('host-close').click();
  await hold(H, 'host-close', 400);
  assert((await state(H))?.phase === 'answering', 'a short tap or half a hold does not close the room');
  await hold(H, 'host-close');
  await H.getByTestId('host-setup-form').waitFor();
  assert(true, 'press and hold closes the room');
  await done('Discobingo');
  assert(tv.page.errors.length === 0, `the tv: no page errors (${tv.page.errors.join('; ')})`);
  await tv.context.close();
}

async function quizBack(ctx) {
  const { H, P, code, done } = await setup(ctx, 'quiz', ['Anouk', 'Bram']);
  await H.getByTestId('room-start').click();
  await phase(H, 'answering', 1);
  await undo(H);
  await phase(H, 'lobby');
  await P[0].locator('[data-view="lobby"]').first().waitFor();
  assert(true, 'quiz: Terug after the start: everybody is back in the lobby');
  await settled(H);
  await H.getByTestId('room-start').click();
  const { questions } = await H.evaluate(() => window.__ttHost.session.room.settings);
  for (let i = 1; i <= questions; i++) {
    await phase(H, 'answering', i);
    await settled(H);
    await H.getByTestId('room-reveal').click();
    await H.locator('[data-testid="room-reveal"][data-armed="true"]').click();
    await phase(H, 'revealed', i);
    await settled(H);
    await H.getByTestId('room-next').click();
  }
  await phase(H, 'won');
  assert((await H.getByTestId('host-undo').innerText()).includes('Naar de uitslag'), 'quiz: the winner screen can be taken back too');
  await settled(H);
  await H.getByTestId('room-again').click();
  await phase(H, 'answering', 1);
  await undo(H);
  await phase(H, 'won');
  assert(true, 'quiz: Terug after Nog een potje: the result is back');
  // the start screen shows the way back to the room
  await H.goto(`${ctx.server.url}#/`);
  assert((await H.getByTestId('start-resume-room').innerText()).includes(code), 'the start screen names the open room');
  await H.getByTestId('start-resume-room').click();
  await phase(H, 'won');
  await settled(H);
  await H.getByTestId('room-to-lobby').click();
  await phase(H, 'lobby');
  assert((await H.getByTestId('host-undo').innerText()).includes('Uitslag gesloten'), 'Ander spel kiezen by accident: the bar offers the result');
  await undo(H);
  await phase(H, 'won');
  await H.locator('[data-testid="screen-room-host"][data-view="won"]').waitFor();
  assert(true, 'and the result is back');
  await H.getByTestId('host-undo').waitFor({ state: 'detached', timeout: 12000 });
  await done('Quiz');
}

async function bingoStop(ctx) {
  const { H, P, done } = await setup(ctx, 'disco', ['Anouk', 'Bram'], { autoReveal: false, win: 'line1' });
  await H.getByTestId('room-start').click();
  let stopped = false;
  for (let round = 1; round <= 14 && !stopped; round++) {
    await phase(H, 'answering', round);
    const { song } = await serverHost(H);
    for (const p of P) await answer(p, round, song);
    await H.locator('[data-testid="room-reveal"][data-ready="true"]').waitFor();
    await settled(H);
    await H.getByTestId('room-reveal').click();
    await phase(H, 'revealed', round);
    await settled(H);
    const [x, y] = await middle(H, 'room-next');
    for (const p of P) {
      await playerAt(p, 'revealed', round);
      const g = await p.evaluate(() => window.__ttRoom.session.view.game);
      if (!g.disco.choosable?.length || g.disco.choice != null) continue;
      const score = (c) => Math.max(...LINES.filter((l) => l.includes(c)).map((l) => l.filter((q) => g.mine.marks[q] != null).length));
      const best = g.disco.choosable.reduce((a, b) => (score(b) > score(a) ? b : a));
      await p.evaluate((c) => window.__ttRoom.session.stamp(c), best);
      await p.waitForFunction((c) => window.__ttRoom.session.view.game.disco.choice === c, best);
    }
    await H.waitForTimeout(150);
    stopped = await H.evaluate(() => !!window.__ttHost.session.spectatorView().game.disco.bingo);
    if (stopped) {
      await H.mouse.click(x, y); // the thumb that meant "Draai de discobal"
      await H.waitForTimeout(300);
      assert((await state(H)).phase === 'revealed' && (await state(H)).round === round, 'the bingo stop comes up just under a tap: nothing is chosen');
      break;
    }
    await settled(H);
    await H.getByTestId('room-next').click();
  }
  assert(stopped, 'the game reached a bingo stop');
  await fits(H, 'the bingo stop');
  await settled(H);
  await H.locator('[data-testid^="disco-go-"]').first().click();
  await phase(H, 'answering');
  await undo(H);
  await phase(H, 'revealed');
  await H.getByTestId('disco-bingo-stop').waitFor();
  assert(true, 'Terug after going on: the bingo stop is back');
  await settled(H);
  await H.getByTestId('disco-finish').click();
  await phase(H, 'won');
  await undo(H);
  await phase(H, 'revealed');
  await H.getByTestId('disco-bingo-stop').waitFor();
  assert(true, 'Terug after stopping: the bingo stop is back, not the prizes');

  // ----- Automodus: "Wacht" -----
  await settled(H);
  await H.getByTestId('disco-finish').click();
  await phase(H, 'won');
  await settled(H);
  await H.getByTestId('room-again').click();
  await phase(H, 'answering', 1);
  await H.getByTestId('disco-autoplay').check();
  for (const p of P) await answer(p, 1);
  await H.locator('[data-testid="room-reveal"][data-ready="true"]').waitFor();
  await settled(H);
  await H.getByTestId('room-reveal').click();
  await phase(H, 'revealed', 1);
  await H.getByTestId('disco-hold-next').click();
  await H.getByTestId('disco-next-held').waitFor();
  await H.waitForTimeout(6800); // longer than Automodus keeps a result in view
  assert((await state(H)).round === 1 && (await state(H)).phase === 'revealed', 'Wacht: Automodus does not start the next song');
  await done('the bingo stop');
}

async function withoutServer(ctx) {
  const signal = await startSignal();
  try {
    const host = await phone(ctx.browser, signal, { seed: 7 });
    const H = host.page;
    const at = (v) => H.locator(`[data-testid="screen-room-host"][data-view="${v}"]`).waitFor({ timeout: 20000 });
    await H.goto(`${ctx.server.url}#/spelleider`);
    const code = await createRoom(H);
    const p = await phone(ctx.browser, signal, {});
    await joinRoom(p.page, ctx.server.url, code, 'Anouk', { via: 'link' });
    await waitForPlayers(H, 1);
    await H.getByTestId('room-start').click();
    await at('answering');
    await undo(H);
    await at('lobby');
    await settled(H);
    await H.getByTestId('room-start').click();
    await at('answering');
    await settled(H);
    await H.getByTestId('room-reveal').click();
    await H.locator('[data-testid="room-reveal"][data-armed="true"]').click();
    await at('revealed');
    await settled(H);
    await H.getByTestId('room-next').click();
    await at('answering');
    await undo(H);
    await at('revealed');
    await p.page.locator('[data-testid="screen-room-player"][data-view="revealed"]').waitFor({ timeout: 20000 });
    assert(true, 'without a room server: Terug after the start and after the next round');
    assert(H.errors.length === 0 && p.page.errors.length === 0, `without a room server: no page errors (${[...H.errors, ...p.page.errors].join('; ')})`);
    await host.context.close();
    await p.context.close();
  } finally {
    await signal.stop();
  }
}

export default async function run() {
  const ctx = { rooms: await startRoomServer(), server: await startServer(), browser: await launch() };
  try {
    for (const part of [mishaps, quizBack, bingoStop, withoutServer]) await part(ctx);
  } finally {
    await ctx.browser.close();
    ctx.server.stop();
    await ctx.rooms.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
