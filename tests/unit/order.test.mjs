// "Really random" (multi/order.js): every card of a big deck equally likely early in a game,
// a deck bigger than a room takes is sampled (not cut), a new game in the same room first
// plays the songs that were not played yet, artists are spread without losing a card, the
// seed comes from crypto, and the played history never reaches a player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  orderSongs, dealStart, spreadArtists, songKey, songText, hashKey, artistKey, markPlayed, nextGame, emptyHistory, cleanHistory, gameSeed, HISTORY_MAX, SPREAD_GAP,
} from '../../app/js/multi/order.js';
import { seededRandom, shuffle } from '../../app/js/logic.js';
import { fitCards, MAX_CARDS, SERVER_PROTOCOL_VERSION as V } from '../../app/js/multi/server-protocol.js';
import { createRoomServer } from '../../server/core.mjs';
import { createGame } from '../../app/js/logic.js';
import { buildMix } from '../../app/js/multi/mix.js';
import { eraOf } from '../../app/js/balance.js';

const deck = (n, artists = 300) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, year: 1960 + (i % 60), title: `Liedje ${i}`, artist: `Artiest ${i % artists}`, itunesId: 1000 + i }));
const byId = (cards) => Object.fromEntries(cards.map((c) => [c.id, c]));

test('willekeurig: over veel spellen komt elke kaart van 2000 even vaak bij de eerste 30', (t) => {
  const cards = deck(2000);
  const songs = byId(cards);
  const ids = cards.map((c) => c.id);
  const GAMES = 4000;
  const hits = new Map(ids.map((id) => [id, 0]));
  for (let s = 1; s <= GAMES; s++) {
    for (const id of orderSongs(ids, songs, { rand: seededRandom(s * 2654435761) }).slice(0, 30)) hits.set(id, hits.get(id) + 1);
  }
  const expected = (GAMES * 30) / 2000; // 60
  const counts = [...hits.values()];
  const chi = counts.reduce((x, c) => x + ((c - expected) ** 2) / expected, 0);
  // chi-square with 1999 degrees of freedom: mean 1999, sd ~63; far outside means a bias
  t.diagnostic(`eerste 30 over ${GAMES} spellen: verwacht ${expected} per kaart, min ${Math.min(...counts)}, max ${Math.max(...counts)}, chi² ${chi.toFixed(0)} (df 1999)`);
  assert.ok(chi < 1999 + 6 * 63, `chi² ${chi}`);
  const head = ids.slice(0, 200).reduce((x, id) => x + hits.get(id), 0) / 200;
  const tail = ids.slice(-200).reduce((x, id) => x + hits.get(id), 0) / 200;
  assert.ok(Math.abs(head - tail) < expected * 0.15, `begin van de lijst ${head} vs eind ${tail}`);
});

test('een deck groter dan een kamer neemt: een eerlijke steekproef, niet de eerste 2000', () => {
  const cards = deck(3000);
  const seen = new Map(cards.map((c) => [c.id, 0]));
  const RUNS = 300;
  for (let r = 0; r < RUNS; r++) {
    const f = fitCards(cards, { rand: seededRandom(r + 7) });
    assert.equal(f.cards.length, MAX_CARDS);
    assert.equal(f.cut, 1000);
    for (const c of f.cards) seen.set(c.id, seen.get(c.id) + 1);
  }
  const late = cards.slice(2000).reduce((x, c) => x + seen.get(c.id), 0) / 1000;
  const early = cards.slice(0, 1000).reduce((x, c) => x + seen.get(c.id), 0) / 1000;
  assert.ok(late > RUNS * 0.6 && early < RUNS * 0.73, `kaart 2001-3000 doet mee (${late}), kaart 1-1000 niet altijd (${early})`);
});

test('artiesten verspreid: niets kwijt of dubbel, vast per seed, één artiest doet niets', () => {
  for (let s = 1; s <= 50; s++) {
    const cards = deck(200, 4 + (s % 7));
    const songs = byId(cards);
    const a = orderSongs(cards.map((c) => c.id), songs, { rand: seededRandom(s) });
    const b = orderSongs(cards.map((c) => c.id), songs, { rand: seededRandom(s) });
    assert.deepEqual(a, b, 'deterministisch');
    assert.deepEqual([...a].sort(), cards.map((c) => c.id).sort(), 'zelfde kaarten');
    // with 4+ artists a clash within the gap can be avoided nearly everywhere (a plain shuffle: ~100)
    const clashesOf = (l) => {
      let n = 0;
      for (let i = 1; i < l.length; i++) for (let k = Math.max(0, i - SPREAD_GAP); k < i; k++) if (artistKey(songs[l[i]]) === artistKey(songs[l[k]])) n++;
      return n;
    };
    const plain = clashesOf(shuffle(cards.map((c) => c.id), seededRandom(s)));
    assert.ok(clashesOf(a) < plain / 5, `seed ${s}: ${clashesOf(a)} keer dezelfde artiest kort na elkaar (gewoon geschud: ${plain})`);
  }
  const one = deck(50, 1);
  const list = one.map((c) => ({ ...c }));
  assert.deepEqual(spreadArtists(list).map((c) => c.id), list.map((c) => c.id), 'één artiest: niets te doen');
  assert.equal(artistKey({ artist: 'Beyoncé feat. Jay-Z' }), artistKey({ artist: 'BEYONCE' }), 'hoofdartiest, hoofdletters en accenten tellen niet');
  assert.equal(songKey({ title: 'Song - 2011 Remaster', artist: 'The Band' }), songKey({ title: 'Song', artist: 'band' }));
});

const real = JSON.parse(readFileSync(new URL('../../app/data/deck.json', import.meta.url), 'utf8')).cards;
const realSongs = byId(real);
const realIds = real.map((c) => c.id);
const seed = (s) => seededRandom((s * 2654435761) >>> 0);

test('echt deck: nooit 3 keer hetzelfde decennium achter elkaar, elk decennium in verhouding, elk nummer even vaak', (t) => {
  const GAMES = 1500;
  const share = {};
  for (const c of real) share[eraOf(c.year)] = (share[eraOf(c.year)] || 0) + 1 / real.length;
  const hits = new Map(realIds.map((id) => [id, 0]));
  for (let s = 1; s <= GAMES; s++) {
    const order = orderSongs(realIds, realSongs, { rand: seed(s) });
    const eras = order.slice(0, 30).map((id) => eraOf(realSongs[id].year));
    for (let i = 2; i < eras.length; i++) assert.ok(!(eras[i] === eras[i - 1] && eras[i] === eras[i - 2]), `seed ${s}: ${eras}`);
    for (const [era, p] of Object.entries(share)) {
      const n = eras.slice(0, 15).filter((e) => e === Number(era)).length;
      assert.ok(n <= 15 * p + 2, `seed ${s}: ${n} keer ${era}0 in de eerste 15`);
    }
    for (const id of order.slice(0, 15)) hits.set(id, hits.get(id) + 1);
  }
  const expected = (GAMES * 15) / real.length;
  const chi = [...hits.values()].reduce((x, c) => x + ((c - expected) ** 2) / expected, 0);
  const df = real.length - 1;
  t.diagnostic(`eerste 15 over ${GAMES} spellen: chi² ${chi.toFixed(0)} (df ${df})`);
  assert.ok(chi < df + 6 * Math.sqrt(2 * df), `chi² ${chi}`);
});

test('groepsmix: de nummers van de spelers komen om de beurt', (t) => {
  const cards = Array.from({ length: 125 }, (_, i) => ({ id: `c${i}`, year: 1960 + ((i * 7) % 60), title: `Liedje ${i}`, artist: `Artiest ${i}`, from: [`p${i % 5}`] }));
  const songs = byId(cards);
  const GAMES = 500;
  let uneven = 0;
  for (let s = 1; s <= GAMES; s++) {
    const first = orderSongs(cards.map((c) => c.id), songs, { rand: seed(s) }).slice(0, 10).map((id) => songs[id].from[0]);
    for (let i = 1; i < first.length; i++) assert.notEqual(first[i], first[i - 1], `seed ${s}: ${first}`);
    const counts = [0, 1, 2, 3, 4].map((p) => first.filter((x) => x === `p${p}`).length);
    assert.ok(counts.every((n) => n >= 1 && n <= 3), `seed ${s}: ${counts}`);
    if (counts.some((n) => n !== 2)) uneven++;
  }
  // exceptions: breaking up three of one decade can pull a later turn into the first 10
  t.diagnostic(`niet precies 2 per speler in de eerste 10: ${uneven} van ${GAMES} spellen`);
  assert.ok(uneven < GAMES * 0.05, `${uneven}`);
  // a song of several players counts for one of them; songs of nobody take part too
  const mixed = cards.map((c, i) => (i % 10 === 0 ? { ...c, from: ['p0', 'p1'] } : i % 11 === 0 ? { ...c, from: undefined } : c));
  const order = orderSongs(mixed.map((c) => c.id), byId(mixed), { rand: seed(1) });
  assert.deepEqual([...order].sort(), mixed.map((c) => c.id).sort());
});

test('startkaarten: uit de middelste helft van de jaren, verschillende jaren, niets kwijt, nieuwe eerst', () => {
  const years = real.map((c) => c.year).sort((a, b) => a - b);
  const low = years[Math.floor((years.length - 1) * 0.25)];
  const high = years[Math.ceil((years.length - 1) * 0.75)];
  for (let s = 1; s <= 300; s++) {
    const { start, pile } = dealStart(realIds, realSongs, 8, { rand: seed(s) });
    assert.equal(start.length, 8);
    const got = start.map((id) => realSongs[id].year);
    assert.ok(got.every((y) => y >= low && y <= high), `seed ${s}: ${got} buiten ${low}-${high}`);
    assert.equal(new Set(got).size, 8, `seed ${s}: ${got}`);
    assert.deepEqual([...start, ...pile].sort(), [...realIds].sort());
  }
  // played songs stay at the back, also for the start cards
  const played = markPlayed(nextGame(emptyHistory()), real.slice(0, 100));
  const old = new Set(real.slice(0, 100).map((c) => c.id));
  const { start, pile } = dealStart(realIds, realSongs, 4, { rand: seed(2), history: played });
  assert.ok(start.every((id) => !old.has(id)));
  assert.ok(pile.slice(0, 66).every((id) => !old.has(id)) && pile.slice(66).every((id) => old.has(id)));
  // no different years to be had: still enough cards
  const flat = deck(6, 6).map((c) => ({ ...c, year: 1990 }));
  assert.equal(dealStart(flat.map((c) => c.id), byId(flat), 3, { rand: seed(3) }).start.length, 3);
});

test('geschiedenis: niet gespeelde nummers eerst, dan de oudste; begrensd; seed uit crypto', () => {
  const cards = deck(40, 40);
  const songs = byId(cards);
  let h = nextGame(emptyHistory());
  h = markPlayed(h, cards.slice(0, 10)); // game 1 played 0..9
  h = nextGame(h);
  h = markPlayed(h, cards.slice(10, 20)); // game 2 played 10..19
  const order = orderSongs(cards.map((c) => c.id), songs, { rand: seededRandom(3), history: h });
  const idx = (id) => Number(id.slice(1));
  assert.ok(order.slice(0, 20).every((id) => idx(id) >= 20), 'eerst de 20 nooit gespeelde');
  assert.ok(order.slice(20, 30).every((id) => idx(id) < 10), 'dan die van het oudste spel');
  assert.ok(order.slice(30).every((id) => idx(id) >= 10 && idx(id) < 20), 'dan die van het laatste spel');
  // bounded
  let big = nextGame(emptyHistory());
  big = markPlayed(big, deck(HISTORY_MAX + 500, 9999));
  assert.equal(Object.keys(big.keys).length, HISTORY_MAX);
  assert.deepEqual(cleanHistory({ n: 1, keys: { __proto__: 1, x: 'y', ok: 1 } }).keys, { ok: 1 });
  assert.deepEqual(cleanHistory('rommel'), emptyHistory());
  const seeds = new Set(Array.from({ length: 100 }, gameSeed));
  assert.ok(seeds.size > 95 && [...seeds].every((x) => Number.isInteger(x) && x >= 0 && x < 2 ** 32));
  // solo: createGame takes the history too
  const g = createGame({ names: ['A', 'B'], cards, seed: 9, history: h });
  const dealt = [...g.players.flatMap((p) => p.timeline), ...g.pile];
  assert.ok(dealt.slice(0, 20).every((id) => idx(id) >= 20), 'solo: ook eerst nieuwe nummers');
  // mix: songs not played yet first per player
  const contrib = { p1: { tracks: cards.slice(0, 30).map((c, i) => ({ spotifyId: `${'a'.repeat(16)}${String(i).padStart(6, '0')}`, title: c.title, artist: c.artist, year: c.year, sure: true, itunesId: c.itunesId })) } };
  const mix = buildMix(contrib, { seed: 4, need: 5, max: 10, history: h });
  assert.ok(mix.every((c) => idx(cards.find((x) => x.title === c.title).id) >= 20), 'mix: eerst niet gespeelde');
});

// ---------- the room server: rematch without repeats, history stays on the server ----------
const ORIGIN = 'http://localhost:8080';
const flush = () => new Promise((r) => setTimeout(r, 15));
function ws(core, code) {
  const up = core.upgrade({ path: `/rooms/${code}/ws`, origin: ORIGIN, ip: '10.0.0.2' });
  const msgs = [];
  const p = { msgs };
  p.conn = up.attach({ send: (text) => msgs.push(text === 'pong' ? 'pong' : JSON.parse(text)), close: () => {} });
  p.send = (m) => p.conn.message(JSON.stringify(m));
  p.last = (t) => [...msgs].reverse().find((m) => m.t === t) || null;
  return p;
}

test('kamer: een nieuw potje speelt eerst de nummers die nog niet gespeeld zijn; de geschiedenis blijft op de server', async () => {
  const now = 7_000_000;
  const core = createRoomServer({ now: () => now });
  const res = core.http({ method: 'POST', path: '/rooms', origin: ORIGIN, ip: '10.0.0.1', body: JSON.stringify({ v: V, id: 'owner01', name: 'Ilse', settings: { game: 'bingo', size: 3 } }) });
  const { code, token } = res.body;
  const host = ws(core, code);
  host.send({ t: 'hello', v: V, code, id: 'owner01', token });
  const a = ws(core, code);
  a.send({ t: 'hello', v: V, code, id: 'playerA1', name: 'Sam' });
  const b = ws(core, code);
  b.send({ t: 'hello', v: V, code, id: 'playerB1', name: 'Lisa' });
  await flush();
  const cards = deck(30, 30).map((c) => ({ ...c, id: c.id.replace('c', '0') }));
  const playGame = async (rounds) => {
    host.send({ t: 'start', cards });
    await flush();
    const seen = [];
    for (let r = 0; r < rounds; r++) {
      const st = host.last('state');
      assert.ok(st.lead?.song, JSON.stringify(host.last('error')));
      seen.push(st.lead.song.title);
      host.send({ t: 'reveal' });
      await flush();
      if (r === rounds - 1) break; // the next song is never drawn
      host.send({ t: 'next' });
      await flush();
    }
    host.send({ t: 'lobby' });
    await flush();
    return seen;
  };
  const g1 = await playGame(12);
  const g2 = await playGame(12);
  assert.deepEqual(g2.filter((x) => g1.includes(x)), [], `g1 ${g1} / g2 ${g2}`);
  assert.equal(g2.filter((x) => g1.includes(x)).length, 0, 'potje 2: geen enkel nummer van potje 1 (er waren nog 18 ongespeelde)');
  const g3 = await playGame(10);
  assert.deepEqual(g3.slice(0, 6).filter((x) => g1.includes(x) || g2.includes(x)), [], 'potje 3: eerst de laatste 6 ongespeelde');
  assert.ok(g3.slice(6).every((x) => g1.includes(x)), 'daarna die van het oudste potje');
  // the history never reaches a player (no peeking): only server state and the owner's backup
  const playerText = JSON.stringify([...a.msgs, ...b.msgs]);
  assert.ok(!playerText.includes('"played"') && !playerText.includes('artiest 1|'), 'geen geschiedenis bij een speler');
  const snap = host.last('backup').snap;
  assert.equal(snap.played.n, 3);
  assert.ok(Object.keys(snap.played.keys).length >= 30 - 2);
  // after a Node restart (restore from the owner's backup) the history is still there
  const core2 = createRoomServer({ now: () => now });
  const r = core2.http({ method: 'POST', path: `/rooms/${code}/restore`, origin: ORIGIN, ip: '10.0.0.1', body: JSON.stringify({ v: V, id: 'owner01', token, snap }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.restored, true);
});

test('geschiedenis compact: korte hash-sleutels, oude tekst-sleutels worden omgezet, niets gekopieerd als er niets verandert', () => {
  assert.equal(HISTORY_MAX, 1500);
  const song = { title: 'Song - 2011 Remaster', artist: 'The Band' };
  assert.match(songKey(song), /^[0-9a-z]{1,11}$/, 'a short hash, no text of the song');
  assert.equal(songKey(song), hashKey(songText(song)));
  assert.equal(songText(song), songText({ title: 'Song', artist: 'band' }));
  assert.notEqual(songKey(song), songKey({ title: 'Other', artist: 'band' }));
  // an old history (text keys, as stored before): the same songs count as played
  const cards = deck(40, 40);
  const old = { n: 2, keys: Object.fromEntries([...cards.slice(0, 10).map((c) => [songText(c), 1]), ...cards.slice(10, 20).map((c) => [songText(c), 2])]) };
  const conv = cleanHistory(old);
  assert.equal(Object.keys(conv.keys).length, 20);
  assert.ok(Object.keys(conv.keys).every((k) => /^[0-9a-z]{1,11}$/.test(k)), 'converted to hashes');
  assert.equal(conv.keys[songKey(cards[0])], 1);
  assert.equal(conv.keys[songKey(cards[15])], 2);
  const order = orderSongs(cards.map((c) => c.id), byId(cards), { rand: seededRandom(5), history: old });
  const idx = (id) => Number(id.slice(1));
  assert.ok(order.slice(0, 20).every((id) => idx(id) >= 20), 'old history: still the unplayed ones first');
  assert.ok(order.slice(20, 30).every((id) => idx(id) < 10), 'then the oldest game');
  // a clean history is used as it is; marking songs that are already marked copies nothing
  assert.equal(cleanHistory(conv), conv);
  const again = markPlayed(conv, cards.slice(10, 12));
  assert.equal(again, conv, 'nothing new: the same object');
  const more = markPlayed(conv, [cards[30]]);
  assert.notEqual(more, conv);
  assert.equal(Object.keys(more.keys).length, 21);
  assert.equal(Object.keys(conv.keys).length, 20, 'the old object is not changed');
  // an old history of 4000 text keys: the newest 1500 stay
  const big = { n: 8, keys: Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`artiest ${i}|liedje ${i}`, 1 + Math.floor(i / 500)])) };
  const cut = cleanHistory(big);
  assert.equal(Object.keys(cut.keys).length, HISTORY_MAX);
  assert.equal(cut.keys[hashKey('artiest 3999|liedje 3999')], 8, 'the newest kept');
  assert.equal(cut.keys[hashKey('artiest 0|liedje 0')], undefined, 'the oldest forgotten');
  const bytes = JSON.stringify(cut).length;
  assert.ok(bytes < 35_000, `1500 keys: ${bytes} bytes (text keys were ${JSON.stringify(big).length})`);
});

test('kamer: een nummer telt pas als gespeeld vanaf het onthullen; de kamer blijft ruim onder de Durable Object-grens met 2000 kaarten', async (t) => {
  const core = createRoomServer({ now: () => 7_000_000 });
  const res = core.http({ method: 'POST', path: '/rooms', origin: ORIGIN, ip: '10.0.0.1', body: JSON.stringify({ v: V, id: 'owner01', name: 'Ilse', settings: { game: 'bingo', size: 3 } }) });
  const { code, token } = res.body;
  const host = ws(core, code);
  host.send({ t: 'hello', v: V, code, id: 'owner01', token });
  const a = ws(core, code);
  a.send({ t: 'hello', v: V, code, id: 'playerA1', name: 'Sam' });
  await flush();
  const hub = core.rooms.get(code);
  const cards = deck(30, 30).map((c) => ({ ...c, id: c.id.replace('c', '0') }));
  host.send({ t: 'start', cards });
  await flush();
  const first = host.last('state').lead.song;
  assert.equal(hub.state.played.keys[songKey(first)], undefined, 'still being answered: not played yet');
  host.send({ t: 'reveal' });
  await flush();
  assert.equal(hub.state.played.keys[songKey(first)], 1, 'revealed: played');
  const h1 = hub.state.played;
  host.send({ t: 'settings', patch: {} });
  a.send({ t: 'react', emoji: '🎉' });
  await flush();
  assert.equal(hub.state.played, h1, 'other changes: the history is not copied again');
  host.send({ t: 'next' });
  await flush();
  const second = host.last('state').lead.song;
  host.send({ t: 'lobby' }); // back to the lobby before the reveal: that song may come again
  await flush();
  assert.equal(hub.state.played.keys[songKey(second)], undefined);
  assert.ok(!JSON.stringify(a.msgs).includes('"played"'), 'never to a player');
  // the stored value of a room with a 2000-card game and a full history (Cloudflare: one value)
  const big = Array.from({ length: MAX_CARDS }, (_, i) => ({
    id: `k${i}`, year: 1960 + (i % 60), title: `A realistic song title number ${i} (Live)`, artist: `Some Artist Name ${i % 400}`,
    itunesId: 1_000_000_000 + i, spotifyId: `${'4uLU6hMCjMI75M1A2tKUQC'.slice(0, 16)}${String(i).padStart(6, '0')}`,
  }));
  const fit = fitCards(big);
  host.send({ t: 'start', cards: fit.cards });
  await flush();
  assert.equal(hub.state.room.phase, 'answering', JSON.stringify(host.last('error')));
  hub.state.played = markPlayed(nextGame(hub.state.played), Array.from({ length: HISTORY_MAX }, (_, i) => ({ title: `Gespeeld ${i}`, artist: `Band ${i}` })));
  const value = Buffer.byteLength(JSON.stringify(hub.state));
  const history = Buffer.byteLength(JSON.stringify(hub.state.played));
  t.diagnostic(`room value with ${fit.cards.length} cards and ${HISTORY_MAX} played keys: ${(value / 1024).toFixed(0)} kB (history ${(history / 1024).toFixed(1)} kB); Durable Object limit 2048 kB`);
  assert.ok(history < 35_000, `history ${history}`);
  assert.ok(value < 1024 * 1024, `well under the 2 MiB value limit: ${value}`);
});
