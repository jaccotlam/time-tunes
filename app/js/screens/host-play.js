// The spelleider who plays along: a player's screen (disco-phone.js for Discobingo,
// host-phone.js for Quiz, Bingo and Tijdlijn) with one strip under it. This file says which
// step the round is in and builds the strip and its panels (players, regie, mix); room-host.js
// holds the state and does the actions.
import { withLate, chipSummary, chipWord, namesText, regieHtml, discoProgressHtml, stagesHtml, nextButtonHtml } from './room-disco.js';
import { avatarHtml } from './party-ui.js';
import { icons, esc } from '../ui.js';

/** More avatars than this in the strip become "+3". */
const MAX_FACES = 8;

/** Must the leader still lay (or keep) something on the own card after the reveal? */
function mustChoose(d) {
  return d.choice == null && !!(d.mustChoose || d.canKeep || d.choosable?.length);
}

/** Everybody who is here has answered. */
export function everyoneReady(sv) {
  const online = sv.players.filter((p) => p.playing && p.online);
  return online.length > 0 && online.every((p) => p.answered);
}

/**
 * The step of the round, from the leader's own view (`hv`) and the room as the leader sees it
 * (`sv`). `landed`: the ball has stopped; `editing`: "Wijzig" is open; `waiting`: "Door zodra
 * iedereen klaar is" runs.
 *
 *   answering: spin | answer (I still have to) | others | ready
 *   revealed:  doubt | choose (my chip first) | wait | bingo | waitChoose | next
 *
 * "choose" also comes during answering: a chip from an earlier round. Only `ready` and `others`
 * offer to reveal and only `waitChoose`, `next` and `bingo` to go on.
 *
 * Quiz, Bingo and Tijdlijn only know answer | others | ready and next. `editing`: another
 * square or place is picked than the one sent, so it has to be sent first.
 */
export function hostStep({ hv, sv, landed = true, editing = false, waiting = false }) {
  if (hv.game.kind !== 'disco') {
    if (hv.phase !== 'answering') return 'next';
    const sent = hv.game.kind === 'quiz' ? hv.game.quiz.choice != null : !!hv.game.answer;
    if (!sent || editing) return 'answer';
    return everyoneReady(sv) ? 'ready' : 'others';
  }
  const late = withLate(hv) !== hv;
  const d = hv.game.disco;
  if (hv.phase === 'answering') {
    if (late) return 'choose';
    if (!landed) return 'spin';
    if (!hv.game.answer || editing) return 'answer';
    return everyoneReady(sv) ? 'ready' : 'others';
  }
  if (sv.game.disco.doubts?.length) return 'doubt';
  if (late || mustChoose(d)) return 'choose';
  if (waiting) return 'wait';
  if (sv.game.disco.bingo) return 'bingo';
  return chipSummary(sv.game.disco).waiting.length ? 'waitChoose' : 'next';
}

/** The first open doubt, and where it stands in this round's doubts. */
export function openDoubt(sv) {
  const rs = sv.game.reveal?.results || [];
  const open = rs.filter((r) => r.verdict === 'doubt');
  if (!open.length) return null;
  const done = rs.filter((r) => r.decided && r.auto === 'doubt' && r.verdict !== 'doubt').length;
  return { r: open[0], at: done + 1, of: done + open.length };
}

/* ---------- the pieces of the strip ---------- */

const BADGE = { done: '✓', busy: '…', right: '✓', wrong: '✗', doubt: '?', none: '–', choosing: '…' };
const STATE_WORD = { done: 'klaar', busy: 'nog bezig', right: 'goed', wrong: 'fout', doubt: 'twijfel', none: 'geen antwoord', choosing: 'kiest nog', away: 'weg' };

/** One state per player: while answering, or after the reveal. */
function faces(sv) {
  if (sv.phase === 'answering') {
    return sv.players.filter((p) => p.playing).map((p) => ({ ...p, state: !p.online ? 'away' : p.answered ? 'done' : 'busy' }));
  }
  const chips = new Map((sv.game.disco?.chips || []).map((c) => [c.name, c]));
  return (sv.game.reveal?.results || []).map((r) => {
    const verdict = r.none || r.pass ? 'none' : r.verdict || (r.doubt && !r.overridden ? 'doubt' : r.correct ? 'right' : 'wrong');
    return { ...r, state: chips.get(r.name)?.state === 'choosing' ? 'choosing' : verdict };
  });
}

/** The row of avatars: a button that opens the panel `panel`. */
function facesHtml(sv, { panel, label = '', testid = 'host-avatars', data = '' }) {
  const list = faces(sv);
  const shown = list.length > MAX_FACES ? list.slice(0, MAX_FACES - 1) : list;
  const more = list.length - shown.length;
  const said = list.map((p) => `${p.name}: ${STATE_WORD[p.state] || ''}`).join(', ');
  return `<button type="button" class="hp-faces" data-action="hp-panel" data-panel="${panel}" data-testid="${testid}"${data} aria-haspopup="dialog" aria-label="${esc(`${label ? `${label}. ` : ''}${said}. ${panel === 'regie' ? 'Regie' : 'Spelers'} openen`)}">
    <span class="hp-face-row" aria-hidden="true">${shown.map((p) => `<span class="hp-face is-${p.state}">${avatarHtml(p, { cls: 'hp-av' })}${BADGE[p.state] ? `<i>${BADGE[p.state]}</i>` : ''}</span>`).join('')}${more > 0 ? `<span class="hp-more">+${more}</span>` : ''}</span>
    ${label ? `<span class="hp-faces-label">${esc(label)}</span>` : ''}
  </button>`;
}

const small = (action, testid, label, more = '') => `<button type="button" class="btn btn-small btn-ghost hp-small" data-action="${action}" data-testid="${testid}"${more}>${esc(label)}</button>`;

/** "Cas kiest nog een vakje" / "Cas: joker ja of nee?" for who still chooses. */
function choosingText(d) {
  const chips = (d.chips || []).filter((c) => c.state === 'choosing');
  if (!chips.length) return '';
  if (chips.length === 1 && chips[0].joker) return `${chips[0].name}: ${chipWord(chips[0])}`;
  const joker = chips.some((c) => c.joker) ? ' (ook een joker)' : '';
  return `${namesText(chips.map((c) => c.name))} ${chips.length === 1 ? 'kiest' : 'kiezen'} nog${joker}`;
}

function doubtHtml(sv) {
  const x = openDoubt(sv);
  if (!x) return '';
  const { r } = x;
  const d = sv.game.disco;
  const song = sv.game.reveal?.song;
  const truth = d.truth || (d.cat === 'artist' ? song?.artist : d.cat === 'title' ? song?.title : song?.year);
  const typed = r.text != null ? `“${r.text}”` : r.pickText || String(r.pick ?? r.guess ?? '');
  const me = sv.you && r.id === sv.you.id;
  return `<section class="hp-doubt" data-testid="host-doubt" data-id="${esc(r.id)}" data-name="${esc(r.name)}" data-at="${x.at}" data-of="${x.of}" aria-label="Twijfelgeval">
    <p class="hp-doubt-head"><b>Twijfel: goed of fout?</b>${x.of > 1 ? `<span data-testid="host-doubt-count">${x.at} van ${x.of}</span>` : ''}</p>
    <p class="hp-doubt-typed">${avatarHtml(r, { cls: 'hp-av' })}<span><b>${esc(r.name)}${me ? ' (jij)' : ''}:</b> <q data-testid="host-doubt-typed">${esc(typed.replace(/^[“"]|[”"]$/g, ''))}</q></span></p>
    <p class="hp-doubt-truth">Moest zijn: <b data-testid="host-doubt-truth">${esc(truth ?? '')}</b></p>
    <div class="hp-judge">
      <button type="button" class="btn btn-good" data-action="disco-judge" data-id="${esc(r.id)}" data-ok="1" data-testid="host-doubt-good" aria-label="Goed voor ${esc(r.name)}">${icons.check}<span>Goed</span></button>
      <button type="button" class="btn btn-bad" data-action="disco-judge" data-id="${esc(r.id)}" data-ok="0" data-testid="host-doubt-bad" aria-label="Fout voor ${esc(r.name)}">${icons.cross}<span>Fout</span></button>
    </div>
  </section>`;
}

const line = (left, right = '') => `<div class="hp-line">${left}${right}</div>`;

/** Bingo / Tijdlijn: typed answers the machine was not sure of (and the leader did not turn). */
function doubtNoteHtml(sv) {
  const open = (sv.game.reveal?.results || []).filter((r) => r.doubt && !r.overridden);
  if (!open.length) return '';
  const [r] = open;
  const more = open.length > 1 ? ` (en nog ${open.length - 1})` : '';
  return `<button type="button" class="hp-doubtline" data-action="hp-panel" data-panel="regie" data-testid="host-doubt-note" aria-haspopup="dialog">
    <span><b>Twijfel:</b> ${esc(r.name)}, ${esc(r.label)}${more}. Telt nu als ${r.correct ? 'goed' : 'fout'}.</span><b class="hp-doubtline-go">Regie</b></button>`;
}

/**
 * The strip of a step. ctx: { hv, sv, armed (the label of the second tap, or ''), drain (its
 * bar), waiting (the line "Nog bezig: …", for the step others), waitHtml (step wait), left
 * (songs left), settings, now, autoPlay, canHold, nextHtml (Quiz, Bingo, Tijdlijn: the button
 * to the next song) }. The main button is always the last thing, so it never moves.
 */
export function stripHtml(step, ctx) {
  const { hv, sv } = ctx;
  const d = sv.game.disco || {};
  if (step === 'spin') return '';
  if (step === 'answer') {
    const here = sv.players.filter((p) => p.playing && p.online);
    const done = here.filter((p) => p.answered).length;
    return line(facesHtml(sv, { panel: 'players', label: `${done} van ${here.length} klaar`, testid: 'room-answered', data: ` data-done="${done}" data-total="${here.length}"` }));
  }
  if (step === 'others') {
    return line(`<button type="button" class="hp-busy" data-action="hp-panel" data-panel="players" data-testid="host-avatars" aria-haspopup="dialog">${ctx.armed ? `<p class="host-waiting is-armed" data-testid="host-armed">${esc(ctx.armed)}</p>` : ctx.waiting}</button>`,
      `<button type="button" class="btn btn-small btn-ghost hp-small room-reveal${ctx.armed ? ' is-armed' : ''}" data-action="reveal" data-testid="room-reveal" data-ready="false"${ctx.armed ? ' data-armed="true"' : ''}><span aria-live="polite">${ctx.armed ? 'Ja, onthul' : 'Onthul toch'}</span>${ctx.armed ? ctx.drain : ''}</button>`);
  }
  if (step === 'ready') {
    const counting = Number.isFinite(d.autoAt);
    const note = d.autoHeld ? '<p class="hp-note" data-testid="disco-auto-held">Deze ronde onthul je zelf.</p>' : '';
    return `<div class="hp-line"${counting ? ' data-testid="disco-auto-row"' : ''}>${facesHtml(sv, { panel: 'players', label: note ? '' : 'Iedereen klaar' })}${note}${counting ? small('disco-hold', 'disco-hold', 'Wacht nog') : ''}</div>
      <button class="btn btn-primary btn-xl hp-main room-reveal is-ready" type="button" data-action="reveal" data-testid="room-reveal" data-ready="true">${icons.eye}<span>Onthul</span></button>`;
  }
  if (step === 'doubt') return doubtHtml(sv);
  if (step === 'choose') {
    // a chip from an earlier round: the screen above says it already, so nothing twice
    if (hv.phase === 'answering') return '';
    const keep = withLate(hv).game.disco.canKeep;
    return line(facesHtml(sv, { panel: 'regie' }),
      `<p class="hp-must" data-testid="host-must-choose">${keep ? 'Joker inzetten of bewaren' : 'Kies eerst je vakje'}</p>`);
  }
  if (step === 'wait') return `${line(facesHtml(sv, { panel: 'regie', label: 'Regie' }))}${ctx.waitHtml}`;
  if (step === 'waitChoose') {
    const last = !ctx.left;
    return `${line(facesHtml(sv, { panel: 'regie', label: 'Regie' }), small('hp-go-now', 'room-go-now', 'Nu door'))}
      <p class="hp-note" data-testid="host-choosing">${esc(choosingText(d))}${last ? '. Nu door: hun fiches worden automatisch gelegd.' : ''}</p>
      <button class="btn btn-primary btn-xl hp-main hp-wait" type="button" data-action="hp-wait" data-testid="room-wait-all"><span>Door zodra iedereen klaar is</span></button>`;
  }
  if (sv.game.kind !== 'disco') {
    return `${doubtNoteHtml(sv)}${line(facesHtml(sv, { panel: 'regie', label: sv.game.kind === 'quiz' ? 'Stand' : 'Regie' }))}${ctx.nextHtml}`;
  }
  // next and bingo: the buttons of the ordinary spelleider screen
  const view = { ...sv, settings: ctx.settings };
  // (who has bingo is on the screen above)
  const head = line(facesHtml(sv, { panel: 'regie', label: 'Regie' }));
  const busy = d.bingo && choosingText(d) ? `<p class="hp-note" data-testid="host-choosing">${esc(choosingText(d))}</p>` : '';
  return `${head}${busy}${nextButtonHtml(view, { left: ctx.left, now: ctx.now, autoPlay: ctx.autoPlay, canHold: ctx.canHold })}`;
}

/* ---------- the panels ---------- */

const panelShell = (name, title, body, foot = '') => `<div class="hp-panel-wrap" data-action="hp-panel-close" data-testid="host-panel-wrap">
  <section class="hp-panel" role="dialog" aria-modal="true" aria-label="${esc(title)}" data-testid="host-panel" data-panel="${name}">
    <header class="hp-panel-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-action="hp-panel-close" data-testid="host-panel-close" aria-label="Sluiten">${icons.close}</button></header>
    <div class="hp-panel-body">${body}</div>
    ${foot}
  </section>
</div>`;

/** "players": who is busy, and "Nu onthullen". "regie": verdicts, stand, progress. "mix". */
export function panelHtml(name, { sv, armed = '', drain = '', mix = null, regie = '' }) {
  if (name === 'mix') return mix == null ? '' : panelShell(name, 'Mix van de groep', mix);
  if (name === 'regie') {
    if (sv.phase !== 'revealed') return '';
    // Quiz, Bingo, Tijdlijn: built from room-ui.js by host-play-screen.js
    if (sv.game.kind !== 'disco') return panelShell(name, sv.game.kind === 'quiz' ? 'Stand' : 'Regie en stand', regie);
    return panelShell(name, 'Regie en stand', `${stagesHtml(sv.game.disco)}${regieHtml(sv)}<h3 class="room-h">Voortgang</h3>${discoProgressHtml(sv)}`);
  }
  const late = new Set(sv.game.disco?.lateIds || []);
  const rows = faces(sv).map((p) => {
    const word = p.state === 'busy' && late.has(p.id) ? 'kiest nog een vakje' : STATE_WORD[p.state] || '';
    return `<li class="is-${p.state}" data-testid="host-panel-player" data-name="${esc(p.name)}">${avatarHtml(p, { cls: 'hp-av' })}<span class="hp-name">${esc(p.name)}${sv.you && p.id === sv.you.id ? ' <small>(jij)</small>' : ''}</span><span class="hp-state">${esc(word)}</span></li>`;
  }).join('');
  if (sv.phase !== 'answering') return '';
  const ready = everyoneReady(sv);
  const foot = `<div class="hp-panel-foot">${armed ? `<p class="hp-note is-armed">${esc(armed)}</p>` : ''}
    <button type="button" class="btn btn-ghost room-reveal${armed ? ' is-armed' : ''}" data-action="reveal" data-testid="hp-reveal-now"${armed ? ' data-armed="true"' : ''}>${icons.eye}<span aria-live="polite">${armed ? 'Ja, onthul nu' : ready ? 'Onthul' : 'Nu onthullen'}</span>${armed ? drain : ''}</button></div>`;
  return panelShell(name, 'Spelers', `<ul class="hp-players">${rows}</ul>`, foot);
}

/* ---------- the bar ---------- */

const playPause = `<span class="when-paused">${icons.play}</span><span class="when-playing">${icons.pause}</span><span class="when-trouble" aria-hidden="true">!</span>`;

/** Play/pause and the spelleider's menu, where a player has the own menu. */
export function toolsHtml(menuIcon) {
  return `<button class="hp-tool hp-play" type="button" data-action="hp-play" data-testid="host-play-toggle" data-status="idle" aria-label="Afspelen">${playPause}</button>
    <button class="hp-tool" type="button" data-action="menu" data-testid="host-menu-btn" aria-label="Menu" aria-haspopup="dialog">${menuIcon}</button>`;
}

/** The music does not play while it should: said plainly, with the way to repair it. */
export function musicWarningHtml(text) {
  return `<div class="hp-music-warn" data-testid="host-music-warn" role="alert">
    <p>${esc(text || 'De muziek speelt nog niet.')}</p>
    <button type="button" class="btn btn-small btn-primary" data-action="hp-music-retry" data-testid="host-music-retry">${icons.play}<span>Speel af</span></button>
  </div>`;
}
