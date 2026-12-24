import { test } from 'node:test';
import assert from 'node:assert/strict';
import { raceHtml, RACE_SPRINT_MS } from '../../app/js/screens/race.js';

const vars = (html) => Object.fromEntries(/style="([^"]*)"/.exec(html)[1].split(';').map((p) => p.split(':')));
const at = 100000;

test('bij het begin van het aftellen staat de auto aan de start', () => {
  const v = vars(raceHtml({ at, ms: 4000, now: at - 4000 }));
  assert.equal(v['--race-delay'], '0ms');
  assert.equal(v['--race-ms'], '4000ms');
  assert.equal(v['--race-end'], '4000ms');
  assert.equal(v['--race-sprint'], `${4000 - RACE_SPRINT_MS}ms`);
  assert.equal(v['--race-steps'], '4');
});

test('halverwege begint de animatie halverwege (negatieve vertraging)', () => {
  const v = vars(raceHtml({ at, ms: 4000, now: at - 1500 }));
  assert.equal(v['--race-delay'], '-2500ms');
  assert.equal(v['--race-end'], '1500ms');
});

test('na het einde staat alles voorbij de finish', () => {
  const v = vars(raceHtml({ at, ms: 4000, now: at + 200 }));
  assert.equal(v['--race-delay'], '-4200ms');
  assert.equal(v['--race-end'], '-200ms');
});

test('duurt het langer dan de aftelling, dan wacht de auto aan de start', () => {
  const v = vars(raceHtml({ at, ms: 4000, now: at - 5000 }));
  assert.equal(v['--race-delay'], '1000ms');
});

test('de baan is verborgen voor schermlezers en de coureur wordt ge-escapet', () => {
  const html = raceHtml({ at, ms: 4000, now: at, driver: '<img src=x>' });
  assert.match(html, /aria-hidden="true"/);
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img src=x&gt;'));
});

test('met avatar in de cockpit, zonder avatar een helmpje', () => {
  assert.ok(raceHtml({ at, ms: 4000, now: at, driver: '🦊' }).includes('🦊'));
  assert.ok(!raceHtml({ at, ms: 4000, now: at }).includes('race-driver'));
});
