// The spelleider who plays Quiz, Bingo or Tijdlijn along: one phone screen per step
// (screens/host-play.js and host-phone.js), through the Node room server with two players,
// and Bingo once without a server (PeerJS). Every step: no page scroll, the right button,
// everything reachable.
//
//  per game   the question (one set of answers), my own answer, the result, "Regie"/"Stand",
//             "Terug", too early through the panel "Spelers", and the end.
//
// Screenshots: $E2E_OUT/games-<game>-<step>-<size>.png.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, startServer, assert, OUT } from './helpers.mjs';
import { startRoomServer, startSignal, phone, createRoom, joinRoom, waitForPlayers, serverHost, lobbyPanel, closeLobbyPanel, view } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';
import { checkSquare } from '../../app/js/bingo.js';

const A1 = ['Blauwe', 'Gouden', 'Rode', 'Stille', 'Wilde', 'Zilveren', 'Zwarte', 'Kleine', 'Grote', 'Late'];
const A2 = ['Draaiers', 'Fietsers', 'Molens', 'Schaatsers', 'Bakkers', 'Stromen', 'Dromers', 'Zeilers', 'Vissers', 'Dansers'];
const TRACKS = Array.from({ length: 40 }, (_, i) => ({
  n: i + 1,
  itunesId: 8400000 + i,
  title: `${['Dansen', 'Zingen', 'Vliegen', 'Dromen', 'Lopen', 'Zwemmen'][i % 6]} ${['onder', 'boven', 'naast', 'langs', 'tussen', 'achter', 'voorbij'][i % 7]} ${['de sterren', 'het water', 'de regen', 'mijn straat', 'de maan'][i % 5]}`,
  artist: `${A1[i % 10]} ${A2[(i * 3 + Math.floor(i / 10)) % 10]}`,
  year: 1960 + ((i * 7) % 58),
  previewUrl: `https://audio-ssl.itunes.apple.com/fake/g${i}.m4a`,
}));
const SIZES = [[390, 844], [375, 667], [360, 640], [320, 568]];
const SHOTS = [390, 360];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tid = (p, id) => p.getByTestId(id);
const own = (H) => tid(H, 'host-own');
const strip = (H) => tid(H, 'host-strip');
const hspec = (H) => H.evaluate(() => window.__ttHost.session.spectatorView());
const hown = (H) => H.evaluate(() => window.__ttHost.session.hostView());
const step = (H, s) => H.locator(`[data-testid="host-strip"][data-step="${s}"]`).waitFor({ state: 'attached', timeout: 25000 });
const settled = (H) => H.waitForFunction(() => !document.querySelector('[data-region="cta"].is-settling'));
const round = (p, n, host = false) => p.waitForFunction(([r, h]) => {
  const v = h ? window.__ttHost?.session?.hostView() : window.__ttRoom?.session?.view;
  return v?.phase === 'answering' && v.game.round === r;
}, [n, host], { timeout: 30000 });

/** Press a button of the strip once it reacts again. */
async function press(H, id) {
  await settled(H);
  await tid(H, id).click();
}

/** No page scroll; bar, question and strip on screen with 44 px targets and nothing over them. */
async function check(H, name, { shot = true } = {}) {
  for (const [w, h] of SIZES) {
    await H.setViewportSize({ width: w, height: h });
    await sleep(100);
    await settled(H);
    const bad = await H.evaluate(([vw, vh]) => {
      const out = [];
      const doc = document.documentElement;
      if (doc.scrollWidth > vw || doc.scrollHeight > vh) out.push(`page scrolls ${doc.scrollWidth}x${doc.scrollHeight}`);
      const panel = document.querySelector('[data-testid="host-panel"]');
      const scope = panel ? [panel] : [...document.querySelectorAll('.ph-bar, .topbar, [data-region="cta"], .ph-moment, .ph-banner')];
      const m = document.querySelector('.ph-moment');
      for (const b of scope.flatMap((s) => [...s.querySelectorAll('button, input[type="text"]')])) {
        if (!b.checkVisibility({ checkVisibilityCSS: true })) continue;
        // lists may scroll: a panel, the own timeline, and on the smallest phone the middle
        if (b.closest('.hp-panel-body, .timeline') || (vw <= 320 && m?.contains(b))) continue;
        const r = b.getBoundingClientRect();
        const id = b.dataset.testid || b.className;
        if (r.bottom > vh + 0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.left < -0.5) out.push(`${id} off screen (${Math.round(r.top)}-${Math.round(r.bottom)})`);
        else {
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (hit && !b.contains(hit) && !hit.closest('.toast')) out.push(`${id} covered by ${hit.className}`);
        }
        if (r.height < 43.5) out.push(`${id} only ${Math.round(r.height)} px high`);
      }
      if (vw > 320 && m && !panel && m.scrollHeight > m.clientHeight + 2) out.push(`the middle scrolls (${m.scrollHeight} in ${m.clientHeight})`);
      return out;
    }, [w, h]);
    assert(!bad.length, `${name} ${w}x${h}: ${bad.join('; ') || 'fits'}`);
    if (shot && SHOTS.includes(w)) await H.screenshot({ path: join(OUT, `games-${name}-${w}x${h}.png`), animations: 'disabled' });
  }
  await H.setViewportSize({ width: 390, height: 844 });
  await sleep(100);
}

/** Never "Onthul" or "Volgend" in reach while the spelleider still has to answer. */
async function noWayOn(H, what) {
  assert(await strip(H).locator('[data-testid="room-reveal"], [data-testid="room-next"]').count() === 0, `${what}: no way to reveal or go on in the strip`);
}

/* ---------- answering, on a player's phone or on the spelleider's screen ---------- */

const scopeOf = (page, host) => (host ? own(page) : tid(page, 'screen-room-player'));

async function quizPick(page, H, host = false) {
  const { song } = await serverHost(H);
  const q = (await hspec(H)).game.quiz;
  const want = q.type === 'year' ? String(song.year) : q.type === 'artist' ? song.artist : song.title;
  const scope = scopeOf(page, host);
  await scope.locator(`[data-testid="quiz-option-${q.options.indexOf(want)}"]:not([disabled])`).click();
}

/** The right square (the one that helps a line most) or the right place in the timeline. */
function rightAnswer(v, song) {
  const g = v.game;
  if (g.kind === 'timeline') return { slot: g.mine.timeline.filter((c) => c.year < song.year).length };
  const { card, marks } = g.mine;
  const n = g.size;
  const lines = [];
  for (let r = 0; r < n; r++) lines.push([...Array(n)].map((_, c) => r * n + c), [...Array(n)].map((_, c) => c * n + r));
  lines.push([...Array(n)].map((_, i) => i * n + i), [...Array(n)].map((_, i) => i * n + n - 1 - i));
  const score = (i) => Math.max(0, ...lines.filter((l) => l.includes(i)).map((l) => l.filter((j) => marks[j] != null).length));
  const o = card.map((k, i) => ({ k, i }))
    .filter((c) => marks[c.i] == null && (c.k === 'artist' || c.k === 'title' || checkSquare(c.k, song.year, song.year) === true))
    .sort((a, b) => score(b.i) - score(a.i))[0];
  if (!o) return { pass: true };
  return { index: o.i, guess: o.k === 'year' ? String(song.year) : null, text: o.k === 'artist' ? song.artist : o.k === 'title' ? song.title : null };
}

/** Pick and fill in, without sending. */
async function fill(scope, a) {
  if (a.slot != null) await scope.getByTestId(`slot-${a.slot}`).click();
  else {
    await scope.getByTestId(`bingo-cell-${a.index}`).click();
    if (a.guess != null) await scope.getByTestId('answer-year-input').fill(a.guess);
    if (a.text != null) await scope.getByTestId('answer-text-input').fill(a.text);
  }
}

async function answer(page, H, host = false) {
  const kind = (await hspec(H)).game.kind;
  if (kind === 'quiz') await quizPick(page, H, host);
  else {
    const { song } = await serverHost(H);
    const a = rightAnswer(host ? await hown(page) : await view(page), song);
    const scope = scopeOf(page, host);
    if (a.pass) await scope.getByTestId('answer-pass').click();
    else {
      await fill(scope, a);
      await scope.getByTestId('answer-lock').click();
    }
  }
  await page.waitForFunction((h) => {
    const v = h ? window.__ttHost?.session?.hostView() : window.__ttRoom?.session?.view;
    return v.phase !== 'answering' || v.game.quiz?.choice != null || !!v.game.answer;
  }, host);
}

/* ---------- one game ---------- */

async function chooseGame(H, game) {
  await lobbyPanel(H, 'spel');
  await H.getByTestId(`room-game-${game}`).check();
  if (game === 'bingo') {
    await lobbyPanel(H, 'kaart');
    await H.getByTestId('room-size-3').check();
  } else if (game === 'timeline') {
    await lobbyPanel(H, 'doel');
    for (let i = 0; i < 15 && !/\b3\b/.test(await H.getByTestId('room-goal-value').textContent()); i++) {
      const before = await H.getByTestId('room-goal-value').textContent();
      await H.getByTestId('room-goal-minus').click();
      await H.waitForFunction((t) => document.querySelector('[data-testid="room-goal-value"]').textContent !== t, before);
    }
  } else {
    await lobbyPanel(H, 'vragen');
    await H.getByTestId('room-quiz-time-30').check();
  }
  await closeLobbyPanel(H);
}

/** My own part of the question, once: nothing twice, nothing of the big screen. */
async function myQuestion(H, game) {
  if (game === 'quiz') {
    await own(H).getByTestId('quiz-own-question').waitFor();
    assert(await H.locator('.quiz-opt').count() === 4 && await H.getByTestId('quiz-question').count() === 0, 'quiz: one set of four answers');
    assert(await own(H).getByTestId('quiz-timer').isVisible(), 'quiz: the thinking time');
  } else {
    await own(H).getByTestId('play-panel').waitFor();
    assert(await own(H).getByTestId(game === 'bingo' ? 'bingo-card' : 'timeline').isVisible() && await own(H).getByTestId('answer-lock').isVisible(), `${game}: my ${game === 'bingo' ? 'card' : 'timeline'} and "Zet vast"`);
  }
}

async function myResult(H, game) {
  await step(H, 'next');
  if (game === 'quiz') {
    await own(H).getByTestId('quiz-my-result').waitFor();
    assert(await own(H).getByTestId('quiz-correct').isVisible(), 'quiz: the right answer and my result');
  } else {
    await own(H).getByTestId('my-result').waitFor();
    assert(await own(H).locator('.answer-year').isVisible() && await own(H).getByTestId(game === 'bingo' ? 'bingo-card' : 'timeline').isVisible(), `${game}: my result, the year and my ${game === 'bingo' ? 'card' : 'timeline'}`);
  }
  assert(await strip(H).getByTestId('room-next').count() === 1 && await strip(H).getByTestId('room-reveal').count() === 0, `${game}: only the way to the next one`);
}

async function play(H, A, B, game) {
  console.log(`  # ${game}`);
  await chooseGame(H, game);
  await press(H, 'room-start');

  // ---------- round 1: every step ----------
  await step(H, 'answer');
  await myQuestion(H, game);
  await noWayOn(H, `${game}, my own question`);
  await tid(H, 'host-undo').waitFor();
  await check(H, `${game}-01-answer-undo`, { shot: false });
  for (const p of [A, B]) await round(p, 1);
  await answer(A, H);
  await H.locator('[data-testid="room-answered"][data-done="1"]').waitFor();
  await tid(H, 'host-undo').waitFor({ state: 'detached', timeout: 15000 });
  await check(H, `${game}-02-answer`);
  await answer(H, H, true);
  await step(H, 'others');
  assert(/Nog bezig: Bram/.test(await strip(H).textContent()) && /Onthul toch/.test(await tid(H, 'room-reveal').textContent()), `${game}: "Nog bezig: Bram" with a small "Onthul toch"`);
  await check(H, `${game}-03-others`);
  await answer(B, H);
  if (game !== 'quiz') {
    await step(H, 'ready');
    await check(H, `${game}-04-ready`);
    await press(H, 'room-reveal');
  }
  await myResult(H, game);
  await check(H, `${game}-05-result`);
  await press(H, 'host-avatars');
  await tid(H, 'host-panel').waitFor();
  if (game !== 'quiz') assert(await tid(H, 'host-panel').locator('[data-action="override"]').count() >= 1 && await tid(H, 'host-panel').getByTestId('room-standings').isVisible(), `${game}: "Toch goed / Toch fout" and the stand in "Regie"`);
  else assert(await tid(H, 'host-panel').getByTestId('quiz-ranking').isVisible(), 'quiz: the whole stand behind the avatars');
  await check(H, `${game}-06-panel`);
  await tid(H, 'host-panel-close').click();

  // ---------- "Terug", and too early through the panel ----------
  await press(H, 'room-next');
  await round(H, 2, true);
  await step(H, 'answer');
  await press(H, 'host-undo-btn');
  await H.waitForFunction(() => window.__ttHost.session.hostView().phase === 'revealed');
  await myResult(H, game);
  assert((await hspec(H)).game.round === 1, `${game}: "Terug" brings the result of round 1 back`);
  await press(H, 'room-next');
  await round(H, 2, true);
  await step(H, 'answer');
  await myQuestion(H, game);
  await press(H, 'room-answered');
  const early = tid(H, 'hp-reveal-now');
  await early.waitFor();
  await check(H, `${game}-07-players`);
  await settled(H);
  await early.click();
  await H.locator('[data-testid="hp-reveal-now"][data-armed="true"]').waitFor();
  assert((await hspec(H)).phase === 'answering', `${game}: too early asks for a second tap`);
  await sleep(500);
  await early.click();
  await myResult(H, game);

  // ---------- on to the end ----------
  let guarded = false;
  for (let n = 3; n <= 14 && (await hspec(H)).phase !== 'won'; n++) {
    await press(H, 'room-next');
    await H.waitForFunction((r) => { const v = window.__ttHost.session.hostView(); return v.phase === 'won' || (v.phase === 'answering' && v.game.round === r); }, n);
    if ((await hspec(H)).phase === 'won') break;
    await step(H, 'answer');
    for (const p of [A, B]) await round(p, n);
    if (game !== 'quiz' && !guarded) {
      // everybody else is ready: "Onthul" must not appear where "Zet vast" was tapped
      guarded = true;
      await answer(A, H);
      await answer(B, H);
      const { song } = await serverHost(H);
      const a = rightAnswer(await hown(H), song);
      if (!a.pass) {
        await fill(own(H), a);
        if (a.text != null || a.guess != null) await typing(H);
        const lock = await own(H).getByTestId('answer-lock').boundingBox();
        await own(H).getByTestId('answer-lock').click();
        await step(H, 'ready');
        const go = await tid(H, 'room-reveal').boundingBox();
        assert(go.y >= lock.y + lock.height - 1, `${game}: "Onthul" is below the place of "Zet vast" (${Math.round(lock.y + lock.height)} < ${Math.round(go.y)})`);
      } else await answer(H, H, true);
    } else {
      await answer(H, H, true);
      await answer(A, H);
      await answer(B, H);
    }
    if (game !== 'quiz') {
      await step(H, 'ready');
      await press(H, 'room-reveal');
    }
    await step(H, 'next');
  }
  if ((await hspec(H)).phase !== 'won') await press(H, 'room-next');

  // ---------- the end ----------
  await H.locator('[data-testid="screen-room-host"][data-view="won"]').waitFor();
  await tid(H, 'room-winner-name').waitFor();
  await sleep(800);
  await check(H, `${game}-08-end`);
  assert(await tid(H, 'room-again').isVisible() && await tid(H, 'room-to-lobby').isVisible(), `${game}: "Nog een potje" and the lobby, without scrolling`);
  await press(H, 'room-to-lobby');
  await H.locator('[data-testid="screen-room-host"][data-view="lobby"]').waitFor();
}

/** Typing with the keyboard open: the strip makes way, field and button stay in view. */
async function typing(H) {
  const field = own(H).locator('input[type="text"]');
  await field.focus();
  await H.setViewportSize({ width: 390, height: 480 });
  await H.locator('[data-testid="screen-room-host"].is-typing').waitFor();
  await field.scrollIntoViewIfNeeded();
  const lock = own(H).getByTestId('answer-lock');
  await lock.scrollIntoViewIfNeeded();
  assert(await lock.isVisible() && !(await strip(H).isVisible()), 'typing: the strip is out of the way, "Zet vast" reachable');
  await field.blur();
  await H.setViewportSize({ width: 390, height: 844 });
  await H.locator('[data-testid="screen-room-host"]:not(.is-typing)').waitFor();
}

/** A room with a playing spelleider and two players. */
async function room(server, via, browser, pages) {
  const newPhone = async (opts = {}) => {
    const p = await phone(browser, via, opts);
    await installFakeItunes(p.context);
    pages.push(p);
    return p.page;
  };
  const H = await newPhone({ seed: 11, deviceScaleFactor: 2 });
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
  return [H, A, B];
}

export default async function run() {
  const server = await startServer();
  const rs = await startRoomServer();
  const signal = await startSignal();
  const browser = await launch();
  const pages = [];
  try {
    const [H, A, B] = await room(server, rs, browser, pages);
    for (const game of (process.env.E2E_GAMES || 'quiz,bingo,timeline').split(',')) await play(H, A, B, game);

    // ---------- without a server: the same screen, "Terug" and the answers ----------
    console.log('  # without a server');
    const [P, C, D] = await room(server, signal, browser, pages);
    await chooseGame(P, 'bingo');
    await press(P, 'room-start');
    await step(P, 'answer');
    await noWayOn(P, 'no server, my own card');
    await press(P, 'host-undo-btn');
    await P.locator('[data-testid="screen-room-host"][data-view="lobby"]').waitFor();
    assert(true, 'no server: "Terug" goes back to the lobby');
    await press(P, 'room-start');
    await step(P, 'answer');
    for (const p of [C, D]) { await round(p, 1); await p.getByTestId('answer-pass').click(); }
    await own(P).getByTestId('answer-pass').click();
    await step(P, 'ready');
    await press(P, 'room-reveal');
    await step(P, 'next');
    await own(P).getByTestId('my-result').waitFor();
    await press(P, 'room-next');
    await round(P, 2, true);
    await step(P, 'answer');
    assert(true, 'no server: answer, reveal and the next song from the strip');

    assert(pages.every((p) => !p.page.errors.length), `no page errors (${pages.flatMap((p) => p.page.errors).join('; ')})`);
  } finally {
    await browser.close();
    server.stop();
    await rs.stop();
    await signal.stop();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
