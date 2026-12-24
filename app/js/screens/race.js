// The countdown to the automatic reveal as a little race: a car that reaches the finish exactly
// at `at`. All movement is CSS (css/race.css); this only turns the server clock into negative
// animation delays, so every screen runs in step and a redraw or reload lands in the right spot.
import { esc } from '../ui.js';

/** How long before the end the flag and the speed lines pick up. */
export const RACE_SPRINT_MS = 700;

const wheel = (cx, r) => `<g><circle cx="${cx}" cy="${44 - r}" r="${r}" fill="#0d0714" stroke="#584670" stroke-width="1.4"/>
<g class="race-spokes"><circle cx="${cx}" cy="${44 - r}" r="${r - 4}" fill="#cdb9e2"/><path d="M${cx - r + 4} ${44 - r}h${2 * r - 8}M${cx} ${48 - 2 * r}v${2 * r - 8}" stroke="#170b24" stroke-width="1.8"/></g>
<circle cx="${cx}" cy="${44 - r}" r="2" fill="#ffc649"/></g>`;

const helmet = `<path d="M54 22v-7a11 11 0 0 1 22 0v7z" fill="#ffc649"/><path d="M64 11.5h11.5a11 11 0 0 1 .5 5.5H64a2.75 2.75 0 0 1 0-5.5z" fill="#170b24"/><path d="M57 9q4-5 11-4" fill="none" stroke="#fff4e6" stroke-width="1.6" stroke-linecap="round"/>`;

/** A side view facing right; the nose touches the right edge of the box. */
function carSvg(driver) {
  const head = driver
    ? `<circle cx="64" cy="13" r="12" fill="#fff4e6" stroke="#ffc649" stroke-width="2"/><text class="race-driver" x="64" y="18.5" text-anchor="middle" font-size="16">${esc(driver)}</text>`
    : helmet;
  return `<svg class="race-svg" viewBox="0 0 128 44" focusable="false">
<g class="race-body">
<path d="M3 8h17v5h-6l6 17h-8L8 13H3z" fill="#ff7ab6"/><rect x="1" y="6" width="5" height="17" rx="2" fill="#ffc649"/>
${head}
<path d="M14 35q0-13 16-15l18-3q4-1 6 4h22q7 0 16 5l30 6q6 2 6 5v3H16q-2 0-2-5z" fill="#ff5d73"/>
<path d="M38 35q2-11 14-11h26q9 1 13 11z" fill="#ff8a5c"/>
<path d="M20 31h24l8-4h24q14 1 40 8l-2 2q-26-6-40-6H54l-7 4H20z" fill="#ffc649"/>
<path d="M76 21l4-4h3l-1 6z" fill="#170b24"/>
<path d="M110 37h18v5h-20z" fill="#ff7ab6"/><rect x="123" y="32" width="5" height="10" rx="2" fill="#ffc649"/>
</g>
${wheel(28, 12)}${wheel(101, 10)}
</svg>`;
}

/**
 * `at` = server time of the finish, `ms` = the whole countdown, `now` = server time,
 * `driver` = an avatar emoji in the cockpit (a helmet without one). Decorative: the text
 * next to it says the same, so the whole track is hidden from screen readers.
 */
export function raceHtml({ at, ms, now, driver = '' }) {
  const left = Math.round(at - now);
  const vars = `--race-ms:${ms}ms;--race-delay:${left - ms}ms;--race-end:${left}ms;--race-sprint:${left - RACE_SPRINT_MS}ms;--race-steps:${Math.max(1, Math.round(ms / 1000))}`;
  return `<div class="race" data-testid="race" aria-hidden="true" style="${vars}">
<span class="race-road"><i class="race-dashes"></i></span>
<span class="race-line"></span>
<span class="race-flag"><i></i></span>
<span class="race-lane"><span class="race-run"><span class="race-car">
<span class="race-speed"><i></i><i></i><i></i><i></i><i></i></span><span class="race-flame"></span>${carSvg(driver)}
</span></span></span>
<span class="race-pop">${'<i></i>'.repeat(10)}</span>
</div>`;
}
