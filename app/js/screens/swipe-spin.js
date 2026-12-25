// Discobingo, the spelleider: swipe (or throw with the mouse) the disco ball to start the next
// round. It starts on the main button while that reads "Draai de discobal", or on the ball
// itself after the reveal. The big ball that follows the hand lives on document.body, so the
// screen can redraw underneath it. Tapping the button keeps working as before.
import { createDiscoBall } from '../discoball.js';
import { esc, vibrate, reducedMotion } from '../ui.js';

const BUTTON = '[data-testid="room-next"][data-state="spin"]';
const BALL = '.disco-stage-host .disco-ball-box, .ph-ball .disco-ball-box';
const SLOP = 10;              // px before a press becomes a drag (or stops being a tap)
const BALL_R = 0.335;         // the ball in its square canvas (discoball.js)
const BALL_Y = 0.545;         // height of the ball's centre in that canvas
const TICK_RAD = 0.5;         // a small buzz every so much of a turn
const MIN_SPIN = 4.5;         // rad/s the ball keeps after the slowest throw that counts
const MAX_SPIN = 14;
const GROW_MS = 180;
const BACK_MS = 220;
const FLY_MS = 280;
const SEEN_MS = 320;          // the thrown ball is on screen at least this long before it flies off
const NO_ROUND_MS = 2500;     // no new round by then (no connection): give up
const HOVER_RAD = 0.26;       // about 15 degrees

/* ---------- does this count as a throw? ---------- */

/** The thresholds for a pointer. A mouse covers ground much faster than a thumb. */
export function flickLimits(pointerType, { width = 390, ball = 230 } = {}) {
  if (pointerType === 'mouse') return { minSpeed: 0.6, minDist: 60, farDist: Math.min(420, ball * 1.6) };
  return { minSpeed: 0.35, minDist: 40, farDist: 0.55 * width };
}

/**
 * samples: [{ x, y, t }] from pointerdown on (px, ms). A throw counts when the hand is still
 * moving fast enough over the last 80 ms, or has travelled far and did not come back.
 * Returns { start, dir: -1 | 0 | 1, speed: px/ms }.
 */
export function flickDecision(samples, { minSpeed = 0.35, minDist = 40, farDist = 215, windowMs = 80, backSlack = 24 } = {}) {
  if (!samples || samples.length < 2) return { start: false, dir: 0, speed: 0 };
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dx = last.x - first.x;
  const dir = Math.sign(dx);
  // where the pointer was `windowMs` ago (interpolated: a finger held still sends no events)
  const from = Math.max(first.t, last.t - windowMs);
  let xThen = first.x;
  let excursion = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    if (a.t <= from && from <= b.t) xThen = b.t > a.t ? a.x + (b.x - a.x) * ((from - a.t) / (b.t - a.t)) : b.x;
    excursion = Math.max(excursion, (b.x - first.x) * dir);
  }
  const v = ((last.x - xThen) / Math.max(16, last.t - from)) * dir; // along the throw
  const fast = v >= minSpeed && Math.abs(dx) >= minDist;
  const far = Math.abs(dx) > farDist && excursion - Math.abs(dx) <= backSlack && v > -0.1;
  return { start: dir !== 0 && (fast || far), dir, speed: Math.abs(v) };
}

/* ---------- the button ---------- */

const SPIN_ICON = `<svg class="ico swipe-ico" viewBox="0 0 34 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="17" cy="13" r="8" stroke-width="2"/><path d="M17 5V2M9.3 11h15.4M9.3 15.5h15.4M17 5c-4.5 4-4.5 12 0 16M17 5c4.5 4 4.5 12 0 16" stroke-width="1.3"/>
  <path d="M5 8.5c-2 2.8-2 6.2 0 9M3 17.8l2.4.2.3-2.4M29 8.5c2 2.8 2 6.2 0 9M31 17.8l-2.4.2-.3-2.4" stroke-width="1.8" opacity=".75"/>
</svg>`;

/** The inside of the "Draai de discobal" button: the hint under the label comes from the css. */
export const spinButtonInner = (label) => `${SPIN_ICON}<span class="swipe-label"><span>${esc(label)}</span><i class="swipe-hint" aria-hidden="true"></i></span>`;

/* ---------- the gesture ---------- */

/**
 * root: the host screen. canStart(): may the next round be started right now? round(): the
 * running round. categories(): the ball's categories. stage(): the disco stage on screen.
 * onStart(): start the next round, synchronously (inside the gesture); false = not started.
 */
export function createSwipeSpin({ root, canStart, round, categories, stage, onStart }) {
  let g = null;       // the pointer that is down
  let layer = null;   // the big ball over the screen
  let pending = null; // { round, flick }: how the next round's ball starts
  let hover = null;   // the mouse over the ball in the strip
  let tip = null;
  let tipTimer = 0;
  let destroyed = false;

  const ballBox = () => root.querySelector(BALL);
  const centreOf = (r) => ({ x: r.left + r.width / 2, y: r.top + r.width * BALL_Y });
  const moveTo = (l, to) => `translate(${to.x - l.cx}px, ${to.y - l.cy}px) scale(${to.size / l.size})`;

  /* ----- the layer ----- */

  function openLayer(origin) {
    closeLayer();
    const vw = window.innerWidth, vh = window.innerHeight;
    const box = ballBox();
    const rect = box?.getBoundingClientRect();
    // a laptop or tv: the ball grows where it is; a phone: it comes down under the thumb
    const inPlace = vw >= 900 && !!box?.closest('.disco-stage.is-big');
    const size = Math.round(inPlace ? Math.max(240, rect.width * 1.6) : Math.min(340, vw * 0.86, vh * 0.46));
    const edge = size * 0.4;
    const clamp = (v, max) => Math.max(edge, Math.min(max - edge, v));
    const cx = inPlace ? clamp(centreOf(rect).x, vw) : vw / 2;
    const cy = inPlace ? clamp(centreOf(rect).y, vh) : vh * 0.64;
    const el = document.createElement('div');
    el.className = 'swipe-spin';
    el.dataset.testid = 'swipe-spin';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="swipe-spin-dim"></div><div class="swipe-spin-ball"></div><p class="swipe-spin-text">Geef \'m een zwiep!</p>';
    const holder = el.querySelector('.swipe-spin-ball');
    const text = el.querySelector('.swipe-spin-text');
    Object.assign(holder.style, { width: `${size}px`, height: `${size}px`, left: `${cx - size / 2}px`, top: `${cy - size * BALL_Y}px` });
    Object.assign(text.style, { top: `${Math.min(vh - 44, cy + size * 0.4)}px`, left: `${Math.max(8, Math.min(vw - 308, cx - 150))}px` });
    document.body.appendChild(el);
    const ball = createDiscoBall(holder, { categories: categories(), size });
    ball.grab();
    const l = { el, holder, text, ball, size, cx, cy, radius: size * BALL_R, angle: 0, tick: 0, raf: 0, timers: [], state: 'held' };
    l.from = origin || (rect ? { ...centreOf(rect), size: rect.width } : { x: cx, y: cy, size: size / 4 });
    if (!reducedMotion()) {
      holder.style.transform = moveTo(l, l.from);
      void holder.offsetWidth;
      holder.style.transition = `transform ${GROW_MS}ms cubic-bezier(.2, .8, .3, 1.15)`;
      holder.style.transform = 'none';
    }
    void el.offsetWidth;
    el.classList.add('is-on');
    box?.classList.add('is-away');
    document.body.classList.add('tt-swiping');
    layer = l;
    l.raf = requestAnimationFrame(watch);
    return l;
  }

  function closeLayer() {
    const l = layer;
    if (!l) return;
    layer = null;
    cancelAnimationFrame(l.raf);
    for (const t of l.timers) clearTimeout(t);
    l.ball.destroy();
    l.el.remove();
    ballBox()?.classList.remove('is-away');
    document.body.classList.remove('tt-swiping');
  }

  const later = (l, ms, fn) => l.timers.push(setTimeout(fn, ms));

  /** Every frame while the layer is there: what happened to the screen underneath? */
  function watch(now) {
    const l = layer;
    if (!l) return;
    if (l.state === 'held' && g?.state === 'drag') {
      // Automodus started the round, a doubt came in, the lead went to somebody else ...
      if (!canStart() || round() !== g.round) { drop(); return; }
      const last = g.samples[g.samples.length - 1];
      const ready = flickDecision([...g.samples, { ...last, t: performance.now() }], g.limits).start;
      if (l.el.classList.contains('is-ready') !== ready) {
        l.el.classList.toggle('is-ready', ready);
        l.text.textContent = ready ? 'Laat los!' : "Geef 'm een zwiep!";
      }
    } else if (l.state === 'thrown') {
      if (round() > l.round && ballBox()) {
        ballBox().classList.add('is-away'); // one ball at a time
        if (now - l.thrownAt >= SEEN_MS) { fly(l); return; }
      }
      if (now - l.thrownAt > NO_ROUND_MS) { pending = null; fade(l); return; }
    }
    l.raf = requestAnimationFrame(watch);
  }

  /** From the middle of the screen to the ball of the new round. */
  function fly(l) {
    l.state = 'leaving';
    const box = ballBox();
    if (reducedMotion() || !box) { closeLayer(); return; }
    box.classList.add('is-away');
    const rect = box.getBoundingClientRect();
    l.el.classList.add('is-leaving');
    l.el.classList.remove('is-on');
    l.holder.style.transition = `transform ${FLY_MS}ms cubic-bezier(.45, 0, .2, 1)`;
    l.holder.style.transform = moveTo(l, { ...centreOf(rect), size: rect.width });
    later(l, FLY_MS, () => {
      box.classList.remove('is-away');
      l.holder.style.transition = 'opacity .16s linear';
      l.holder.style.opacity = '0';
      later(l, 180, closeLayer);
    });
  }

  function fade(l) {
    l.state = 'leaving';
    l.el.classList.add('is-leaving', 'is-gone');
    ballBox()?.classList.remove('is-away');
    later(l, BACK_MS, closeLayer);
  }

  /** Not thrown: the ball turns back, shrinks to where it came from and is gone. */
  function springBack(l) {
    l.state = 'leaving';
    cancelAnimationFrame(l.raf);
    l.el.classList.add('is-leaving');
    l.el.classList.remove('is-on', 'is-ready');
    if (reducedMotion()) { closeLayer(); return; }
    l.holder.style.transition = `transform ${BACK_MS}ms ease-in-out, opacity ${BACK_MS}ms ease-in`;
    l.holder.style.transform = moveTo(l, l.from);
    l.holder.style.opacity = '0.2';
    const angle = l.angle, t0 = performance.now();
    let done = 0;
    const back = (now) => {
      const p = Math.min(1, (now - t0) / BACK_MS);
      const want = angle * (1 - (1 - p) * (1 - p));
      l.ball.turn(done - want);
      done = want;
      if (p < 1) l.raf = requestAnimationFrame(back);
    };
    l.raf = requestAnimationFrame(back);
    later(l, BACK_MS + 20, closeLayer);
  }

  /* ----- the pointer ----- */

  const sample = (e) => ({ x: e.clientX, y: e.clientY, t: e.timeStamp });

  // the click that follows a drag on the button must not start a round
  let swallowing = 0;
  function stopClick(e) {
    if (!e.detail) return; // keyboard and screen reader "clicks" are real ones
    e.preventDefault();
    e.stopImmediatePropagation();
    unswallow();
  }
  function swallow() {
    unswallow();
    window.addEventListener('click', stopClick, true);
    swallowing = setTimeout(unswallow, 400);
  }
  function unswallow() {
    clearTimeout(swallowing);
    window.removeEventListener('click', stopClick, true);
  }

  const noSelect = (e) => e.preventDefault();
  const WHILE_DOWN = [
    ['pointermove', move], ['pointerup', up], ['pointercancel', cancel], ['blur', leave],
    ['keydown', key], ['contextmenu', contextMenu], ['selectstart', noSelect], ['dragstart', noSelect],
  ];
  const listen = (on) => { for (const [name, fn] of WHILE_DOWN) window[on ? 'addEventListener' : 'removeEventListener'](name, fn, true); };

  function down(e) {
    unswallow();
    if (g && g.state === 'drag') return; // a second finger
    release();
    if (e.button !== 0) return;
    const onBall = e.target.closest?.(BALL);
    const el = onBall || e.target.closest?.(BUTTON);
    if (!el || !root.contains(el) || !canStart()) return;
    endHover();
    g = { id: e.pointerId, type: e.pointerType, ball: !!onBall, el, round: round(), samples: [sample(e)], state: 'press', moved: false };
    if (onBall) { e.preventDefault(); el.classList.add('is-grabbing'); }
    listen(true);
  }

  function release() {
    if (!g) return;
    g.el.classList.remove('is-grabbing');
    g = null;
    listen(false);
  }

  function move(e) {
    if (!g || e.pointerId !== g.id) return;
    if (g.type === 'mouse' && e.buttons & ~1) { drop(); return; } // right or middle button joins in
    const last = g.samples[g.samples.length - 1];
    g.samples.push(sample(e));
    if (g.samples.length > 240) g.samples.splice(1, 120);
    const dx = e.clientX - g.samples[0].x, dy = e.clientY - g.samples[0].y;
    if (Math.hypot(dx, dy) > SLOP) g.moved = true;
    if (g.state === 'press') {
      if (Math.abs(dx) > SLOP && Math.abs(dx) > Math.abs(dy)) begin(e, dx);
      else if (g.type !== 'mouse' && Math.abs(dy) > SLOP) g.state = 'dead'; // scrolling
      return;
    }
    if (g.state !== 'drag' || !layer) return;
    turnBy(layer, e.clientX - last.x);
  }

  function turnBy(l, px) {
    const rad = px / l.radius; // the front of the ball stays under the finger
    l.ball.turn(rad);
    l.angle += rad;
    const tick = Math.round(l.angle / TICK_RAD);
    if (tick !== l.tick) { l.tick = tick; vibrate(4); }
  }

  function begin(e, dx) {
    if (!canStart() || round() !== g.round) { g.state = 'dead'; return; }
    g.state = 'drag';
    // grown from the small ball, or from under the thumb on the button
    const l = openLayer(g.ball ? null : { x: g.samples[0].x, y: g.samples[0].y, size: 70 });
    g.limits = flickLimits(g.type, { width: window.innerWidth, ball: l.size * BALL_R * 2 });
    // the layer stays put while the screen under it redraws
    try { l.el.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    l.el.addEventListener('lostpointercapture', () => { if (g?.state === 'drag' && layer === l) drop(); });
    turnBy(l, dx);
  }

  /** Stop the drag without starting; the pointer may still be down. */
  function drop() {
    if (!g) return;
    if (g.state === 'drag' && layer) springBack(layer);
    g.state = 'dead';
    g.moved = true;
  }

  // only the window itself: an element that loses the focus to the pressed button says 'blur' too
  function leave(e) { if (e.target === window) drop(); }

  function cancel(e) {
    if (!g || e.pointerId !== g.id) return;
    drop();
    swallow();
    release();
  }

  function key(e) {
    if (e.key !== 'Escape' || g?.state !== 'drag') return;
    e.preventDefault();
    e.stopPropagation();
    drop();
  }

  function contextMenu(e) {
    if (g?.state === 'drag') { e.preventDefault(); drop(); }
  }

  function up(e) {
    if (!g || e.pointerId !== g.id) return;
    const now = g;
    if (now.moved || now.state !== 'press') swallow();
    else if (now.ball) nudge(now.el, now.type);
    const l = layer;
    release();
    if (now.state !== 'drag' || !l) return;
    now.samples.push(sample(e));
    const d = flickDecision(now.samples, now.limits);
    const outside = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight;
    if (!d.start || outside || !canStart() || round() !== now.round) { springBack(l); return; }
    const speed = Math.max(MIN_SPIN, Math.min(MAX_SPIN, (d.speed * 1000) / l.radius));
    // set before onStart: a room on this device redraws (and asks takeSpin) inside that call
    pending = { round: now.round + 1, flick: { dir: d.dir, speed } };
    if (!onStart()) { pending = null; fade(l); return; }
    l.state = 'thrown';
    l.round = now.round;
    l.thrownAt = performance.now();
    l.ball.coast(d.dir * speed);
    l.el.classList.remove('is-ready');
    l.text.textContent = "Daar gaat 'ie!";
    vibrate(25);
  }

  /* ----- the mouse over the ball, and a click on it ----- */

  function showTip(box, text) {
    clearTimeout(tipTimer);
    if (!tip) {
      tip = document.createElement('span');
      tip.className = 'swipe-spin-tip';
      tip.dataset.testid = 'swipe-spin-tip';
      tip.setAttribute('aria-hidden', 'true');
      document.body.appendChild(tip);
    }
    tip.textContent = text;
    const r = box.getBoundingClientRect();
    tip.style.top = `${r.top + r.width * (BALL_Y + BALL_R) - 2}px`;
    tip.style.left = `${Math.max(70, r.left + r.width / 2)}px`;
  }
  function hideTip() { clearTimeout(tipTimer); tip?.remove(); tip = null; }

  /** A plain click or tap on the ball starts nothing; it shows how to. */
  function nudge(box, type) {
    box.classList.remove('is-bump');
    void box.offsetWidth;
    box.classList.add('is-bump');
    showTip(box, type === 'mouse' ? 'Sleep en gooi' : 'Veeg om te gooien');
    tipTimer = setTimeout(hideTip, 1400);
    vibrate(10);
  }

  function hoverMove(e) {
    if (e.pointerType !== 'mouse' || g || layer) return;
    const box = e.target.closest?.(BALL);
    if (!box || !canStart()) { endHover(); return; }
    if (hover?.box !== box) {
      endHover();
      hover = { box, ball: stage()?.ball, turned: 0 };
      box.classList.add('is-grabbable');
      showTip(box, 'Sleep en gooi');
      hover.raf = requestAnimationFrame(checkHover);
    }
    const r = box.getBoundingClientRect();
    const want = Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / (r.width / 3))) * HOVER_RAD;
    hover.ball?.turn(want - hover.turned);
    hover.turned = want;
  }
  function checkHover() {
    if (!hover) return;
    if (!hover.box.isConnected || !canStart()) { endHover(); return; }
    hover.raf = requestAnimationFrame(checkHover);
  }
  function endHover() {
    const h = hover;
    if (!h) return;
    hover = null;
    cancelAnimationFrame(h.raf);
    h.box.classList.remove('is-grabbable');
    hideTip();
    // the ball swings back to where it rested
    let left = h.turned;
    const back = () => {
      if (destroyed || !h.box.isConnected || hover?.box === h.box) return;
      const step = Math.abs(left) < 0.01 ? left : left * 0.25;
      h.ball?.turn(-step);
      left -= step;
      if (left) requestAnimationFrame(back);
    };
    requestAnimationFrame(back);
  }

  const onHidden = () => { if (document.visibilityState === 'hidden') drop(); };
  root.addEventListener('pointerdown', down);
  root.addEventListener('pointermove', hoverMove);
  root.addEventListener('pointerleave', endHover);
  document.addEventListener('visibilitychange', onHidden);

  return {
    /** How the ball of round `n` starts, when it was thrown from here (once). */
    takeSpin(n) {
      if (!pending || pending.round !== n) return null;
      const { flick } = pending;
      pending = null;
      return flick;
    },
    destroy() {
      destroyed = true;
      release();
      unswallow();
      closeLayer();
      endHover();
      hideTip();
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', hoverMove);
      root.removeEventListener('pointerleave', endHover);
      document.removeEventListener('visibilitychange', onHidden);
    },
  };
}
