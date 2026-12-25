// "Anoniem gebruik meetellen": tells the server that the app was opened, at most once per 30
// minutes per device. Sends only a random device number, the kind of device, installed or
// browser, the app version and which of the two addresses; never a name, room or song.
// Nothing is awaited by the app, every failure is silent. See server/usage.mjs.
import { serverBase, SERVER_OVERRIDE_KEY } from './multi/server-session.js';

export const USAGE_KEY = 'timetunesr.usage.v1'; // { off } or { id, sentAt }
/** Tests only: 'github' or 'workers' lets localhost report too (only with an own server address set). */
export const USAGE_TEST_KEY = 'timetunesr.usageTest.v1';
export const EVERY_MS = 30 * 60 * 1000;

const read = () => { try { return JSON.parse(localStorage.getItem(USAGE_KEY)) || {}; } catch { return {}; } };
const write = (v) => { try { localStorage.setItem(USAGE_KEY, JSON.stringify(v)); return true; } catch { return false; } };

/** The browser asks not to be tracked (Global Privacy Control / Do Not Track). */
export const doNotTrack = () => navigator.globalPrivacyControl === true || navigator.doNotTrack === '1' || window.doNotTrack === '1';

export const usageEnabled = () => !read().off && !doNotTrack();

/** The switch in Instellingen. Off: the device number is thrown away. */
export function setUsageEnabled(on) {
  write(on ? {} : { off: true });
}

function deviceKind() {
  const ua = navigator.userAgent || '';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ipad';
  if (/iPhone|iPod/.test(ua)) return 'iphone';
  if (/Android/.test(ua)) return 'android';
  if (/Windows|Macintosh|Linux|CrOS/.test(ua)) return 'computer';
  return 'anders';
}

const installed = () => window.matchMedia?.('(display-mode: standalone)').matches === true || navigator.standalone === true;

/** 'github' | 'workers', or null: a local or private copy does not report. */
function site() {
  const h = location.hostname;
  if (h.endsWith('.github.io')) return 'github';
  if (h.endsWith('.workers.dev')) return 'workers';
  try {
    const test = localStorage.getItem(USAGE_TEST_KEY);
    return (h === 'localhost' || h === '127.0.0.1') && localStorage.getItem(SERVER_OVERRIDE_KEY) ? test : null;
  } catch { return null; }
}

function newId() {
  return [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The version of the app shell: the one in sw.js, so there is only one place to change. */
async function appVersion() {
  try {
    const text = await (await fetch(new URL('../sw.js', import.meta.url))).text();
    return /VERSION = '(v[\d-]+)'/.exec(text)?.[1] || 'v3';
  } catch { return 'v3'; }
}

let busy = false;

export async function reportOpen() {
  if (busy) return;
  busy = true;
  try {
    if (doNotTrack()) { if (read().id) write({}); return; }
    const host = site();
    const base = serverBase();
    const state = read();
    if (state.off || !host || !base || navigator.onLine === false) return;
    if (Date.now() - (state.sentAt || 0) < EVERY_MS) return;
    const device = state.id || newId();
    // noted before sending: other tabs wait too. No storage: nothing is sent at all
    if (!write({ id: device, sentAt: Date.now() })) return;
    const version = await appVersion();
    if (read().off) return; // switched off meanwhile
    // text/plain: no extra preflight request from the other address
    await fetch(`${base.http}/usage`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ type: 'open', device, kind: deviceKind(), installed: installed(), version, host }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    });
  } catch { /* never in the way of the app */ } finally { busy = false; }
}

/** After the first screen, and again when the app comes back to the front later. */
export function startUsage() {
  const soon = () => {
    if (document.visibilityState === 'visible' && !location.hash.startsWith('#/beheer')) reportOpen();
  };
  setTimeout(soon, 1500);
  document.addEventListener('visibilitychange', soon);
}
