// "Samen spelen": the spelleider chooses the categories in the room (room server).
// Bingo with only "Raad het decennium" and "Ouder of nieuwer": the decade picker always
// shows every decade, "Ouder / Nieuwer dan vorige" waits for a previous song. Then a quiz
// with only decade questions (all decades as answers) and one with "Vóór of na".
import { launch, startServer, assert, shot } from './helpers.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, serverHost, setCheck } from './multi-helpers.mjs';
import { CATEGORY_IDS, DEFAULT_CATEGORIES, DECADE_CHOICES, SQUARES } from '../../app/js/bingo.js';

const view = (page) => page.evaluate(() => window.__ttRoom?.session?.view || null);
const song = async (host) => (await serverHost(host)).song;
const decadeOf = (year) => DECADE_CHOICES.find((k) => SQUARES[k].check(year));
async function waitRound(page, round, timeout = 20000) {
  await page.waitForFunction((r) => window.__ttRoom?.session?.view?.game?.round === r && window.__ttRoom.session.view.phase === 'answering', round, { timeout });
  await page.locator('[data-testid="play-panel"]').waitFor({ timeout });
}
const locked = (page) => page.locator('[data-testid="answer-state"][data-state="locked"]').waitFor({ timeout: 15000 });
const setCat = setCheck;

export default async function run() {
  const rooms = await startRoomServer();
  const server = await startServer();
  const browser = await launch();
  const pages = [];
  try {
    const mk = async (opts) => { const p = await phone(browser, rooms, { cats: null, ...opts }); pages.push(p.page); return p.page; };
    const H = await mk({ seed: 11 });
    await H.goto(`${server.url}#/spelleider`);
    const code = await createRoom(H);
    const A = await mk();
    const B = await mk();
    await joinRoom(A, server.url, code, 'Anouk', { via: 'link' });
    await joinRoom(B, server.url, code, 'Bram', { via: 'link' });
    await waitForPlayers(H, 2);

    // ---------- lobby: the categories ----------
    await H.getByTestId('room-cats').waitFor();
    for (const id of CATEGORY_IDS) {
      assert(await H.getByTestId(`room-cat-${id}`).isChecked() === DEFAULT_CATEGORIES.includes(id), `category ${id}: ${DEFAULT_CATEGORIES.includes(id) ? 'on' : 'off'} by default`);
    }
    await shot(H, 'cats-01-host-lobby');
    await H.getByTestId('room-size-3').check();
    for (const id of CATEGORY_IDS) if (!['dguess', 'order'].includes(id)) await setCat(H, `room-cat-${id}`, false);
    await H.locator('[data-testid="room-cats-summary"][data-count="2"]').waitFor();
    await A.waitForFunction(() => JSON.stringify(window.__ttRoom.session.view?.settings.cats) === '["dguess","order"]');
    const waitText = await A.getByTestId('room-cats-chosen').textContent();
    assert(/Raad het decennium/.test(waitText) && /Ouder of nieuwer/.test(waitText) && !/Artiest/.test(waitText), `the player sees the chosen categories (${waitText.trim()})`);
    // the last category can not be switched off
    await setCat(H, 'room-cat-order', false);
    await H.locator('[data-testid="room-cats-summary"][data-count="1"]').waitFor();
    await H.evaluate(() => document.querySelector('[data-testid="room-cat-dguess"]').click());
    await H.waitForTimeout(300);
    assert(await H.getByTestId('room-cat-dguess').isChecked(), 'at least one category stays on');
    await setCat(H, 'room-cat-order', true);
    await H.locator('[data-testid="room-cats-summary"][data-count="2"]').waitFor();

    // ---------- Bingo: decade picker with every decade, order squares from round 2 ----------
    await H.getByTestId('room-start').click();
    for (const p of [A, B]) await waitRound(p, 1);
    let v = await view(A);
    assert(v.game.mine.card.every((k) => ['dguess', 'older', 'newer'].includes(k)), `the card has only the chosen categories (${v.game.mine.card.join(' ')})`);
    assert(v.game.mine.card.includes('dguess') && v.game.mine.card.some((k) => k !== 'dguess'), 'both categories are on the card');
    let s = await song(H);
    // round 1: no previous song yet
    const orderCell = v.game.mine.card.findIndex((k) => k !== 'dguess');
    await A.getByTestId(`bingo-cell-${orderCell}`).click();
    await A.locator('[data-testid="answer-detail"][data-blocked="true"]').waitFor();
    assert(await A.getByTestId('answer-lock').isDisabled(), 'round 1: "Ouder / Nieuwer dan vorige" can not be chosen yet');
    const dCell = v.game.mine.card.indexOf('dguess');
    await A.getByTestId(`bingo-cell-${dCell}`).click();
    await A.getByTestId('answer-decades').waitFor();
    for (const k of DECADE_CHOICES) assert(await A.getByTestId(`answer-decade-${k}`).isVisible(), `decade picker shows ${SQUARES[k].short || SQUARES[k].label}`);
    assert(await A.getByTestId('answer-lock').isDisabled(), 'no decade chosen: nothing to lock yet');
    await A.getByTestId(`answer-decade-${decadeOf(s.year)}`).click();
    await shot(A, 'cats-02-player-decades');
    await A.getByTestId('answer-lock').click();
    await locked(A);
    // Bram picks a wrong decade
    const vb = await view(B);
    await B.getByTestId(`bingo-cell-${vb.game.mine.card.indexOf('dguess')}`).click();
    await B.getByTestId(`answer-decade-${DECADE_CHOICES.find((k) => k !== decadeOf(s.year))}`).click();
    await B.getByTestId('answer-lock').click();
    await locked(B);
    await H.locator('[data-testid="room-reveal"][data-ready="true"]').waitFor();
    await H.getByTestId('room-reveal').click();
    await A.locator('[data-testid="my-result"][data-correct="true"]').waitFor({ timeout: 15000 });
    await B.locator('[data-testid="my-result"][data-correct="false"]').waitFor({ timeout: 15000 });
    assert(true, `"Raad het decennium": the right decade for ${s.year} stamps the square, a wrong one does not`);
    assert(/Decennium: /.test(await H.getByTestId('room-results').textContent()), 'the spelleider sees which decade everybody chose');
    const firstYear = s.year;

    // round 2: older / newer than the previous song
    await H.getByTestId('room-next').click();
    for (const p of [A, B]) await waitRound(p, 2);
    await H.waitForFunction(() => window.__ttHost.session.room?.game?.round === 2 && window.__ttHost.session.room.phase === 'answering');
    s = await song(H);
    v = await view(A);
    assert(v.game.prevYear === firstYear, `the previous year (${firstYear}) is known on the phone`);
    const want = s.year <= firstYear ? 'older' : 'newer';
    const wrongKey = s.year === firstYear ? null : want === 'older' ? 'newer' : 'older';
    const open = (card, marks, key) => card.findIndex((k, i) => k === key && marks[i] == null);
    let cell = open(v.game.mine.card, v.game.mine.marks, want);
    if (cell >= 0) {
      await A.getByTestId(`bingo-cell-${cell}`).click();
      assert((await A.getByTestId('answer-prev-year').textContent()).trim() === String(firstYear), 'the order square names the previous year');
      await A.getByTestId('answer-lock').click();
      await locked(A);
    } else await A.getByTestId('answer-pass').click();
    const vb2 = await view(B);
    const bCell = wrongKey ? open(vb2.game.mine.card, vb2.game.mine.marks, wrongKey) : -1;
    if (bCell >= 0) { await B.getByTestId(`bingo-cell-${bCell}`).click(); await B.getByTestId('answer-lock').click(); await locked(B); } else await B.getByTestId('answer-pass').click();
    await H.locator('[data-testid="room-reveal"][data-ready="true"]').waitFor();
    await H.getByTestId('room-reveal').click();
    if (cell >= 0) await A.locator('[data-testid="my-result"][data-correct="true"]').waitFor({ timeout: 15000 });
    if (bCell >= 0) await B.locator('[data-testid="my-result"][data-correct="false"]').waitFor({ timeout: 15000 });
    assert(cell >= 0 || bCell >= 0, `"${want === 'older' ? 'Ouder' : 'Nieuwer'} dan vorige" (${firstYear} -> ${s.year}) judged on the server`);
    for (const p of pages) assert(p.errors.length === 0, `no page errors (${p.errors.join('; ')})`);

    // ---------- Quiz: only decade questions, every decade as an answer ----------
    await H.getByTestId('host-close').click();
    await H.getByTestId('host-setup-form').waitFor();
    const code2 = await createRoom(H);
    await joinRoom(A, server.url, code2, 'Anouk', { via: 'link' });
    await waitForPlayers(H, 1);
    await setCheck(H, 'room-game-quiz', true);
    await H.getByTestId('room-quiz-kinds').waitFor();
    for (const k of ['year', 'artist', 'title', 'pivot']) await setCat(H, `room-quiz-kind-${k}`, false);
    await setCat(H, 'room-quiz-kind-decade', true);
    await A.waitForFunction(() => JSON.stringify(window.__ttRoom.session.view?.settings.qcats) === '["decade"]');
    assert(/decennium/.test(await A.getByTestId('room-wait').textContent()), 'the player reads which kinds of question come');
    await shot(H, 'cats-03-host-quiz-kinds');
    await H.getByTestId('room-start').click();
    const waitQ = (round) => A.waitForFunction((r) => { const x = window.__ttRoom?.session?.view; return x?.phase === 'answering' && x.game.round === r && x.game.quiz.deadline; }, round, { timeout: 30000 });
    await waitQ(1);
    let q = (await view(A)).game.quiz;
    assert(q.type === 'decade' && q.options.length === 7 && q.options[0] === 'Jaren 60 of ouder' && q.options[6] === 'Jaren 20', `decade question with every decade (${q.options.join(' | ')})`);
    s = await song(H);
    await shot(A, 'cats-04-player-quiz-decade');
    await A.getByTestId(`quiz-option-${DECADE_CHOICES.indexOf(decadeOf(s.year))}`).click();
    await A.locator('[data-testid="quiz-my-result"][data-correct="true"]').waitFor({ timeout: 15000 });
    assert(true, `the right decade for ${s.year} scores`);
    assert(A.errors.length === 0 && H.errors.length === 0, `no page errors in the quiz (${[...A.errors, ...H.errors].join('; ')})`);
  } finally {
    await browser.close();
    server.stop();
    await rooms.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
