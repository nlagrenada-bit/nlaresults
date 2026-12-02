// js/core.js - shared clients, helpers and small UI pieces.
import { GAMES, PERIODS } from './engine.mjs';

export const C = window.SIL_CONFIG;
const sb = window.supabase;

/** Read-only client for draw results (the existing Results Desk project). */
export const resultsDb = sb.createClient(C.results.url, C.results.key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** Player app client (separate project). Null until configured in config.js. */
export const appDb = C.app && C.app.url && C.app.key
  ? sb.createClient(C.app.url, C.app.key, { auth: { persistSession: true, storageKey: 'sil-auth' } })
  : null;

/** Running inside the Android app? (the app adds "SILApp" to its user agent) */
export const IN_APP = /SILApp\//.test(navigator.userAgent);
export const NATIVE = IN_APP && window.SILNative ? window.SILNative : null;
export const IS_ANDROID = /Android/i.test(navigator.userAgent);
export const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Android app download. Older config files still name lottery-insights.apk, which no
// longer exists, so any missing or old value falls back to the current file.
export const APK_URL = (!C.androidApk || /lottery-insights/i.test(C.androidApk)) ? '/app/spicy-numbers.apk' : C.androidApk;
export const PLATFORM = IN_APP ? 'android' : 'web';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export { MONTHS, DAYS };

export function longDate(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function shortDay(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  return { day: DAYS[d.getUTCDay()], date: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}` };
}
export function time12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
export const money = (v) => v == null ? null :
  '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
export const periodLabel = (game, period) =>
  GAMES[game].kind === 'set' ? 'Evening draw' : (PERIODS[period]?.label || 'Draw');
export const periodTime = (period) => time12((PERIODS[period] || PERIODS['']).time);

/** Ball markup. Digits show as-is; other games show the plain number. */
export function balls(game, nums, size = '', extraClass = () => '') {
  return nums.map((n, i) =>
    `<span class="ball ${size} g-${game} ${extraClass(n, i)}">${esc(n)}</span>`).join('');
}

const SYMBOLS = ['SUN','FISH','HOUSE','CROSSROAD','DOG','DEATH','MONEY','SPIDER','CAT','POLICE','SNAKE','CAR',
'BLACK BIRD','OLD WOMAN','LIZARD','BUS DRIVER','MONGOOSE','LOVE-MAKING','BLOOD','BELLY','WEDDING','GARBAGE',
'RAT','STRONG MAN','FIRE','YARD FOWL','SPIRIT','BOAT','SICKNESS','BEAUTIFUL WOMAN','COCKROACH','DIRTY WATER',
'CENTIPEDE','MACKO','CRAPAUD','VAGRANT'];
export const symbolFor = (n) => {
  const s = SYMBOLS[Number(n) - 1] || '';
  return s.charAt(0) + s.slice(1).toLowerCase();
};

let toastTimer;
export function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------------------------------------------------------- analytics */
function sessionId() {
  try {
    let s = localStorage.getItem('sil-sid');
    if (!s) { s = crypto.randomUUID?.() || String(Math.random()).slice(2); localStorage.setItem('sil-sid', s); }
    return s;
  } catch { return null; }
}
const SID = sessionId();
const seen = new Set();
/** Anonymous usage event for the private reports. Never blocks the page. */
export function track(event, { view = null, game = null, sponsor = null, meta = null, once = false } = {}) {
  if (!appDb) return;
  if (once) { const k = `${event}|${view}|${sponsor}`; if (seen.has(k)) return; seen.add(k); }
  appDb.rpc('log_event', {
    p_event: event, p_view: view, p_game: game, p_sponsor: sponsor,
    p_session: SID, p_platform: PLATFORM, p_meta: meta,
  }).then(() => {}, () => {});
}

/* ---------------------------------------------------- site settings */
const DEFAULT_SETTINGS = {
  sponsors_enabled: false, sponsor_seconds: 6, predictions_enabled: true,
  alerts_enabled: true, announcement: { enabled: false, text: '', link: '' },
  // Multi-X 10X promotion per game: 'auto' (detect from 10X results), 'on' or 'off'
  multix_promo: { play_way: 'auto', pick3: 'auto', cash4: 'auto' },
};
let settingsPromise;
export function getSettings() {
  if (!settingsPromise) settingsPromise = (async () => {
    if (!appDb) return { ...DEFAULT_SETTINGS };
    try {
      const { data, error } = await appDb.from('site_settings').select('key,value');
      if (error) throw error;
      return { ...DEFAULT_SETTINGS, ...Object.fromEntries(data.map(r => [r.key, r.value])) };
    } catch { return { ...DEFAULT_SETTINGS }; }
  })();
  return settingsPromise;
}
