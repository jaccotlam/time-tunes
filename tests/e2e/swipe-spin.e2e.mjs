// Discobingo, the spelleider throws the disco ball instead of tapping "Draai de discobal".
//
//  1. Phone (390 px, real touch events): a soft swipe and the click after it do nothing, a swipe
//     right (button) and left (ball in the strip) start exactly one round, a tap still works,
//     the next round starting by itself while the ball is held, the server gone.
//  2. Laptop (1280 and 1440 px, mouse): hover, a slow drag does nothing, a throw starts one
//     round, a plain click on the ball starts nothing.
// Screenshots go to $E2E_OUT (default tests/e2e/out/).
import { startServer, launch, assert } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const OUT = process.env.E2E_OUT || join(dirname(fileURLToPath(import.meta.url)), 'out');
const TRACKS = Array.from({ length: 80 }, (_, i) => ({
  n: i + 1, itunesId: 8100000 + i, title: `Lied ${i}`, artist: `Band ${i}`,
  year: 1960 + ((i * 7) % 62), previewUrl: `https://audio-ssl.itunes.apple.com/fake/p${i}.m4a`,
}));
const BTN = '[data-testid="room-next"]';
const BALL = '.disco-stage-host .disco-ball-box';
const DESKTOP_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

/** A Discobingo room with one player; `extra` = context options of the spelleider. */
async function setup(ctx, extra = {}) {
  const host = await phone(ctx.browser, ctx.rooms, { seed: 7, ...extra });
  await installFakeItunes(host.context);
  await host.context.addInitScript((tracks) => {
    try {
      if (localStorage.getItem('test.ready')) return;
      localStorage.setItem('test.ready', '1');
      localStorage.setItem('timetunesr.playlists.v1', JSON.stringify({ v: 1, lists: [{ id: 'feest', name: 'Feestmix', tracks }] }));
      localStorage.setItem('timetunesr.activeDeck.v1', JSON.stringify('feest'));
      localStorage.setItem('timetunesr.multiDiscoDefault.v1', 'true');
      localStorage.setItem('timetunesr.multiSettings.v1', JSON.stringify({ game: 'disco', cats: ['exact', 'artist', 'year', 'title'], goal: 4, autoReveal: false }));
    } catch { /* ignore */ }
  }, TRACKS);
  const H = host.page;
  await H.goto(`${ctx.server.url}#/spelleider`);
  const code = await createRoom(H);
  const player = await phone(ctx.browser, ctx.rooms, {});
  await joinRoom(player.page, ctx.server.url, code, 'Anouk', { via: 'link' });
  await waitForPlayers(H, 1);
  await H.getByTestId('room-start').click();

  const round = () => H.evaluate(() => window.__ttHost.session.room.game.round);
  const layers = () => H.locator('.swipe-spin').count();
  /** To the result of the running round, with the button ready. */
  async function reveal() {
    await H.locator('[data-testid="disco-stage"][data-state="landed"]').waitFor({ timeout: 20000 });
    await H.waitForFunction(() => !document.querySelector('[data-region="cta"].is-settling'));
    await H.getByTestId('room-reveal').click();
    const armed = H.locator('[data-testid="room-reveal"][data-armed="true"]');
    await H.waitForTimeout(800);
    if (await armed.count()) await armed.click();
    await H.locator(`${BTN}[data-state="spin"]`).waitFor({ timeout: 20000 });
    await H.waitForFunction(() => !document.querySelector('[data-region="cta"].is-settling'));
    await H.evaluate(() => scrollTo(0, 0));
  }
  const centre = async (sel) => { const b = await H.locator(sel).first().boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  /** Nothing happens (waited long enough for a round to have arrived). */
  async function stays(r, what) {
    await H.waitForTimeout(600);
    assert(await round() === r && await layers() === 0, what);
  }
  async function starts(r, what) {
    await H.waitForFunction((n) => window.__ttHost.session.room.game.round === n, r + 1, { timeout: 10000 });
    await H.waitForTimeout(900);
    assert(await round() === r + 1 && await layers() === 0, what);
  }
  const shot = (name) => H.screenshot({ path: join(OUT, `swipe-${name}.png`) });
  return {
    H, round, layers, reveal, centre, stays, starts, shot,
    async done(what) {
      const errors = [host, player].flatMap((p) => p.page.errors);
      assert(errors.length === 0, `${what}: no page errors (${errors.join('; ')})`);
      await host.context.close();
      await player.context.close();
    },
  };
}

async function onThePhone(ctx) {
  const T = await setup(ctx);
  const { H } = T;
  const cdp = await H.context().newCDPSession(H);
  const touch = (type, x, y, at = null) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }], ...(at ? { timestamp: at / 1000 } : {}) });
  /** The events carry their own times: the speed is the one asked for, however busy this computer is. */
  async function swipe(from, dx, ms, { lift = true, dy = 0 } = {}) {
    const t0 = Date.now();
    const sent = [touch('touchStart', from.x, from.y, t0)];
    const n = Math.max(3, Math.round(ms / 16));
    for (let i = 1; i <= n; i++) { await H.waitForTimeout(ms / n); sent.push(touch('touchMove', from.x + (dx * i) / n, from.y + (dy * i) / n, t0 + (ms * i) / n)); }
    if (lift) sent.push(touch('touchEnd', 0, 0, t0 + ms));
    await Promise.all(sent);
  }

  await T.reveal();
  assert((await H.locator(BTN).boundingBox()).height <= 74, 'the button is not taller than 74 px');
  let r = await T.round();
  let b = await T.centre(BTN);
  await swipe(b, 60, 600);
  await T.stays(r, 'phone: a soft swipe starts nothing, nor does the click after it');
  await swipe(b, 4, 200, { dy: -250 });
  await T.stays(r, 'phone: a vertical swipe from the button starts nothing');
  assert(await H.evaluate(() => scrollY) > 0, 'phone: a vertical swipe from the button scrolls');
  await H.evaluate(() => scrollTo(0, 0));
  await H.waitForTimeout(400);

  await swipe({ x: b.x - 130, y: b.y }, 260, 140, { lift: false });
  await H.waitForTimeout(300);
  await T.shot('390-held');
  await touch('touchEnd');
  // 260 px is more than 55% of the screen: that throw counted
  await T.starts(r, 'phone: a swipe to the right on the button starts exactly one round');

  await T.reveal();
  r = await T.round();
  const ball = await T.centre(BALL);
  await swipe({ x: ball.x + 30, y: ball.y }, -75, 80);
  await T.starts(r, 'phone: a swipe to the left on the ball in the strip starts exactly one round');

  await T.reveal();
  r = await T.round();
  await H.locator(BTN).tap();
  await T.starts(r, 'phone: a tap on the button still works');

  await T.reveal();
  r = await T.round();
  b = await T.centre(BTN);
  await swipe({ x: b.x - 100, y: b.y }, 120, 100, { lift: false });
  await H.evaluate(() => window.__ttHost.session.next()); // as Automodus would
  await H.waitForTimeout(700);
  assert(await T.layers() === 0, 'phone: the next round starting while the ball is held takes the big ball away');
  await touch('touchEnd');
  await T.starts(r, 'phone: and letting go does not start another one');

  await T.reveal();
  b = await T.centre(BTN);
  await ctx.rooms.stop();
  await swipe({ x: b.x - 100, y: b.y }, 200, 100);
  await H.waitForTimeout(3200);
  assert(await T.layers() === 0, 'phone: without a server the big ball goes away again');
  await ctx.rooms.start();
  await T.done('phone');
}

async function onALaptop(ctx, width, height) {
  const T = await setup(ctx, { viewport: { width, height }, isMobile: false, hasTouch: false, userAgent: DESKTOP_AGENT });
  const { H } = T;
  const cdp = await H.context().newCDPSession(H);
  /**
   * Press, move and (with `lift`) let go. The events carry their own times, `ms` apart from first
   * to last: the speed the app measures is the one asked for, however busy this computer is.
   */
  async function drag(from, dx, ms, { lift = false } = {}) {
    await H.mouse.move(from.x, from.y);
    const n = Math.max(3, Math.round(ms / 16));
    const t0 = Date.now();
    const mouse = (type, i) => cdp.send('Input.dispatchMouseEvent', {
      type, x: from.x + (dx * i) / n, y: from.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, timestamp: (t0 + (ms * i) / n) / 1000,
    });
    const sent = [mouse('mousePressed', 0)];
    for (let i = 1; i <= n; i++) { await H.waitForTimeout(ms / n); sent.push(mouse('mouseMoved', i)); }
    if (lift) sent.push(mouse('mouseReleased', n));
    await Promise.all(sent);
    // held still, then let go: at the place and the moment it happens
    return () => cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + dx, y: from.y, button: 'left', buttons: 0, clickCount: 1 });
  }

  await T.reveal();
  let r = await T.round();
  const ball = await T.centre(BALL);
  await H.mouse.move(ball.x + 20, ball.y);
  await H.getByTestId('swipe-spin-tip').waitFor();
  await H.waitForTimeout(300);
  await T.shot(`${width}-hover`);
  await H.mouse.down();
  await H.mouse.up();
  await T.stays(r, `${width}: a plain click on the ball starts nothing`);
  assert(await H.getByTestId('swipe-spin-tip').textContent() === 'Sleep en gooi', `${width}: it says how to`);

  const letGo = await drag(ball, 120, 700);
  await T.shot(`${width}-drag`);
  await letGo();
  await T.stays(r, `${width}: a slow drag starts nothing`);

  await drag(ball, 260, 120, { lift: true });
  await H.waitForTimeout(60);
  await T.shot(`${width}-thrown`);
  await T.starts(r, `${width}: a throw with the mouse starts exactly one round`);
  await T.shot(`${width}-new-round`);

  await T.reveal();
  r = await T.round();
  await H.locator(BTN).click();
  await T.starts(r, `${width}: a click on the button still works`);
  await T.done(String(width));
}

export default async function run() {
  mkdirSync(OUT, { recursive: true });
  const ctx = { rooms: await startRoomServer(), server: await startServer(), browser: await launch() };
  try {
    await onThePhone(ctx);
    await onALaptop(ctx, 1280, 720);
    await onALaptop(ctx, 1440, 900);
  } finally {
    await ctx.browser.close();
    ctx.server.stop();
    await ctx.rooms.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
