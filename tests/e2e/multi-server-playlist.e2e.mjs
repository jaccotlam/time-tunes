// Through the room server: with an own playlist active, the spelleider's app sends that
// playlist to the server at the start, and every song of the game comes from it.
import { startServer, launch, assert } from './helpers.mjs';
import { TRACKS } from './playlist-fixture.mjs';
import { startRoomServer, phone, createRoom, joinRoom, waitForPlayers, serverHost, reveal, lobbyPanel, closeLobbyPanel } from './multi-helpers.mjs';

export default async function run() {
  const rooms = await startRoomServer();
  const server = await startServer();
  const browser = await launch();
  try {
    const host = await phone(browser, rooms, { seed: 7 });
    await host.context.addInitScript((tracks) => {
      localStorage.setItem('timetunesr.playlists.v1', JSON.stringify({ v: 1, lists: [{ id: 'demo', name: 'Feestje', tracks }] }));
      localStorage.setItem('timetunesr.activeDeck.v1', JSON.stringify('demo'));
    }, TRACKS);
    await host.page.goto(server.url + '#/spelleider');
    const code = await createRoom(host.page);
    const a = await phone(browser, rooms);
    await joinRoom(a.page, server.url, code, 'Anouk', { via: 'code' });
    await waitForPlayers(host.page, 1);
    await lobbyPanel(host.page, 'spel');
    await host.page.getByTestId('room-game-timeline').click();
    await closeLobbyPanel(host.page);
    await host.page.getByTestId('room-start').click();
    const ids = new Set(TRACKS.map((t) => t.itunesId));
    const titles = new Set(TRACKS.map((t) => t.title));
    for (let round = 1; round <= 3; round++) {
      await host.page.locator('[data-testid="screen-room-host"][data-view="answering"]').waitFor();
      await a.page.waitForFunction((r) => window.__ttRoom.session.view?.game?.round === r, round);
      const { song } = await serverHost(host.page);
      assert(ids.has(song.itunesId) && titles.has(song.title), `round ${round}: "${song.title}" comes from the own playlist`);
      const v = await a.page.evaluate(() => window.__ttRoom.session.view);
      assert(v.game.mine.timeline.every((c) => titles.has(c.title)), `round ${round}: the player's timeline holds only playlist songs`);
      await reveal(host.page);
      await host.page.locator('[data-testid="screen-room-host"][data-view="revealed"]').waitFor();
      await host.page.getByTestId('room-next').click();
    }
    assert(host.page.errors.length === 0 && a.page.errors.length === 0, `no page errors (${[...host.page.errors, ...a.page.errors].join('|')})`);
  } finally {
    await browser.close(); server.stop(); await rooms.stop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
