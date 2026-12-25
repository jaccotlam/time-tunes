// Discobingo through the Node room server: the spelleider goes on while somebody still has to
// lay a chip. Two games:
//
//  1. three phones and a big screen: the late player keeps the same choose screen (no flicker),
//     chooses (after a reload too) and drops into the running question; revealed while somebody
//     is still choosing; "Wacht tot iedereen klaar is" (goes on by itself, Stop); an away player
//     still gets the chip placed;
//  2. jokers, with the spelleider playing along: "Joker bewaren", only the joker left while late,
//     "Zet joker in" stays on for a late choice. The joker states are set through the owner's
//     backup copy and a server restart.
//
// Seed 7 and a fixed playlist. Screenshots: $E2E_OUT/late-*.png.
import { join } from 'node:path';
import { launch, startServer, assert, OUT } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, serverHost, reveal, lobbyPanel, closeLobbyPanel } from './multi-helpers.mjs';
import { installFakeItunes } from './fake-itunes.mjs';
import { LINES } from '../../app/js/multi/disco.js';

const A1 = ['Blauwe', 'Gouden', 'Rode', 'Stille', 'Wilde', 'Zilveren', 'Zwarte', 'Kleine', 'Grote', 'Late'];
const A2 = ['Draaiers', 'Fietsers', 'Molens', 'Schaatsers', 'Bakkers', 'Stromen', 'Dromers', 'Zeilers', 'Vissers', 'Dansers'];
const TRACKS = Array.from({ length: 30 }, (_, i) => ({
  n: i + 1,
  itunesId: 7700000 + i,
  title: `${['Dansen', 'Zingen', 'Vliegen', 'Dromen', 'Lopen', 'Zwemmen'][i % 6]} ${['onder', 'boven', 'naast', 'langs', 'tussen', 'achter', 'voorbij'][i % 7]} ${['de sterren', 'het water', 'de regen', 'mijn straat', 'de maan'][i % 5]}`,
  artist: `${A1[i % 10]} ${A2[(i * 3 + Math.floor(i / 10)) % 10]}`,
  year: 1960 + ((i * 7) % 58),
  previewUrl: `https://audio-ssl.itunes.apple.com/fake/l${i}.m4a`,
}));
const SCREEN = { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, userAgent: undefined };
const BACKUP = 'timetunesr.multiServerBackup.v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, `late-${name}.png`), animations: 'disabled' });

const pview = (p) => p.evaluate(() => window.__ttRoom?.session?.view || null);
const hspec = (p) => p.evaluate(() => window.__ttHost?.session?.spectatorView() || null);
const hown = (p) => p.evaluate(() => window.__ttHost?.session?.hostView() || null);
const tid = (p, id) => p.getByTestId(id);
const moment = (p, m) => p.locator(`[data-testid="disco-moment"][data-moment="${m}"]`).waitFor({ timeout: 20000 });
const chooseState = (p, s) => p.locator(`[data-testid="disco-choose"][data-state="${s}"]`).waitFor({ timeout: 10000 });

async function waitRound(p, round, { host = false, phase = 'answering' } = {}) {
  await p.waitForFunction(([r, h, f]) => {
    const v = h ? window.__ttHost?.session?.spectatorView() : window.__ttRoom?.session?.view;
    return v?.phase === f && v.game.round === r;
  }, [round, host, phase], { timeout: 30000 });
}

async function newPhone(browser, rs, opts = {}) {
  const p = await phone(browser, rs, { deviceScaleFactor: 2, ...opts });
  await installFakeItunes(p.context);
  return p;
}

async function newHost(browser, rs, server, { plays = false } = {}) {
  const h = await newPhone(browser, rs, { seed: 7 });
  await h.context.addInitScript((list) => {
    localStorage.setItem('timetunesr.playlists.v1', JSON.stringify({ v: 1, lists: [{ id: 'feest', name: 'Feestmix', tracks: list }] }));
    localStorage.setItem('timetunesr.activeDeck.v1', JSON.stringify('feest'));
  }, TRACKS);
  await h.page.goto(`${server.url}#/spelleider`);
  h.code = await createRoom(h.page, { hostPlays: plays, name: plays ? 'Sanne' : '' });
  await lobbyPanel(h.page, 'auto');
  await tid(h.page, 'room-disco-auto').uncheck();
  await h.page.waitForFunction(() => window.__ttHost?.session?.room?.settings?.autoReveal === false);
  await closeLobbyPanel(h.page);
  return h;
}

/** Answer on a phone (or, with `host`, in the spelleider's own panel): right or wrong. */
async function answer(page, H, { right = true, host = false } = {}) {
  const scope = page.locator(host ? '[data-testid="host-own"]' : '[data-testid="screen-room-player"]');
  await scope.getByTestId('disco-answer').waitFor({ timeout: 20000 });
  const { song } = await serverHost(H);
  const cat = (await hspec(H)).game.disco.cat;
  const typed = cat === 'artist' || cat === 'title';
  // wrong on purpose (not "Weet ik niet": five of those earn a free square)
  const text = typed ? (right ? song[cat] : 'Raar antwoord') : String(right ? song.year : song.year - 20);
  await scope.getByTestId(typed ? 'disco-text-input' : 'disco-year-input').fill(text);
  await scope.getByTestId('disco-lock').click();
  await page.waitForFunction((h) => !!(h ? window.__ttHost?.session?.hostView() : window.__ttRoom?.session?.view)?.game?.answer, host);
}

/** The square among `squares` furthest from a line (no bingo may stop these games). */
function quiet(marks, squares) {
  const full = (i) => Math.max(...LINES.filter((l) => l.includes(i)).map((l) => l.filter((c) => marks[c] != null || c === 12).length));
  return squares.slice().sort((a, b) => full(a) - full(b) || a - b)[0];
}
const stampedSquares = (marks) => marks.filter((m) => m != null).length;

/** Lay the chip of this round (or the late one) on the card; returns the square. */
async function choose(page, { joker = false } = {}) {
  await page.locator('[data-testid="disco-card"][data-mode="choose"]').waitFor({ timeout: 10000 });
  const marks = (await pview(page)).game.mine.marks;
  const squares = await page.locator(`[data-testid="disco-card"] [data-${joker ? 'joker' : 'choosable'}="true"]`).evaluateAll((els) => els.map((e) => Number(e.dataset.index)));
  const i = quiet(marks, squares);
  await tid(page, 'disco-card').getByTestId(`disco-sq-${i}`).click();
  await page.waitForFunction((n) => window.__ttRoom.session.view.game.mine.marks[n] != null, i);
  return i;
}

/** The verdict moves on by itself; tap it away. */
async function toCard(page) {
  await page.locator('[data-testid="disco-moment"][data-moment="choose"], [data-testid="disco-moment"][data-moment="card"], [data-testid="disco-moment"][data-moment="verdict"]').first().waitFor({ timeout: 20000 });
  await page.locator('[data-testid="disco-moment"][data-moment="verdict"]').click({ timeout: 800 }).catch(() => {});
}

/** What the choose screen shows; the card and head are tagged so a redraw would show. */
const snapshot = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  window.__kept = { card: q('[data-testid="disco-card"]'), head: q('.ph-cardhead'), moment: q('[data-testid="disco-moment"]') };
  return { card: window.__kept.card.outerHTML, head: window.__kept.head.outerHTML, round: q('[data-testid="room-round"]').textContent, moment: window.__kept.moment.dataset.moment };
});
const untouched = (page) => page.evaluate(() => Object.values(window.__kept).every((e) => e.isConnected));

/** "Draai de discobal" while somebody still chooses: the dialog, then `pick` ('go' | 'wait'). */
async function nextAnyway(H, names, pick = 'go', shotName = '') {
  await tid(H, 'room-next').click();
  await tid(H, 'disco-confirm').waitFor({ timeout: 5000 });
  const text = await tid(H, 'disco-confirm-text').textContent();
  assert(names.every((n) => text.includes(n)) && /nog een vakje\. Toch doorgaan\?/.test(text) && /gewoon verder/.test(text), `dialog: "${text}"`);
  if (shotName) await shot(H, shotName);
  await tid(H, `disco-confirm-${pick}`).click();
  await tid(H, 'disco-confirm').waitFor({ state: 'detached' });
}

// ======================================================================================
async function lateGame(browser, rs, server) {
  const host = await newHost(browser, rs, server);
  const H = host.page;
  const [anouk, bram, cas] = [await newPhone(browser, rs), await newPhone(browser, rs), await newPhone(browser, rs)];
  const [A, B, C] = [anouk.page, bram.page, cas.page];
  await joinRoom(A, server.url, host.code, 'Anouk', { via: 'link' });
  await joinRoom(B, server.url, host.code, 'Bram', { via: 'link' });
  await joinRoom(C, server.url, host.code, 'Cas', { via: 'link' });
  await waitForPlayers(H, 3);
  const tv = await newPhone(browser, rs, SCREEN);
  const S = tv.page;
  await S.goto(`${server.url}#/scherm/${host.code}`);
  await tid(H, 'room-start').click();

  // ---- round 1: Bram is still choosing when the spelleider goes on ----
  await waitRound(H, 1, { host: true });
  await answer(A, H);
  await answer(B, H);
  await answer(C, H, { right: false });
  await reveal(H);
  await toCard(A);
  await choose(A);
  await toCard(B);
  await chooseState(B, 'choose');
  await sleep(400); // the entrance animation
  const before = await snapshot(B);
  await shot(B, '01-choose-before');
  await nextAnyway(H, ['Bram'], 'go', '02-host-dialog');
  await waitRound(H, 2, { host: true });
  await waitRound(B, 2);
  await B.locator('[data-testid="screen-room-player"][data-late="true"]').waitFor();
  await tid(B, 'disco-late').waitFor();
  const after = await snapshot(B);
  assert(after.moment === 'choose' && before.moment === 'choose' && after.round === before.round && after.round === 'ronde 1', `the late player keeps the choose screen of ${after.round}`);
  assert(after.card === before.card && after.head === before.head, 'same card, same head');
  await B.evaluate(() => { window.__kept = { card: document.querySelector('[data-testid="disco-card"]'), moment: document.querySelector('[data-testid="disco-moment"]') }; });
  assert((await tid(B, 'disco-late').textContent()) === 'Ronde 2 is begonnen. Kies eerst je vakje, dan doe je meteen mee.', 'only the line underneath is new');
  await A.getByTestId('disco-answer').waitFor({ timeout: 20000 });
  assert(await A.locator('[data-late]').count() === 0, 'who had chosen gets the new question');
  const waiting = await tid(H, 'host-waiting').textContent();
  assert(waiting.includes('Bram (kiest nog een vakje)') && waiting.includes('Anouk'), `the dock: "${waiting}"`);
  await H.locator('[data-testid="room-reveal"]:not([disabled])').waitFor();
  await shot(H, '03-host-dock-late');
  await S.locator('[data-testid="screen-player"]', { hasText: 'Bram' }).filter({ hasText: 'kiest nog…' }).waitFor({ timeout: 20000 });
  assert(true, 'the big screen: "kiest nog…" on Bram\'s tile');
  await shot(S, '04-screen-question');
  await sleep(600);
  assert(await untouched(B), 'no redraw of card or moment when the ball of round 2 lands');
  await shot(B, '05-choose-after');

  await B.reload();
  await B.locator('[data-testid="screen-room-player"][data-late="true"]').waitFor({ timeout: 20000 });
  await chooseState(B, 'choose');
  assert((await tid(B, 'room-round').textContent()) === 'ronde 1', 'reload during the late choice: the choose screen again');
  const marks = (await pview(B)).game.mine.marks;
  const i = await choose(B);
  await chooseState(B, 'late-placed');
  assert(/Fiche gelegd! Je doet mee met ronde 2\./.test(await tid(B, 'disco-choose').textContent()), '"Fiche gelegd! Je doet mee met ronde 2."');
  assert(await tid(B, 'disco-card').locator('button').count() === 0, 'a second tap has nothing to tap');
  await shot(B, '06-after-tap');
  await moment(B, 'question');
  const now = (await pview(B)).game.mine.marks;
  assert(now[i] != null && stampedSquares(now) === stampedSquares(marks) + 1, 'the chip lies on the card, once');
  assert(await B.locator('[data-late]').count() === 0, 'then the running question by itself');
  await shot(B, '07-running-question');
  await answer(B, H);

  // ---- round 2: everybody right is right, Bram's late chip stayed ----
  await answer(A, H);
  await answer(C, H, { right: false });
  await reveal(H);
  await waitRound(H, 2, { host: true, phase: 'revealed' });
  const rs2 = (await hspec(H)).game.reveal.results;
  assert(rs2.find((r) => r.name === 'Bram').correct === true && (await pview(B)).game.mine.marks[i] != null, 'round 2 counts for Bram');
  await toCard(A);
  await choose(A);
  await toCard(B);
  await choose(B);
  await tid(H, 'room-next').click();

  // ---- round 3 and 4: revealed while Bram is still choosing ----
  await waitRound(H, 3, { host: true });
  await answer(A, H);
  await answer(B, H);
  await answer(C, H, { right: false });
  await reveal(H);
  await toCard(A);
  await choose(A);
  await toCard(B);
  await chooseState(B, 'choose');
  await nextAnyway(H, ['Bram']);
  await waitRound(H, 4, { host: true });
  await answer(A, H);
  await answer(C, H, { right: false });
  await reveal(H);
  await waitRound(B, 4, { phase: 'revealed' });
  await B.waitForFunction(() => /al onthuld/.test(document.querySelector('[data-testid="disco-late"]')?.textContent || ''));
  assert((await pview(B)).game.reveal.mine.busy === true && await B.locator('[data-late]').count() === 1, 'revealed meanwhile: Bram keeps choosing');
  await S.locator('[data-testid="screen-result"][data-name="Bram"]').filter({ hasText: 'koos nog een vakje' }).waitFor({ timeout: 20000 });
  await shot(S, '08-screen-busy');
  const n = stampedSquares((await pview(B)).game.mine.marks);
  await choose(B);
  await chooseState(B, 'late-placed');
  await B.locator('[data-testid="disco-verdict"][data-verdict="none"]').waitFor({ timeout: 10000 });
  const verdict = await tid(B, 'disco-verdict').textContent();
  assert(/Gemist/.test(verdict) && /Je was nog een vakje aan het kiezen/.test(verdict) && !/Te laat/.test(verdict), `after choosing: "${verdict.trim()}"`);
  assert(await tid(B, 'disco-streak-over').count() === 0 && stampedSquares((await pview(B)).game.mine.marks) === n + 1, 'the chip counts, the streak is not "voorbij"');
  await shot(B, '09-missed');
  await toCard(A);
  await choose(A);
  await tid(H, 'room-next').click();

  // ---- round 5: "Wacht tot iedereen klaar is" ----
  await waitRound(H, 5, { host: true });
  await answer(A, H);
  await answer(B, H);
  await answer(C, H, { right: false });
  await reveal(H);
  await toCard(A);
  await toCard(B);
  await chooseState(B, 'choose');
  await nextAnyway(H, ['Anouk', 'Bram'], 'wait');
  await tid(H, 'disco-wait-all').waitFor();
  assert(/Wacht op Anouk en Bram…/.test(await tid(H, 'disco-wait-text').textContent()) && await tid(H, 'room-next').count() === 0, 'waiting: "Wacht op Anouk en Bram…"');
  await choose(A);
  await H.waitForFunction(() => /Wacht op Bram…/.test(document.querySelector('[data-testid="disco-wait-text"]')?.textContent || ''));
  await tid(H, 'disco-wait-stop').click();
  await tid(H, 'room-next').waitFor();
  assert((await hspec(H)).game.round === 5 && await tid(H, 'disco-wait-all').count() === 0, 'Stop: back to the button, same round');
  await nextAnyway(H, ['Bram'], 'wait');
  await H.locator('[data-testid="disco-wait-stop"]:not([disabled])').waitFor();
  await shot(H, '10-host-waiting');
  await choose(B);
  await H.waitForFunction(() => /Iedereen klaar!\s*Volgend nummer over 3…/.test(document.querySelector('[data-testid="disco-wait-text"]')?.textContent || ''), null, { timeout: 4000 });
  const t0 = Date.now();
  await shot(H, '11-host-countdown');
  await waitRound(H, 6, { host: true });
  assert(Date.now() - t0 > 1500, 'it counts down, then goes on by itself');
  await A.getByTestId('disco-answer').waitFor({ timeout: 20000 });
  assert(await B.locator('[data-late]').count() === 0, 'nobody is late');

  // ---- round 6: an away player still gets the chip placed ----
  await answer(A, H);
  await answer(C, H);
  await answer(B, H, { right: false });
  await reveal(H);
  await waitRound(H, 6, { host: true, phase: 'revealed' });
  const casNow = (await hspec(H)).game.disco.progress.find((p) => p.name === 'Cas').stamped;
  await toCard(A);
  await choose(A);
  await cas.context.close();
  await H.locator('[data-testid="disco-chip-row"][data-name="Cas"][data-state="away"]').waitFor({ timeout: 20000 });
  await H.locator('[data-testid="room-next"]:not([disabled])').click();
  await waitRound(H, 7, { host: true });
  assert(await tid(H, 'disco-confirm').count() === 0, 'an away player: no dialog');
  assert((await hspec(H)).game.disco.progress.find((p) => p.name === 'Cas').stamped === casNow + 1, 'the away player got the chip placed');

  for (const p of [host, anouk, bram, tv]) assert(!p.page.errors.length, `no page errors (${p.page.errors.join('; ')})`);
  for (const p of [host, anouk, bram, tv]) await p.context.close();
}

// ======================================================================================
/** Restart the server from the owner's backup, after `edit(room, ids)` changed the room. */
async function rewrite(H, rs, edit) {
  await H.waitForFunction(([k, r]) => {
    const s = JSON.parse(localStorage.getItem(k))?.snap?.room;
    return s?.phase === 'answering' && s.game.round === r;
  }, [BACKUP, (await hspec(H)).game.round]);
  await rs.stop();
  const stored = await H.evaluate((k) => JSON.parse(localStorage.getItem(k)), BACKUP);
  const { room } = stored.snap;
  edit(room.game, Object.fromEntries(room.players.map((p) => [p.name, p.id])));
  await H.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [BACKUP, stored]);
  await rs.start();
}

async function jokerGame(browser, rs, server) {
  const host = await newHost(browser, rs, server, { plays: true });
  const H = host.page;
  const [anouk, bram] = [await newPhone(browser, rs), await newPhone(browser, rs)];
  const [A, B] = [anouk.page, bram.page];
  await joinRoom(A, server.url, host.code, 'Anouk', { via: 'link' });
  await joinRoom(B, server.url, host.code, 'Bram', { via: 'link' });
  await waitForPlayers(H, 2);
  await tid(H, 'room-start').click();
  await waitRound(H, 1, { host: true });
  await waitRound(A, 1);

  // Anouk and Bram: every square of this colour taken, one joker each
  await rewrite(H, rs, (g, ids) => {
    for (const name of ['Anouk', 'Bram']) {
      const per = g.per[ids[name]];
      per.jokers = 1;
      per.card.forEach((c, i) => { if (c === g.disco.cat) per.marks[i] = g.pile[0]; });
    }
  });
  for (const p of [A, B]) await p.waitForFunction(() => window.__ttRoom.session.view?.game?.mine?.jokers === 1 && window.__ttRoom.session.status === 'online', null, { timeout: 30000 });
  await H.waitForFunction(() => window.__ttHost.session.status === 'online' && window.__ttHost.session.spectatorView().players.filter((p) => p.online).length === 3, null, { timeout: 30000 });
  await answer(A, H);
  await answer(B, H);
  await answer(H, H, { host: true });
  await reveal(H);
  await toCard(A);
  await toCard(B);
  await chooseState(B, 'joker-or-keep');
  assert(/Geen open .+-vakje meer\. Zet je joker in of bewaar hem\./.test(await tid(B, 'disco-choose').textContent()) && await tid(B, 'disco-joker-toggle').isVisible(), 'only the joker left: use it or keep it');
  // the playing spelleider has the chip list in the panel "Regie", behind the avatars
  await tid(H, 'host-avatars').click();
  await H.locator('[data-testid="disco-chip-row"][data-name="Bram"]').filter({ hasText: 'joker: ja of nee?' }).waitFor();
  await sleep(400);
  await shot(B, '12-joker-choice');
  await tid(B, 'disco-joker-keep').click();
  await H.locator('[data-testid="disco-chip-row"][data-name="Bram"]').waitFor({ state: 'detached' });
  await tid(H, 'host-panel-close').click();
  await tid(H, 'host-panel').waitFor({ state: 'detached' });
  assert((await pview(B)).game.mine.jokers === 1, '"Joker bewaren": nothing laid, the joker stays');

  // the spelleider plays along and has not chosen either: the game goes on (as Automodus
  // does; their own screen has no way on before their chip), they choose during round 2
  await chooseState(A, 'joker-or-keep');
  await tid(H, 'host-must-choose').waitFor();
  assert(await tid(H, 'room-next').count() === 0 && await tid(H, 'room-go-now').count() === 0, 'no "Volgend" while the playing spelleider still has to choose');
  await toCard(H);
  const hostCard = await tid(H, 'host-disco-card').innerHTML();
  await H.evaluate(() => window.__ttHost.session.next());
  await waitRound(H, 2, { host: true });
  await H.locator('[data-testid="host-own"][data-late="true"]').waitFor();
  assert(/Kies eerst je vakje/.test(await tid(H, 'disco-late').textContent()) && /Sanne/.test(await tid(H, 'host-disco-card').evaluate((e) => e.outerHTML)) && await tid(H, 'host-own').getByTestId('disco-answer').count() === 0, 'the playing spelleider keeps the own card first');
  assert(await tid(H, 'host-disco-card').innerHTML() === hostCard, 'the same card');
  await B.getByTestId('disco-answer').waitFor({ timeout: 20000 });
  await A.locator('[data-testid="screen-room-player"][data-late="true"]').waitFor();
  await chooseState(A, 'joker-or-keep');
  await shot(H, '13-host-own-late');
  const own = (await hown(H)).game.mine.marks;
  const sq = quiet(own, await tid(H, 'host-disco-card').locator('[data-choosable="true"]').evaluateAll((els) => els.map((e) => Number(e.dataset.index))));
  await tid(H, 'host-disco-card').getByTestId(`disco-sq-${sq}`).click();
  await tid(H, 'host-own').getByTestId('disco-answer').waitFor({ timeout: 10000 });
  assert((await hown(H)).game.mine.marks[sq] != null, 'the chip lies, then the answer form');

  // only the joker left, late: use it
  await tid(A, 'disco-joker-toggle').click();
  await chooseState(A, 'joker');
  await shot(A, '14-joker-late');
  const j = await choose(A, { joker: true });
  await moment(A, 'question');
  assert((await pview(A)).game.mine.jokers === 0 && (await pview(A)).game.mine.marks[j] != null, 'the joker is used for the late choice');

  // round 2: Bram switches the joker on, the spelleider goes on, the switch stays on
  await answer(A, H, { right: false });
  await answer(B, H);
  await answer(H, H, { host: true, right: false });
  await reveal(H);
  await toCard(B);
  await chooseState(B, 'choose');
  await tid(B, 'disco-joker-toggle').click();
  await chooseState(B, 'joker');
  await sleep(300);
  const before = await snapshot(B);
  // the playing spelleider goes on with "Nu door": no dialog, the strip says who still chooses
  assert(/Bram/.test(await tid(H, 'host-choosing').textContent()), '"… kiest nog": Bram');
  await H.locator('[data-testid="room-go-now"]:not([disabled])').click();
  assert(await tid(H, 'disco-confirm').count() === 0, '"Nu door" goes on without a dialog');
  await B.locator('[data-testid="screen-room-player"][data-late="true"]').waitFor({ timeout: 10000 });
  const after = await snapshot(B);
  assert(after.card === before.card && await tid(B, 'disco-joker-toggle').getAttribute('data-on') === 'true', 'the joker stays switched on');
  const k = await choose(B, { joker: true });
  await moment(B, 'question');
  assert((await pview(B)).game.mine.jokers === 0 && (await pview(B)).game.mine.marks[k] != null, '"Zet joker in" works for a late choice');

  for (const p of [host, anouk, bram]) assert(!p.page.errors.length, `no page errors (${p.page.errors.join('; ')})`);
  for (const p of [host, anouk, bram]) await p.context.close();
}

export default async function run() {
  const server = await startServer();
  const rs = await startRoomServer();
  const browser = await launch();
  try {
    await lateGame(browser, rs, server);
    await jokerGame(browser, rs, server);
  } finally {
    await browser.close();
    await rs.stop();
    server.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
