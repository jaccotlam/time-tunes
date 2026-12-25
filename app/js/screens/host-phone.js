// Quiz, Bingo and Tijdlijn for the spelleider who plays along: what the own phone of a player
// shows (the same pieces from room-ui.js), in the shell of the Discobingo screen. Only the
// middle may scroll. The same face as createDiscoPhone, so host-play-screen.js takes either.
import {
  patch, answerPanelHtml, choiceToAnswer, sameAnswer, quizQuestionHtml, quizRevealHtml, quizLeft,
  myResultHtml, songHtml, viewBingoCard, viewTimeline, newCardIndex, gameName,
} from './room-ui.js';
import { CONN_TEXT } from './disco-phone.js';
import { esc } from '../ui.js';

/**
 * getView(): the spelleider's own view; ctl: answerController (the form of Bingo and Tijdlijn);
 * sending(): a quiz answer is on its way; serverNow().
 */
export function createTablePhone({ getView, ctl, sending, serverNow }) {
  let el = null;
  let host = null;
  let shown = null;
  let at = ''; // "phase:round" of what is on screen

  /** The answer on this screen differs from the sent one: it still has to be sent. */
  function editing() {
    const v = getView();
    const g = v?.game;
    if (!g?.mine || v.phase !== 'answering' || g.kind === 'quiz' || !g.answer) return false;
    const c = ctl.choice;
    if (g.kind === 'timeline') return c.slot != null && c.slot !== g.answer.slot;
    if (c.index == null) return false;
    const next = choiceToAnswer(v, c);
    return !next || !sameAnswer(next, g.answer);
  }

  function html(code, slots) {
    return `<section class="screen ph screen-room-host is-host-play is-table" data-testid="screen-room-host" data-view="answering" data-code="${esc(code)}">
      <header class="ph-bar">
        <span class="ph-code" data-testid="room-code" aria-label="Kamercode">${esc(code)}</span>
        <span class="conn ph-conn" data-testid="conn-status" data-state="connecting" role="status"><i aria-hidden="true"></i><span class="sr-only">Verbinden…</span></span>
        <span class="ph-round" data-testid="room-round"></span>
        ${slots.tools}
      </header>
      <div class="ph-banner" data-region="status"></div>
      <div class="ph-stage" data-testid="host-own"></div>${slots.after}
    </section>`;
  }

  function moment(v) {
    const g = v.game;
    const open = v.phase === 'answering';
    if (g.kind === 'quiz') {
      if (!open) return quizRevealHtml(v, { host: true });
      return quizQuestionHtml(v, { selectable: true, serverNow: serverNow(), sending: sending(), testid: 'quiz-own-question' });
    }
    if (open) return answerPanelHtml(v, ctl.choice);
    const r = g.reveal?.mine;
    const rw = g.reveal?.roundWinners || [];
    const own = g.kind === 'bingo'
      ? viewBingoCard(v, { highlight: r && !r.none && !r.pass ? r.index : null })
      : viewTimeline(g.mine.timeline, { highlight: newCardIndex(v), name: v.you?.name });
    return `${myResultHtml(v)}
      ${songHtml(v)}
      ${rw.length ? `<p class="room-bingo-call" data-testid="room-round-winners">${g.kind === 'bingo' ? 'Bingo' : 'Doel gehaald'}: ${rw.map(esc).join(' &amp; ')}!</p>` : ''}
      ${own}`;
  }

  /** What the moment depends on: not what is being typed, nor the running clock. */
  function key(v) {
    const g = v.game;
    if (v.phase !== 'answering') return JSON.stringify([v.phase, g.round, g.reveal, g.mine, g.quiz]);
    if (g.kind !== 'quiz') return `a|${ctl.key()}`;
    const q = g.quiz;
    return JSON.stringify(['q', g.round, q.options, q.choice, !!q.deadline, quizLeft(q, serverNow()) > 0, sending()]);
  }

  return {
    html,
    mount(section) {
      el = section;
      host = el.querySelector('.ph-stage');
      shown = null;
      at = '';
    },
    draw() {
      const v = getView();
      const g = v?.game;
      if (!el || !g?.mine) return;
      el.dataset.view = v.phase;
      el.dataset.kind = g.kind;
      const round = g.kind === 'quiz' ? `vraag ${g.round}/${g.quiz.total}` : `ronde ${g.round}`;
      const label = el.querySelector('.ph-round');
      if (label.textContent !== round) label.textContent = round;
      label.title = gameName(g.kind);
      const k = key(v);
      if (k === shown) return;
      shown = k;
      const now = `${v.phase}:${g.round}`;
      // the lists keep their place while the same moment is drawn again
      const scrolled = now === at ? ['.tp', '.ra > .timeline'].map((s) => [s, host.querySelector(s)?.scrollTop || 0]) : [];
      if (now !== at) host.replaceChildren();
      at = now;
      if (!host.firstElementChild) {
        host.innerHTML = `<div class="ph-moment tp tp-${g.kind} is-${v.phase}" data-testid="host-moment"></div>`;
      }
      patch(host.firstElementChild, moment(v));
      for (const [s, top] of scrolled) { const box = host.querySelector(s); if (box) box.scrollTop = top; }
    },
    statusHtml(st) {
      const conn = el?.querySelector('.ph-conn');
      const state = st || 'connecting';
      if (conn && conn.dataset.state !== state) {
        conn.dataset.state = state;
        conn.lastElementChild.textContent = state === 'online' ? 'Verbonden' : CONN_TEXT[state] || state;
      }
      return st && st !== 'online' ? `<p class="ph-banner-conn" data-state="${esc(st)}"><i aria-hidden="true"></i><span>${esc(CONN_TEXT[st] || st)}</span></p>` : '';
    },
    get editing() { return editing(); },
    get stage() { return null; },
    get sheet() { return null; },
    onClick(e) { return el?.contains(e.target) ? ctl.onClick(e) : false; },
    onInput(e) { ctl.onInput(e); },
    onKeyDown(e) { ctl.onKeyDown(e); },
    destroy() { el = host = null; },
  };
}
