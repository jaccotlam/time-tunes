// Balanced chance (app/js/balance.js): every choice stays a surprise but is shared out evenly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eraOf, evenOrder, takeTurns, balancedSequence, balancedAt } from '../../app/js/balance.js';
import { seededRandom } from '../../app/js/logic.js';

const SIZES = { a: 40, b: 25, c: 20, d: 10, e: 5 };
const items = Object.entries(SIZES).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => `${g}${i}`));
const groupOf = (x) => x[0];
const seed = (s) => seededRandom((s * 2654435761) >>> 0);

test('eraOf: het decennium, alles voor 1960 samen, zonder jaar 0', () => {
  assert.equal(eraOf(1984), 198);
  assert.equal(eraOf('2004'), 200);
  assert.equal(eraOf(1959), 195);
  assert.equal(eraOf(1935), 195);
  assert.equal(eraOf(undefined), 0);
});

test('evenOrder: niets kwijt of dubbel, vast per seed, elk begin houdt elke groep in verhouding', () => {
  const N = items.length;
  const G = Object.keys(SIZES).length;
  for (let s = 1; s <= 200; s++) {
    const out = evenOrder(items, groupOf, seed(s));
    assert.deepEqual([...out].sort(), [...items].sort());
    assert.deepEqual(out, evenOrder(items, groupOf, seed(s)));
    const count = {};
    out.forEach((x, i) => {
      count[groupOf(x)] = (count[groupOf(x)] || 0) + 1;
      // item k of a group of n is due inside the k-th n-th of the list, so at any moment each
      // group is less than one off its own pace; summed over the G groups that gives the bound
      // 1 + p * (G - 2) on the first i+1 places, p being the group's share
      for (const [g, n] of Object.entries(SIZES)) {
        const off = Math.abs((count[g] || 0) - ((i + 1) * n) / N);
        assert.ok(off < 1 + (n / N) * (G - 2), `seed ${s}, place ${i}, group ${g}: ${off}`);
      }
    });
  }
});

test('evenOrder: elk item komt even vaak vooraan', () => {
  const GAMES = 3000;
  const hits = new Map(items.map((x) => [x, 0]));
  for (let s = 1; s <= GAMES; s++) {
    for (const x of evenOrder(items, groupOf, seed(s)).slice(0, 10)) hits.set(x, hits.get(x) + 1);
  }
  const expected = (GAMES * 10) / items.length; // 300
  const chi = [...hits.values()].reduce((x, c) => x + ((c - expected) ** 2) / expected, 0);
  assert.ok(chi < 99 + 6 * 14, `chi² ${chi} (df 99)`);
});

test('takeTurns: om de beurt, nooit twee keer dezelfde zolang er een ander is', () => {
  const lists = ['a', 'b', 'c'].map((g, j) => Array.from({ length: 4 + j * 3 }, (_, i) => `${g}${i}`));
  for (let s = 1; s <= 300; s++) {
    const out = takeTurns(lists, seed(s));
    assert.equal(out.length, 4 + 7 + 10);
    for (const l of lists) assert.deepEqual(out.filter((x) => x[0] === l[0][0]), l, 'eigen volgorde blijft');
    // the first 4 rounds hold all three lists, the next 3 rounds two
    for (let r = 0; r < 4; r++) assert.equal(new Set(out.slice(r * 3, r * 3 + 3).map(groupOf)).size, 3);
    for (let i = 1; i < 4 * 3 + 3 * 2; i++) assert.notEqual(out[i][0], out[i - 1][0], `seed ${s}: ${out}`);
  }
  assert.deepEqual(takeTurns([[], []]), []);
});

test('balancedSequence: elke zak even vaak, niet te lang hetzelfde, korter is het begin van langer', () => {
  const values = ['A', 'B', 'C', 'D'];
  for (const [copies, maxRun] of [[1, 1], [2, 1], [2, 2]]) {
    for (let s = 1; s <= 100; s++) {
      const out = balancedSequence(values, 64, seed(s), { copies, maxRun });
      assert.equal(out.length, 64);
      const bag = values.length * copies;
      for (let i = 0; i + bag <= out.length; i += bag) {
        for (const v of values) assert.equal(out.slice(i, i + bag).filter((x) => x === v).length, copies);
      }
      for (let i = maxRun; i < out.length; i++) {
        assert.ok(!out.slice(i - maxRun, i + 1).every((x) => x === out[i]), `seed ${s}: ${out.join('')}`);
      }
      assert.deepEqual(balancedSequence(values, 11, seed(s), { copies, maxRun }), out.slice(0, 11));
    }
  }
  for (let n = 0; n < 20; n++) {
    assert.equal(balancedAt(values, n, 77, { copies: 2 }), balancedSequence(values, 20, seededRandom(77), { copies: 2 })[n]);
  }
  assert.deepEqual(balancedSequence([], 5), []);
  assert.deepEqual(balancedSequence(['x'], 3), ['x', 'x', 'x']);
});
