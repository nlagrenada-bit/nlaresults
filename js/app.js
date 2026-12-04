// js/app.js - routing and every public view.
import * as E from './engine.mjs';
import { C, appDb, IN_APP, IS_ANDROID, APK_URL, $, $$, esc, longDate, shortDay, time12, money, periodLabel,
         periodTime, balls, symbolFor, toast, track, getSettings, MONTHS } from './core.js';
import { loadHistory, onHistory, addLiveRows, loadDay, loadRecent, monthDays } from './data.js';
import { initAuth, onAuth, renderAccount, saveNumbers } from './account.js';
import { mountSponsors, mountAnnouncement } from './sponsors.js';

const { GAMES, GAME_ORDER, PERIODS } = E;
if (IN_APP) document.documentElement.classList.add('in-app');
window.__silTrack = (e) => track(e);
const today = () => E.gdToday();

/* ================================================================ router */
const VIEWS = ['home', 'results', 'predict', 'ticket', 'stats', 'account', 'about'];
let currentView = null;
function route() {
  const [name, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const view = VIEWS.includes(name) ? name : 'home';
  const params = new URLSearchParams(qs || '');
  $$('[data-view]').forEach(s => s.hidden = s.dataset.view !== view);
  $$('.topnav a, .tabbar a').forEach(a => {
    const target = a.getAttribute('href').replace('#/', '') || 'home';
    if (target === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (view !== currentView) { window.scrollTo(0, 0); track('page_view', { view }); }
  currentView = view;
  ENTER[view]?.(params);
}
const ENTER = {
  home: (p) => { mountSponsors('home'); if (p.get('check')) prefillCheck(p.get('check')); },
  results: () => { if (!resultsDate) setResultsDate(today()); mountSponsors('results'); },
  predict: () => { renderPredict(); mountSponsors('predictions'); track('prediction_view', { view: 'predict', once: true }); },
  ticket: () => renderTicket(),
  stats: () => renderStats(),
  account: () => renderAccount(),
};
addEventListener('hashchange', route);

/* ============================================================ shared state */
let ROWS = null;            // full history, engine format
let RECENT = [];            // recent public_results rows (with payouts/jackpots)
let WEEK = null;            // predictions for the next six draw days
let STORED = new Map();     // stored (frozen) predictions from the app database
let SETTINGS = null;

const slotKey = (s) => `${s.date}|${s.game}|${s.period}`;
function resultFor(slot) {
  if (!ROWS) return null;
  for (let i = ROWS.length - 1; i >= 0 && ROWS[i].date >= slot.date; i--) {
    const d = ROWS[i];
    if (d.date === slot.date && d.game === slot.game && d.period === slot.period) return d;
  }
  return null;
}
function predictionFor(slot) {
  const st = STORED.get(slotKey(slot));
  if (st && (slot.at <= Date.now() + 10 * 60e3 || !slot.prediction)) {
    return { numbers: st.numbers.split(',').map(Number), alternates: (st.alternates || '').split(',').filter(Boolean).map(Number),
             score: st.score, stored: true };
  }
  return slot.prediction;
}

/* ====================================================== prediction worker */
let worker = null, workerBusy = null;
function runWorker(msg) {
  return new Promise((resolve, reject) => {
    try {
      worker ||= new Worker(new URL('./predict-worker.mjs', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => e.data.error ? reject(new Error(e.data.error)) : resolve(e.data);
      worker.onerror = (e) => reject(e);
      worker.postMessage(msg);
    } catch (err) { reject(err); }
  });
}
async function computeWeek() {
  if (!ROWS) return;
  const from = today();
  // Stored predictions first: frozen ones are fixed, and later draws of the same day
  // must not repeat them, exactly as the trainer does.
  await loadStored(from);
  const soon = Date.now() + 10 * 60e3, fixed = {};
  for (const day of E.upcomingDays(from, 6)) for (const s of day.slots) {
    const st = STORED.get(slotKey(s));
    if (st && s.at <= soon) fixed[slotKey(s)] = st.numbers.split(',').map(Number);
  }
  let week;
  try { week = (await runWorker({ type: 'week', rows: ROWS, from, days: 6, fixed })).week; }
  catch { week = E.predictWeek(ROWS, from, 6, fixed); }   // fallback: main thread
  WEEK = week;
  renderHomeBoard();
  if (currentView === 'predict') renderPredict();
}
async function loadStored(from = today()) {
  if (!appDb) return;
  const days = E.upcomingDays(from, 6);
  try {
    const { data } = await appDb.from('nla_predictions').select('*')
      .gte('draw_date', days[0].date).lte('draw_date', days[days.length - 1].date);
    STORED = new Map((data || []).map(r => [`${r.draw_date}|${r.game}|${r.period}`, r]));
  } catch {}
}

/* =================================================================== home */
function nextSlots() {
  const now = Date.now();
  const all = E.upcomingDays(today(), 3).flatMap(d => d.slots).filter(s => s.at > now);
  if (!all.length) return [];
  return all.filter(s => s.at === all[0].at);
}
function renderNext() {
  const group = nextSlots();
  if (!group.length) return;
  const s = group[0];
  const names = group.map(g => GAMES[g.game].name);
  const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0];
  $('#nextGame').textContent = list;
  const dayTxt = s.date === today() ? 'Today' : shortDay(s.date).day;
  $('#nextWhen').textContent = `${periodLabel(s.game, s.period)}, ${dayTxt} at ${periodTime(s.period)}`;
  nextAt = s.at;
}
let nextAt = 0;
function tick() {
  const el = $('#countdown');
  let ms = nextAt - Date.now();
  if (ms <= 0) { renderNext(); ms = nextAt - Date.now(); }
  const t = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  const seg = (n, u) => `<span class="seg"><span class="num">${String(n).padStart(2, '0')}</span><span class="unit">${u}</span></span>`;
  const colon = '<span class="colon" aria-hidden="true">:</span>';
  el.innerHTML = (d ? seg(d, d === 1 ? 'day' : 'days') + colon : '') + seg(h, 'hours') + colon + seg(m, 'minutes') + colon + seg(s, 'seconds');
  el.setAttribute('aria-label', `Next draw in ${d ? d + ' days ' : ''}${h} hours ${m} minutes`);
}

let latestGame = null;
function latestByGame() {
  const by = {};
  for (const r of RECENT) {
    const t = E.slotTime(r.draw_date, r.period || '');
    if (!by[r.game] || t > by[r.game]._t) by[r.game] = { ...r, _t: t };
  }
  return by;
}
/** Multi-X and Free Ticket as small balls that sit right after the winning numbers. */
function extraBalls(r) {
  const out = [];
  const xb = (file, text, label, cls) =>
    `<span class="xb" title="${label} ${text}"><img class="ball xball ${cls}" src="/assets/balls/${file}" alt="${label} ${text}" `
    + `onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ball xball fallback ${cls}',textContent:'${text}'}))">`
    + `<small>${label}</small></span>`;
  if (!r) return '';
  const f = String(r.multiplier || r.mx || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (f) out.push(xb(`multix-${f}.png`, f, 'Multi-X', 'mx-ball'));
  const l = String(r.free_ticket_letter || r.ft || '').toUpperCase().replace(/[^A-Z]/g, '').charAt(0);
  if (l) out.push(xb(`letter-${l}.png`, l, 'Free Ticket', 'ft-ball'));
  return out.length ? `<span class="xgroup"><span class="xsep" aria-hidden="true"></span>${out.join('')}</span>` : '';
}
function renderLatest(animate = true) {
  const by = latestByGame();
  const games = GAME_ORDER.filter(g => by[g]);
  if (!games.length) { $('#latestBody').innerHTML = '<p class="which">Results load here after each draw</p>'; return; }
  if (!latestGame || !by[latestGame]) latestGame = games.reduce((a, b) => by[a]._t >= by[b]._t ? a : b);
  const r = by[latestGame];
  const nums = String(r.numbers).split(',');
  const extras = [];
  if (r.game === 'play_way') extras.push(`<span class="chip">${esc(symbolFor(nums[0]))}</span>`);
  if (r.payout != null) extras.push(`<span class="chip">Paid out ${esc(money(r.payout))}</span>`);
  const when = r.draw_date === today() ? 'Today' : shortDay(r.draw_date).day + ' ' + shortDay(r.draw_date).date;
  $('#latestBody').innerHTML = `
    <p class="which">${esc(GAMES[r.game].name)}</p>
    <div class="balls ${animate ? 'drop' : ''}">${balls(r.game, nums.map(n => r.game === 'pick3' || r.game === 'cash4' ? n : Number(n)), nums.length > 4 ? 'lg' : 'xl')}${extraBalls(r)}</div>
    ${extras.length ? `<div class="extras">${extras.join('')}</div>` : ''}
    <p class="meta">${esc(periodLabel(r.game, r.period || ''))}, ${esc(when)} at ${esc(periodTime(r.period || ''))}</p>`;
  $('#latestStrip').innerHTML = games.map(g =>
    `<button aria-pressed="${g === latestGame}" data-g="${g}">${esc(GAMES[g].short)}</button>`).join('');
  $$('#latestStrip button').forEach(b => b.onclick = () => { latestGame = b.dataset.g; renderLatest(true); });
}

function nextDrawDate(game) {
  const s = E.upcomingDays(today(), 7).flatMap(d => d.slots).find(x => x.game === game && x.at > Date.now());
  return s ? (s.date === today() ? 'tonight' : shortDay(s.date).day) : '';
}
function renderJackpots() {
  const by = latestByGame();
  const jp = (g) => {
    const r = RECENT.filter(x => x.game === g && x.jackpot != null).sort((a, b) => b.draw_date.localeCompare(a.draw_date))[0];
    const next = nextDrawDate(g);
    const G = GAMES[g];
    const last = by[g] ? by[g].numbers.split(',').map(Number) : null;
    return `<div class="jp">
      <h3>${G.name} jackpot <span>${G.pick} numbers from 1 to ${G.hi}</span></h3>
      ${r ? `<div class="amount">${esc(money(r.jackpot))}</div>` : '<div class="amount muted">Posted after the draw</div>'}
      <p>Next draw ${esc(next)} at 7:45 pm</p>
      ${last ? `<div class="jp-last"><span>Last draw</span><span class="balls">${balls(g, last, 'xs')}${extraBalls(by[g])}</span></div>` : ''}</div>`;
  };
  $('#jackpots').innerHTML = jp('lotto') + jp('super6');
}

function renderHomeBoard() {
  const host = $('#todayBoard');
  if (!WEEK) return;
  let day = WEEK[0];
  const isToday = day.date === today();
  const now = Date.now();
  const nextAtLocal = day.slots.find(s => s.at > now)?.at;
  host.innerHTML = (isToday ? '' : `<li class="slot"><span></span><div class="who"><b>No draws today</b><span>Here are the draws for ${esc(longDate(day.date))}</span></div></li>`) +
    day.slots.map(s => slotRow(s, { nextAt: nextAtLocal, compact: true })).join('');
}

/* ============================================================ Multi-X guide */
let HIST_REF = null, HIST_BY = null;
function gameHistory(g) {
  if (!ROWS) return [];
  if (HIST_REF !== ROWS) { HIST_BY = E.historyByGame(ROWS); HIST_REF = ROWS; }
  return HIST_BY[g] || [];
}
/**
 * Is the 10X promotion on for this game? In order: the Multi-X switch on the private
 * settings page (on / off), then multixPromo in js/config.js, else undefined, which
 * means detect it from a 10X result in the last 7 days.
 */
function promoSetting(game) {
  const s = SETTINGS?.multix_promo?.[game];
  if (s === 'on') return true;
  if (s === 'off') return false;
  const v = C.multixPromo;
  if (v === true) return true;
  if (Array.isArray(v) && v.includes(game)) return true;
  return undefined;
}
/** Multi-X advice for a predicted Play Way, Pick 3 or Cash 4 draw. Never shown on results. */
function mxGuide(s, pred, compact) {
  if (!pred || !E.MULTIX_GAMES.includes(s.game)) return '';
  const a = E.multiXAdvice(gameHistory(s.game), s.game, { promo: promoSetting(s.game) });
  // Only flag Multi-X when it is actually worth acting on: while the 10X promotion is running.
  // On normal days there is nothing to say per draw, so show nothing. The full guide is on this page.
  if (!a || a.verdict !== 'promo') return '';
  return `<div class="mxg-row"><span class="mxg mxg-${a.verdict}" title="${esc(a.rec)}"><i aria-hidden="true">X</i>${esc(a.label)}</span></div>`;
}

// "Box 24-Way, EC$200" style label for a winning bet (amount per EC$1, as on the NLA prize chart)
function betLabel(w) {
  return w.prize != null ? `${w.bet}, EC$${w.prize.toLocaleString()} per EC$1` : w.bet;
}
// "3 of 4 digits (2 in place, 1 mixed)"
function digitsLine(r, G) {
  const parts = [];
  if (r.inPlace) parts.push(`${r.inPlace} in place`);
  if (r.moved) parts.push(`${r.moved} mixed`);
  return `${r.anyOrder} of ${G.pick} digits${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

function slotRow(s, { nextAt: nx, compact = false } = {}) {
  const G = GAMES[s.game];
  const actual = resultFor(s);
  const pred = SETTINGS?.predictions_enabled === false ? null : predictionFor(s);
  const isNext = s.at === nx;
  const past = !!actual || s.at < Date.now();
  const [tm, ampm] = periodTime(s.period).split(' ');
  let middle, right;
  if (actual) {
    const r = pred ? E.scorePrediction(s.game, pred.numbers, actual.nums) : null;
    const hitSet = pred ? (G.kind === 'positional' ? null : new Set(pred.numbers)) : null;
    // Gold ring on predicted balls that match, green ring on drawn balls that match
    // Green ring: right digit in the right place. Dashed gold ring: right digit, other place (counts for a Mix).
    const mark = m => m === 'exact' ? 'hit' : m === 'mix' ? 'hit-mix' : '';
    const hitCls = (n, i) => !pred ? '' : (G.kind === 'positional' ? (r.marksAct ? mark(r.marksAct[i]) : (pred.numbers[i] === n ? 'hit' : '')) : (hitSet.has(n) ? 'hit' : ''));
    const predHitCls = (n, i) => !r ? '' : (G.kind === 'positional' ? (r.marksPred ? mark(r.marksPred[i]).replace(/^hit$/, 'hit-gold') : (pred.numbers[i] === actual.nums[i] ? 'hit-gold' : '')) : (new Set(actual.nums).has(n) ? 'hit-gold' : ''));
    let betBadges = '';
    const won = r ? E.winningBets(s.game, r) : [];
    if (r && G.pick > 1 && G.kind === 'positional' && !compact) {
      const badges = won.map(w => `<span class="badge ok">${esc(betLabel(w))}</span>`);
      if (!won.length && r.anyOrder >= 2) badges.push(`<span class="badge mix">${digitsLine(r, G)}</span>`);
      else if (!won.length && r.hits > 0) badges.push(`<span class="badge miss">${r.hits} in place</span>`);
      if (badges.length) betBadges = `<div class="bet-badges">${badges.join('')}</div>`;
    }
    middle = `<div class="vs"><div class="row"><span class="lab">Drawn</span><span class="balls">${balls(s.game, actual.nums, 'sm', hitCls)}${extraBalls(actual)}</span></div>
      ${pred && !compact ? `<div class="row"><span class="lab">Predicted</span><span class="balls">${balls(s.game, pred.numbers, 'xs', predHitCls)}</span></div>${betBadges}` : ''}</div>`;
    if (!r) right = '<span class="chip">Drawn</span>';
    else if (r.exact) right = '<span class="chip ok">Exact match</span>';
    else if (r.box) right = `<span class="chip gold">Mix win (${r.mixWays}-Way)</span>`;
    else if (won.length) right = `<span class="chip gold">${esc(won[0].bet)} win</span>`;
    else if (G.kind === 'positional' && G.pick > 1) right = `<span>${r.anyOrder ? digitsLine(r, G) : 'No digits matched'}</span>`;
    else if (G.pick === 1) right = '<span>No match</span>';
    else right = `<span>${r.hits} of ${G.pick} ${G.kind === 'positional' ? 'positions' : 'numbers'} matched</span>`;
  } else if (pred) {
    middle = `<div><span class="balls">${balls(s.game, pred.numbers, 'sm')}</span>
      ${!compact && pred.alternates?.length ? `<div class="alt">${altText(G, pred.alternates)}</div>` : ''}
      ${past ? '' : mxGuide(s, pred, compact)}</div>`;
    right = `${isNext ? '<span class="chip live">Next draw</span><br>' : ''}
      <span class="signal" title="How strongly the five models agree. Not a chance of winning.">Model score ${pred.score}<i style="--w:${pred.score}%"></i></span>
      ${compact ? '' : `<br><span>Odds 1 in ${G.odds.toLocaleString()}</span>`}`;
  } else {
    middle = `<span class="note">${past ? 'Waiting for the result' : (SETTINGS?.predictions_enabled === false ? 'Result after the draw' : 'Predictions loading')}</span>`;
    right = isNext ? '<span class="chip live">Next draw</span>' : '';
  }
  return `<li class="slot${isNext ? ' next' : ''}${past ? ' past' : ''}">
    <div class="time">${tm}<small>${ampm}</small></div>
    <div class="who g-${s.game}"><b class="game-tag">${esc(G.name)}</b><span>${esc(periodLabel(s.game, s.period))}${actual ? '' : (pred ? ', predicted' : '')}</span></div>
    <div class="nums">${middle}</div>
    <div class="right">${right}</div></li>`;
}

function altText(G, alts) {
  if (G.kind === 'positional' && G.pick > 1) {
    const ord = ['1st', '2nd', '3rd', '4th'];
    const parts = [];
    for (let i = 0; i < G.pick; i++) if (alts[2 * i] != null) parts.push(`${ord[i]} ${alts[2 * i]} or ${alts[2 * i + 1]}`);
    return `Other good digits: ${parts.join(', ')}`;
  }
  return `Next best: ${alts.join(', ')}`;
}

/* ============================================================= predictions */
let predDay = 0, predGame = 'all';
function renderPredict() {
  if (SETTINGS?.predictions_enabled === false) { $('#predOff').hidden = false; $('#predOn').hidden = true; return; }
  $('#predOff').hidden = true; $('#predOn').hidden = false;
  if (!WEEK) return;
  $('#dayTabs').innerHTML = WEEK.map((d, i) => {
    const sd = shortDay(d.date);
    return `<button role="tab" aria-selected="${i === predDay}" data-i="${i}"><b>${d.date === today() ? 'Today' : sd.day}</b><span>${sd.date}, ${d.slots.length} draws</span></button>`;
  }).join('');
  $$('#dayTabs button').forEach(b => b.onclick = () => { predDay = Number(b.dataset.i); renderPredict(); });

  const day = WEEK[predDay];
  const gamesToday = GAME_ORDER.filter(g => day.slots.some(s => s.game === g));
  if (predGame !== 'all' && !gamesToday.includes(predGame)) predGame = 'all';
  $('#predFilter').innerHTML = [['all', 'All games'], ...gamesToday.map(g => [g, GAMES[g].short])]
    .map(([k, l]) => `<button aria-pressed="${predGame === k}" data-g="${k}">${esc(l)}</button>`).join('');
  $$('#predFilter button').forEach(b => b.onclick = () => { predGame = b.dataset.g; renderPredict(); });

  const now = Date.now();
  const nx = day.slots.find(s => s.at > now)?.at;
  const slots = day.slots.filter(s => predGame === 'all' || s.game === predGame);
  $('#predList').innerHTML = slots.map(s => slotRow(s, { nextAt: nx })).join('');
  const last = ROWS?.[ROWS.length - 1];
  const stale = last && last.date < shiftDate(today(), -3);
  $('#predMeta').innerHTML = last
    ? (stale ? `<b class="stale">The latest results have not loaded, so these picks only use draws up to ${esc(longDate(last.date))}. Refresh the page, or check back shortly.</b> ` : '')
      + esc(`Models trained on ${ROWS.length.toLocaleString()} draws, up to the ${GAMES[last.game].name} ${periodLabel(last.game, last.period).toLowerCase()} on ${longDate(last.date)}. Picks update after every new result.`)
    : '';
  if (stale) console.warn('Prediction history is stale: last draw', last.date);
  renderTrackRecord();
}

let trackRendered = false;
async function renderTrackRecord() {
  if (trackRendered || !ROWS) return;
  trackRendered = true;
  const host = $('#trackRecord');
  let live = [];
  if (appDb) {
    try {
      const since = new Date(Date.now() - 60 * 86400e3).toISOString().slice(0, 10);
      const { data } = await appDb.from('nla_predictions').select('game,hits,exact,draw_date')
        .not('scored_at', 'is', null).gte('draw_date', since).limit(5000);
      live = data || [];
    } catch {}
  }
  if (live.length >= 30) {
    const rows = GAME_ORDER.map(g => {
      const l = live.filter(x => x.game === g);
      if (!l.length) return null;
      const b = E.baseline(g);
      return { g, n: l.length, hits: l.reduce((s, x) => s + x.hits, 0) / l.length, exact: l.filter(x => x.exact).length, bHits: b.hitsPerDraw, bExact: b.exactRate * l.length };
    }).filter(Boolean);
    host.innerHTML = trackTable(rows, `Live record from frozen predictions over the last 60 days (${live.length.toLocaleString()} draws checked).`);
    return;
  }
  host.innerHTML = '<p class="note">Testing the models on recent draws they had not seen. This takes a few seconds.</p>';
  try {
    const { report } = await runWorker({ type: 'backtest', rows: ROWS, n: 120 });
    host.innerHTML = trackTable(report.map(r => ({
      g: r.game, n: r.tested, hits: r.hitsPerDraw, exact: Math.round(r.exactRate * r.tested),
      bHits: r.baselineHitsPerDraw, bExact: r.baselineExactRate * r.tested,
      mix: GAMES[r.game].kind === 'positional' && GAMES[r.game].pick > 1 ? r.boxWins : null,
      near: GAMES[r.game].kind === 'positional' && GAMES[r.game].pick > 1 ? r.nearMix : null,
      prize: GAMES[r.game].kind === 'positional' && GAMES[r.game].pick > 1 ? r.prizeWins : null,
    })), 'Backtest: for each of the last 120 draws of every game, the models were trained only on earlier draws, then compared with what was drawn.');
  } catch { host.innerHTML = '<p class="note">The track record could not be calculated on this device.</p>'; }
}
function trackTable(rows, caption) {
  const f = (v) => v.toFixed(v < 0.1 ? 3 : 2);
  return `<table class="heat" style="border-spacing:0;min-width:560px">
    <caption class="note" style="text-align:left;caption-side:bottom;padding-top:10px">${esc(caption)} Matching chance means you would do as well picking at random.</caption>
    <thead><tr><th scope="col" style="text-align:left">Game</th><th scope="col">Draws checked</th><th scope="col">Numbers matched per draw</th><th scope="col">Pure chance</th><th scope="col">Exact wins</th><th scope="col">Chance expects</th>${rows.some(r => r.mix != null) ? '<th scope="col">Mix wins</th><th scope="col">Any prize</th><th scope="col">Missed a Mix by one</th>' : ''}</tr></thead>
    <tbody>${rows.map(r => `<tr style="border-top:1px solid var(--line-soft)">
      <th scope="row"><span class="game-tag g-${r.g}">${esc(GAMES[r.g].name)}</span></th>
      <td>${r.n}</td><td>${f(r.hits)}</td><td>${f(r.bHits)}</td><td>${r.exact}</td><td>${r.bExact < 1 ? r.bExact.toFixed(2) : r.bExact.toFixed(1)}</td>${rows.some(x => x.mix != null) ? `<td>${r.mix ?? ''}</td><td>${r.prize ?? ''}</td><td>${r.near ?? ''}</td>` : ''}</tr>`).join('')}</tbody></table>`;
}

/* ================================================================ results */
let resultsDate = null, calMonth = null;
const MAX_BACK = 720;
const oldest = () => new Date(Date.parse(today() + 'T12:00:00Z') - MAX_BACK * 86400e3).toISOString().slice(0, 10);
const shiftDate = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function setResultsDate(iso) {
  if (iso > today() || iso < oldest()) return;
  resultsDate = iso;
  $('#dateLabel').textContent = longDate(iso);
  $('#nextDay').disabled = iso >= today();
  $('#prevDay').disabled = iso <= oldest();
  $('#dayContent').innerHTML = '<div class="panel empty">Loading results</div>';
  try { renderDay(await loadDay(iso), iso); }
  catch { $('#dayContent').innerHTML = '<div class="panel empty"><b>Results could not load</b>Check your connection, then tap Today to try again.</div>'; }
}
function renderDay(rows, date) {
  if (!rows.length) {
    const dow = new Date(date + 'T12:00:00Z').getUTCDay();
    $('#dayContent').innerHTML = `<div class="panel empty"><b>${dow === 0 ? 'No draws on Sundays' : 'No results posted for this day yet'}</b>
      ${dow === 0 ? 'Draws run Monday to Saturday.' : 'Results appear here shortly after each draw.'}</div>`;
    return;
  }
  const isToday = date === today();
  $('#dayContent').innerHTML = GAME_ORDER.map(g => {
    const rs = rows.filter(r => r.game === g)
      .sort((a, b) => E.slotTime(a.draw_date, a.period || '') - E.slotTime(b.draw_date, b.period || ''));
    if (!rs.length) return '';
    return `<article class="gamepanel g-${g}">
      <header><h3>${esc(GAMES[g].name)}</h3><span>${GAMES[g].kind === 'set' ? `${GAMES[g].pick} numbers from 1 to ${GAMES[g].hi}` : (GAMES[g].lo === 0 ? `${GAMES[g].pick} digits, 0 to 9 each` : `One number from 1 to ${GAMES[g].hi}`)}</span></header>
      ${rs.map(r => drawRow(r, isToday)).join('')}</article>`;
  }).join('');
}
function drawRow(r, isToday) {
  const nums = String(r.numbers).split(',').map(n => r.game === 'pick3' || r.game === 'cash4' ? n : Number(n));
  const inlineExtras = [];
  if (r.game === 'play_way') {
    const n = String(nums[0]).padStart(2, '0');
    inlineExtras.push(`<span class="sym"><img src="/assets/playway/${n}.png" alt="" onerror="this.remove()">${esc(symbolFor(nums[0]))}</span>`);
  }
  // Show mix ways for drawn numbers on positional multi-digit games
  if ((r.game === 'pick3' || r.game === 'cash4') && nums.length > 1) {
    const ways = E.mixWays(nums.map(Number));
    if (ways > 1) inlineExtras.push(`<span class="mix-label">${ways}-Way</span>`);
  }
  let right = '';
  if (isToday && r.payout != null) right = `<div class="money"><b>${esc(money(r.payout))}</b><span>Paid out today</span></div>`;
  else if (r.jackpot != null) right = `<div class="money"><b style="color:var(--harbour-deep)">${esc(money(r.jackpot))}</b><span>Jackpot</span></div>`;
  return `<div class="draw">
    <div class="when"><b>${esc(periodLabel(r.game, r.period || ''))}</b><span>${esc(periodTime(r.period || ''))}</span></div>
    <div class="draw-nums"><div class="balls drop">${balls(r.game, nums)}${extraBalls(r)}${inlineExtras.join('')}</div></div>${right}</div>`;
}
$('#prevDay').onclick = () => setResultsDate(shiftDate(resultsDate, -1));
$('#nextDay').onclick = () => setResultsDate(shiftDate(resultsDate, 1));
$('#todayBtn').onclick = () => setResultsDate(today());

async function renderCal() {
  const y = calMonth.getUTCFullYear(), m = calMonth.getUTCMonth();
  const ym = `${y}-${String(m + 1).padStart(2, '0')}`;
  $('#calTitle').textContent = `${MONTHS[m]} ${y}`;
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay(), len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  $('#calPrev').disabled = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) < oldest();
  $('#calNext').disabled = new Date(Date.UTC(y, m + 1, 1)).toISOString().slice(0, 10) > today();
  let h = '<button class="blank" disabled></button>'.repeat(first);
  for (let d = 1; d <= len; d++) {
    const ds = `${ym}-${String(d).padStart(2, '0')}`;
    const cls = [ds === resultsDate && 'sel', ds === today() && 'today'].filter(Boolean).join(' ');
    h += `<button data-d="${ds}" class="${cls}" ${ds > today() || ds < oldest() ? 'disabled' : ''}>${d}</button>`;
  }
  $('#calGrid').innerHTML = h;
  const set = await monthDays(ym);
  $$('#calGrid button[data-d]').forEach(b => set.has(b.dataset.d) && b.classList.add('has'));
}
$('#calBtn').onclick = (e) => {
  e.stopPropagation();
  const pop = $('#calPop'); pop.hidden = !pop.hidden;
  $('#calBtn').setAttribute('aria-expanded', String(!pop.hidden));
  if (!pop.hidden) { calMonth = new Date(resultsDate + 'T12:00:00Z'); renderCal(); }
};
$('#calPop').onclick = (e) => {
  e.stopPropagation();
  const b = e.target.closest('button[data-d]');
  if (b && !b.disabled) { $('#calPop').hidden = true; setResultsDate(b.dataset.d); }
};
$('#calPrev').onclick = (e) => { e.stopPropagation(); calMonth = new Date(Date.UTC(calMonth.getUTCFullYear(), calMonth.getUTCMonth() - 1, 1)); renderCal(); };
$('#calNext').onclick = (e) => { e.stopPropagation(); calMonth = new Date(Date.UTC(calMonth.getUTCFullYear(), calMonth.getUTCMonth() + 1, 1)); renderCal(); };
document.addEventListener('click', () => { $('#calPop').hidden = true; $('#calBtn').setAttribute('aria-expanded', 'false'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#calPop').hidden = true; });

/* ================================================================== stats */
let statGame = 'play_way', freqSort = 'number', posGame = 'pick3';
$('#statGame').innerHTML = GAME_ORDER.map(g => `<button aria-pressed="${g === statGame}" data-g="${g}">${esc(GAMES[g].short)}</button>`).join('');
$$('#statGame button').forEach(b => b.onclick = () => { statGame = b.dataset.g; $$('#statGame button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderStats(); });
$$('#freqSort button').forEach(b => b.onclick = () => { freqSort = b.dataset.sort; $$('#freqSort button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderStats(); });
$$('#posGame button').forEach(b => b.onclick = () => { posGame = b.dataset.g; $$('#posGame button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderPositions(); });

function renderStats() {
  if (!ROWS) { $('#freqGrid').innerHTML = '<p class="note">Loading every past draw</p>'; return; }
  const G = GAMES[statGame];
  const hist = ROWS.filter(d => d.game === statGame);
  const counts = new Map();
  for (let n = G.lo; n <= G.hi; n++) counts.set(n, 0);
  hist.forEach(d => d.nums.forEach(n => counts.set(n, (counts.get(n) || 0) + 1)));
  let items = [...counts].map(([n, c]) => ({ n, c }));
  if (freqSort === 'most') items.sort((a, b) => b.c - a.c);
  if (freqSort === 'least') items.sort((a, b) => a.c - b.c);
  const max = Math.max(...items.map(i => i.c), 1);
  $('#freqTitle').textContent = `${G.name} frequency`;
  $('#freqGrid').innerHTML = items.map(i => `<div class="fcell" title="${i.n}: drawn ${i.c.toLocaleString()} times">
    <div class="bar" style="height:${Math.round(i.c / max * 100)}%"></div><b>${i.n}</b><span>${i.c.toLocaleString()}</span></div>`).join('');
  $('#freqNote').textContent = hist.length
    ? `${hist.length.toLocaleString()} draws from ${longDate(hist[0].date)} to ${longDate(hist.at(-1).date)}.${G.kind === 'positional' && G.pick > 1 ? ' Digits are counted across all positions.' : ''}` : '';

  // hot, cold, overdue
  const recent = hist.slice(-100), rc = new Map();
  recent.forEach(d => d.nums.forEach(n => rc.set(n, (rc.get(n) || 0) + 1)));
  const byRecent = [...counts.keys()].map(n => ({ n, c: rc.get(n) || 0 }));
  const hot = [...byRecent].sort((a, b) => b.c - a.c).slice(0, 5);
  const cold = [...byRecent].sort((a, b) => a.c - b.c).slice(0, 5);
  const lastSeen = new Map();
  hist.forEach((d, i) => d.nums.forEach(n => lastSeen.set(n, i)));
  const od = [...counts.keys()].map(n => ({ n, gap: hist.length - 1 - (lastSeen.get(n) ?? -1) })).sort((a, b) => b.gap - a.gap).slice(0, 5);
  const show = (arr, lab) => `<div class="balls">${arr.map(x => `<span style="text-align:center"><span class="ball g-${statGame}">${x.n}</span><br><span class="note">${lab(x)}</span></span>`).join('')}</div>`;
  $('#hotCold').innerHTML = `
    <div class="panel"><h3>Hot</h3><p>Most drawn in the last 100 draws</p>${show(hot, x => `${x.c}x`)}</div>
    <div class="panel"><h3>Cold</h3><p>Least drawn in the last 100 draws</p>${show(cold, x => `${x.c}x`)}</div>
    <div class="panel"><h3>Overdue</h3><p>Longest wait since last drawn</p>${show(od, x => `${x.gap} draws`)}</div>`;
  renderPositions();
}

function renderPositions() {
  if (!ROWS) return;
  const G = GAMES[posGame];
  const hist = ROWS.filter(d => d.game === posGame);
  const pos = Array.from({ length: G.pick }, () => new Array(10).fill(0));
  hist.forEach(d => d.nums.forEach((n, i) => { if (i < G.pick && n >= 0 && n <= 9) pos[i][n]++; }));
  const totals = pos.map(p => p.reduce((s, v) => s + v, 0));
  const pct = (c, t) => t ? (100 * c / t).toFixed(1) : '0.0';
  $('#posTop').innerHTML = `<table class="heat" style="min-width:520px">
    <thead><tr><th></th>${[1, 2, 3, 4, 5].map(r => `<th scope="col">${r === 1 ? 'Most drawn' : `${r}${['', '', 'nd', 'rd', 'th', 'th'][r]}`}</th>`).join('')}</tr></thead>
    <tbody>${pos.map((p, i) => {
      const ranked = p.map((c, d) => ({ d, c })).sort((a, b) => b.c - a.c).slice(0, 5);
      return `<tr><th scope="row">Position ${i + 1}</th>${ranked.map((x, k) => `<td style="background:var(--sea)">
        <span class="ball ${k ? 'xs' : 'sm'} g-${posGame}">${x.d}</span><small>${x.c.toLocaleString()} times, ${pct(x.c, totals[i])}%</small></td>`).join('')}</tr>`;
    }).join('')}</tbody></table>`;
  const max = Math.max(...pos.flat()), min = Math.min(...pos.flat());
  $('#posHeat').innerHTML = `<table class="heat" style="min-width:640px">
    <thead><tr><th></th>${[...Array(10).keys()].map(d => `<th scope="col">${d}</th>`).join('')}</tr></thead>
    <tbody>${pos.map((p, i) => {
      const top = Math.max(...p);
      return `<tr><th scope="row">Position ${i + 1}</th>${p.map((c, d) => {
        const t = max > min ? (c - min) / (max - min) : 0;
        const bg = `hsl(193 ${30 + t * 50}% ${95 - t * 45}%)`;
        return `<td class="${c === top ? 'top' : ''}" style="background:${bg};color:${t > .6 ? '#fff' : 'var(--ink)'}" title="Digit ${d} in position ${i + 1}: ${c} times">${pct(c, totals[i])}%<small>${c.toLocaleString()}</small></td>`;
      }).join('')}</tr>`;
    }).join('')}</tbody></table>`;
  $('#posNote').textContent = hist.length ? `Based on ${hist.length.toLocaleString()} ${G.name} draws up to ${longDate(hist.at(-1).date)}.` : '';
}

/* ======================================================== check numbers */
$('#ckGame').innerHTML = GAME_ORDER.map(g => `<option value="${g}">${esc(GAMES[g].name)}</option>`).join('');
const HINT = {
  play_way: 'Enter one number from 1 to 36, for example 17.',
  pick3: 'Enter three digits in order, for example 4 0 7 or 407.',
  cash4: 'Enter four digits in order, for example 2 6 9 7 or 2697.',
  cash_pop: 'Enter one number from 1 to 15, for example 11.',
  lotto: 'Enter your five numbers from 1 to 34, separated by spaces.',
  super6: 'Enter your six numbers from 1 to 28, separated by spaces.',
};
const EXAMPLE = { play_way: 'e.g. 17', pick3: 'e.g. 4 0 7', cash4: 'e.g. 2 6 9 7', cash_pop: 'e.g. 11', lotto: 'e.g. 3 9 13 29 32', super6: 'e.g. 4 8 11 15 20 25' };
const setHint = () => {
  const g = $('#ckGame').value;
  $('#ckHint').textContent = HINT[g]; $('#ckNums').placeholder = EXAMPLE[g]; $('#checkOut').innerHTML = '';
};
$('#ckGame').onchange = setHint; setHint();

function parseNums(game, text) {
  const G = GAMES[game];
  let parts = text.trim().split(/[\s,.-]+/).filter(Boolean);
  if (G.lo === 0 && parts.length === 1 && parts[0].length === G.pick) parts = parts[0].split('');
  const nums = parts.map(Number);
  if (nums.length !== G.pick || nums.some(n => !Number.isInteger(n) || n < G.lo || n > G.hi)) return null;
  if (G.kind === 'set' && new Set(nums).size !== nums.length) return null;
  return nums;
}
$('#checkForm').onsubmit = (e) => { e.preventDefault(); runCheck(); };
async function runCheck() {
  const game = $('#ckGame').value, G = GAMES[game];
  const nums = parseNums(game, $('#ckNums').value);
  const out = $('#checkOut');
  if (!nums) { out.innerHTML = `<p class="msg err">Those numbers do not fit ${esc(G.name)}. ${esc(HINT[game])}</p>`; return; }
  if (!ROWS) { out.innerHTML = '<p class="note">Still loading past draws. Try again in a moment.</p>'; return; }

  const source = $('#ckSource').value;      // results | predictions | both
  const periodFilter = $('#ckPeriod').value; // '' | morning | midday | afternoon | evening | night
  track('check_numbers', { game, source, period: periodFilter || 'all' });

  const cutoff = shiftDate(today(), -Number($('#ckRange').value));
  const matches = [];
  let near = 0, checkedCount = 0;

  // Helper: score a set of drawn/predicted nums against the player's nums
  function scoreMatch(drawNums, label, dateStr, period, row = null) {
    if (G.kind === 'positional') {
      const r = E.scorePrediction(game, nums, drawNums);
      const straight = r.exact, box = r.box;
      const won = E.winningBets(game, r);
      const hit = (n, i) => r.marksAct ? (r.marksAct[i] === 'exact' ? 'hit' : r.marksAct[i] === 'mix' ? 'hit-mix' : '') : '';
      if (won.length) {
        matches.push({ row, nums: drawNums, label: won.map(betLabel).join('. '), tag: label, dateStr, period, hit, priority: straight ? 10 : box ? 8 : 5 });
      } else if (G.pick > 1 && r.anyOrder >= G.pick - 1) {
        // close: all but one digit right, in any order (no prize, but shows how near a Mix it was)
        matches.push({ row, nums: drawNums, label: `Close: ${digitsLine(r, G)}, no prize`, tag: label, dateStr, period, hit, priority: 2, close: true });
        near++;
      }
    } else {
      const set = new Set(nums), k = drawNums.filter(n => set.has(n)).length;
      if (k >= 2) matches.push({ row, nums: drawNums, label: `${k} of ${G.pick} matched`, tag: label, dateStr, period, k, priority: k, hit: (n) => set.has(n) ? 'hit' : '' });
    }
  }

  // Check against past results
  if (source === 'results' || source === 'both') {
    const hist = ROWS.filter(d => d.game === game && d.date >= cutoff && (!periodFilter || d.period === periodFilter));
    checkedCount += hist.length;
    for (const d of hist) scoreMatch(d.nums, 'Result', d.date, d.period, d);
  }

  // Check against stored predictions
  if ((source === 'predictions' || source === 'both') && appDb) {
    out.innerHTML = '<p class="note">Checking predictions...</p>';
    try {
      let q = appDb.from('nla_predictions').select('draw_date,game,period,numbers').eq('game', game).gte('draw_date', cutoff);
      if (periodFilter) q = q.eq('period', periodFilter);
      const { data } = await q.order('draw_date', { ascending: false }).limit(500);
      if (data) {
        checkedCount += data.length;
        for (const p of data) {
          const pNums = p.numbers.split(',').map(Number);
          scoreMatch(pNums, 'Prediction', p.draw_date, p.period);
        }
      }
    } catch {}
  }

  matches.sort((a, b) => (b.priority || 0) - (a.priority || 0) || b.dateStr.localeCompare(a.dateStr) * -1);
  const span = $('#ckRange').selectedOptions[0].textContent.toLowerCase();
  const srcLabel = source === 'both' ? 'results and predictions' : source;
  const perLabel = periodFilter ? `, ${periodFilter} draws` : '';
  out.innerHTML = `
    <p><b>${(() => { const c = matches.filter(m => m.close).length, w = matches.length - c;
      return matches.length ? [w ? `${w} match${w > 1 ? 'es' : ''}` : '', c ? `${c} close (Mix missed by one digit)` : ''].filter(Boolean).join(', ') : 'No matches'; })()}</b> for
      <span class="balls" style="display:inline-flex;vertical-align:middle">${balls(game, nums, 'xs')}</span> in ${esc(G.name)}, ${esc(span)}${esc(perLabel)} (${checkedCount.toLocaleString()} ${esc(srcLabel)} checked).
</p>
    <p class="note">Green ring: right digit in the right place. Dashed gold ring: right digit in another place, which counts towards a Mix (Box) win.</p>
    ${matches.slice(0, 80).map(m => `<div class="match"><span class="when"><b>${esc(m.label)}</b><br><span class="chip ${m.tag === 'Prediction' ? 'gold' : ''} xs">${esc(m.tag)}</span> ${esc(longDate(m.dateStr))}, ${esc(periodLabel(game, m.period))}</span>
      <span class="balls">${balls(game, m.nums, 'sm', m.hit)}${m.row ? extraBalls(m.row) : ''}</span></div>`).join('')}
    <p class="note">${source === 'predictions' ? 'Predictions are statistical estimates and do not guarantee a win.' : 'Always confirm a win with an authorised lottery agent before relying on it.'}</p>
    <button class="btn plain sm" type="button" id="saveNums">Save these numbers</button>`;
  $('#saveNums').onclick = () => saveNumbers(game, nums.join(' '));
}
function prefillCheck(v) {
  const [g, n] = decodeURIComponent(v).split(':');
  if (!GAMES[g]) return;
  $('#ckGame').value = g; setHint(); $('#ckNums').value = n;
  const go = () => { runCheck(); $('#check').scrollIntoView({ behavior: 'smooth' }); };
  ROWS ? go() : onHistory(() => setTimeout(go, 0));
}

/* =========================================================== check a ticket */
// A ticket is one game, one draw, and one or more plays (one line on the ticket is one play).
// Multi-X is a ticket-level add-on that only matters on Play Way, Pick 3 and Cash 4.
const TK = { game: 'cash4', drawKey: null, playRows: 0 };
const ec = (v) => 'EC' + money(Math.round(v));

// Bet types a player can choose, per game. Value is the key the payout uses.
const BET_TYPES = {
  pick3: [['inline', 'In-Line (exact order)'], ['mix', 'Mix (Box, any order)'], ['front', 'Front Pair'], ['split', 'Split Pair'], ['back', 'Back Pair'], ['backup', 'Back-Up']],
  cash4: [['inline', 'In-Line (exact order)'], ['mix', 'Mix (Box, any order)'], ['first3', 'First 3'], ['last3', 'Last 3'], ['backup', 'Back-Up']],
  lotto: [['straight', 'Straight (5 numbers)'], ['combo4', 'Combo 4'], ['combo6', 'Combo 6'], ['combo7', 'Combo 7']],
  super6: [['straight', 'Straight (6 numbers)'], ['combo3', 'Combo 3'], ['combo4', 'Combo 4'], ['combo5', 'Combo 5'], ['combo7', 'Combo 7'], ['combo8', 'Combo 8']],
};

/** Read the digits/numbers a player typed into an array, in the order typed. */
function tkNums(str, game) {
  const G = GAMES[game];
  let parts;
  if (G.pick > 1 && G.kind === 'positional' && G.hi <= 9) parts = String(str).replace(/[^0-9]/g, '').split('');
  else parts = String(str).split(/[\s,]+/).filter(Boolean);
  return parts.map(Number).filter(n => Number.isFinite(n));
}

/** The box prize per EC$1 for a Pick 3 / Cash 4 number, based on its repeat pattern. */
function boxPrize(game, nums) {
  return (E.PRIZES[game] || {})['Box ' + E.mixWays(nums) + '-Way'] ?? null;
}

/** Work out one play against a drawn result. Returns wins, cash, free tickets and notes. */
function payoutPlay(game, play, draw, mxBall) {
  const G = GAMES[game], P = E.PRIZES[game] || {}, amt = play.amount, wins = [], notes = [];
  let freeTickets = 0, needInfo = null;

  if (G.kind === 'set') {
    const drawn = new Set(draw.nums);
    const matched = play.nums.filter(n => drawn.has(n));
    const m = matched.length;
    const label = `Matched ${m} of the ${draw.nums.length} numbers drawn (${matched.join(', ') || 'none'})`;
    if (game === 'super6') {
      if (m >= 6) { wins.push({ label: label + ': all six, Jackpot', cash: null }); notes.push('Six numbers wins the Super 6 jackpot. The amount is on the result and depends on the pool.'); }
      else if (m === 5) wins.push({ label: label + ': EC$500', cash: 500 });
      else if (m === 4) wins.push({ label: label + ': EC$25', cash: 25 });
      else wins.push({ label, cash: 0 });
    } else { // lotto
      if (m >= 5) { wins.push({ label: label + ': all five, Jackpot', cash: null }); notes.push('Five numbers wins the Lotto jackpot. The amount is on the result and depends on the pool.'); }
      else if (m === 4) { wins.push({ label: label + ': a four-number prize', cash: null }); notes.push('Four numbers pays a share of that draw’s sales, so the exact cash is set by the NLA.'); }
      else if (m === 3) { wins.push({ label: label + ': a three-number prize', cash: null }); notes.push('Three numbers pays a share of that draw’s sales, so the exact cash is set by the NLA.'); }
      else wins.push({ label, cash: 0 });
    }
    if (play.bet && play.bet !== 'straight') notes.push('This is a Combo play. A Combo can win on more than one group of numbers, so your agent or the terminal gives the exact total. The amount here is the top prize your matches reach.');
    const cash = wins.reduce((s, w) => s + (w.cash || 0), 0);
    return { wins, cash, freeTickets, notes, needInfo, hasUnknown: wins.some(w => w.cash == null) };
  }

  // positional games
  const r = E.scorePrediction(game, play.nums, draw.nums);
  if (game === 'play_way') {
    if (play.nums[0] === draw.nums[0]) wins.push({ label: 'Play Way number drawn', cash: amt * 24 });
  } else if (game === 'cash_pop') {
    if (play.nums[0] === draw.nums[0]) {
      if (play.cashpopMult > 0) wins.push({ label: `Cash Pop, ${play.cashpopMult}x printed on ticket`, cash: amt * play.cashpopMult });
      else { wins.push({ label: 'Cash Pop number drawn', cash: null }); needInfo = 'Enter the multiplier printed on your Cash Pop ticket (between 5 and 250) to see the cash.'; }
    }
  } else { // pick3 / cash4
    const ways = E.mixWays(play.nums), bp = boxPrize(game, play.nums);
    const add = (ok, label, cash) => { if (ok) wins.push({ label, cash }); };
    if (play.bet === 'inline') add(r.exact, 'In-Line, exact order', amt * P['In-Line']);
    else if (play.bet === 'mix') add(r.box, `Mix (Box), ${ways}-Way`, amt * bp);
    else if (play.bet === 'front') add(r.frontPair, 'Front Pair', amt * P['Front Pair']);
    else if (play.bet === 'split') add(r.splitPair, 'Split Pair', amt * P['Split Pair']);
    else if (play.bet === 'back') add(r.backPair, 'Back Pair', amt * P['Back Pair']);
    else if (play.bet === 'first3') add(r.first3, 'First 3', amt * P['First 3']);
    else if (play.bet === 'last3') add(r.last3, 'Last 3', amt * P['Last 3']);
    else if (play.bet === 'backup') { // half In-Line, half Mix
      add(r.exact, 'Back-Up, In-Line half', (amt / 2) * P['In-Line']);
      add(r.box, `Back-Up, Mix half (${ways}-Way)`, (amt / 2) * bp);
    }
  }

  let cash = wins.reduce((s, w) => s + (w.cash || 0), 0);
  // Multi-X multiplies the winnings of an eligible, winning play.
  if (play.multiX && ['play_way', 'pick3', 'cash4'].includes(game) && cash > 0) {
    if (!mxBall) needInfo = 'This ticket had Multi-X. Tell us which Multi-X ball was drawn to multiply the win.';
    else if (mxBall === 'FP') { freeTickets = 1; notes.push('Multi-X Free Play: your prize is paid as normal, plus one free ticket for the next draw.'); }
    else { const mult = parseInt(mxBall, 10); if (mult > 1) { notes.push(`Multi-X ${mxBall}: your prize is multiplied by ${mult}.`); cash *= mult; } }
  }
  return { wins, cash, freeTickets, notes, needInfo, hasUnknown: wins.some(w => w.cash == null) };
}

/** Recent draws for a game, newest first, for the draw picker. */
function drawsForGame(game) {
  if (!ROWS) return [];
  return ROWS.filter(d => d.game === game).slice(-120).reverse();
}
const tkKey = (d) => `${d.date}|${d.game}|${d.period}|${d.drawNo || ''}`;
const findDraw = (key) => (ROWS || []).find(d => tkKey(d) === key);

function tkPlayRow(game) {
  const G = GAMES[game], id = TK.playRows++;
  let input;
  if (G.kind === 'set') {
    input = `<select class="tkp-bet" aria-label="Play type">${BET_TYPES[game].map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select>
      <input class="tkp-nums" inputmode="numeric" autocomplete="off" placeholder="your numbers, e.g. 3 17 20 32 34" aria-label="Your numbers">`;
  } else if (game === 'play_way') {
    input = `<input class="tkp-nums" inputmode="numeric" autocomplete="off" placeholder="number 1 to 36" aria-label="Your number">`;
  } else if (game === 'cash_pop') {
    input = `<input class="tkp-nums" inputmode="numeric" autocomplete="off" placeholder="number 1 to 15" aria-label="Your number">
      <input class="tkp-mult" inputmode="numeric" autocomplete="off" placeholder="printed x (5 to 250)" aria-label="Printed multiplier">`;
  } else {
    input = `<select class="tkp-bet" aria-label="Bet type">${BET_TYPES[game].map(([v, t]) => `<option value="${v}"${v === 'inline' ? '' : ''}>${esc(t)}</option>`).join('')}</select>
      <input class="tkp-nums" inputmode="numeric" autocomplete="off" placeholder="${G.pick} digits, e.g. ${game === 'cash4' ? '2076' : '606'}" aria-label="Your digits">`;
  }
  return `<div class="tkp" data-id="${id}">${input}
    <input class="tkp-amt" inputmode="decimal" autocomplete="off" placeholder="EC$ played" aria-label="Amount played">
    <button type="button" class="tkp-del" aria-label="Remove this play" title="Remove this play">&times;</button></div>`;
}

function readPlay(el, game) {
  const G = GAMES[game];
  const numsStr = el.querySelector('.tkp-nums')?.value || '';
  const amount = parseFloat(el.querySelector('.tkp-amt')?.value) || 0;
  const play = { nums: tkNums(numsStr, game), amount, multiX: TK.mx, numsStr: numsStr.trim() };
  const betEl = el.querySelector('.tkp-bet');
  if (betEl) play.bet = betEl.value;
  const multEl = el.querySelector('.tkp-mult');
  if (multEl) play.cashpopMult = parseInt(multEl.value, 10) || 0;
  return play;
}

function validPlay(play, game) {
  const G = GAMES[game];
  if (!play.amount || play.amount <= 0) return 'Enter the EC$ amount you played.';
  if (!play.nums.length) return 'Enter your numbers.';
  if (G.kind === 'positional') {
    if (game === 'play_way' || game === 'cash_pop') {
      if (play.nums.length !== 1) return 'Enter one number.';
      if (play.nums[0] < G.lo || play.nums[0] > G.hi) return `Number must be between ${G.lo} and ${G.hi}.`;
    } else if (play.nums.length !== G.pick) return `Enter exactly ${G.pick} digits.`;
    else if (play.nums.some(n => n < 0 || n > 9)) return 'Digits must be 0 to 9.';
  } else {
    if (play.nums.length < 3 || play.nums.length > 8) return 'Enter the numbers you selected.';
    if (play.nums.some(n => n < G.lo || n > G.hi)) return `Numbers must be between ${G.lo} and ${G.hi}.`;
    if (new Set(play.nums).size !== play.nums.length) return 'Each number must be different.';
  }
  return null;
}

function renderTicket() {
  const gSel = $('#tkGame');
  if (!gSel.dataset.ready) {
    gSel.innerHTML = GAME_ORDER.map(g => `<option value="${g}">${esc(GAMES[g].name)}</option>`).join('');
    gSel.value = TK.game;
    gSel.dataset.ready = '1';
    gSel.onchange = () => { TK.game = gSel.value; TK.drawKey = null; TK.mx = false; TK.mxBall = ''; $('#tkMx').checked = false; $('#tkDrawNo').value = ''; resetPlays(); fillDraws(); showDraw(); };
    $('#tkAdd').onclick = () => $('#tkPlays').insertAdjacentHTML('beforeend', tkPlayRow(TK.game));
    $('#tkPlays').onclick = (e) => { if (e.target.closest('.tkp-del')) e.target.closest('.tkp').remove(); };
    $('#tkDraw').onchange = () => { TK.drawKey = $('#tkDraw').value; $('#tkDrawNo').value = ''; showDraw(); };
    $('#tkDrawNo').oninput = () => { findByDrawNo($('#tkDrawNo').value); };
    $('#tkMx').onchange = () => { TK.mx = $('#tkMx').checked; syncMxBall(); };
    $('#tkMxBall').onchange = () => { TK.mxBall = $('#tkMxBall').value; };
    $('#tkForm').onsubmit = (e) => { e.preventDefault(); runTicket(); };
    $('#tkReset').onclick = () => setTimeout(() => { TK.drawKey = null; $('#tkDrawNo').value = ''; resetPlays(); fillDraws(); showDraw(); $('#tkOut').innerHTML = ''; }, 0);
  }
  pcInit();
  const start = () => { fillDraws(); if ($('#tkPlays').children.length === 0) resetPlays(); showDraw(); };
  ROWS ? start() : onHistory(() => setTimeout(start, 0));
}

function resetPlays() { $('#tkPlays').innerHTML = tkPlayRow(TK.game); }

function fillDraws() {
  const sel = $('#tkDraw');
  const list = drawsForGame(TK.game);
  if (!list.length) { sel.innerHTML = '<option>Loading draws...</option>'; return; }
  sel.innerHTML = list.map(d => {
    const when = `${shortDay(d.date).day} ${shortDay(d.date).date}` + (GAMES[d.game].kind === 'set' ? '' : ', ' + periodLabel(d.game, d.period));
    return `<option value="${esc(tkKey(d))}">${d.drawNo ? 'Draw ' + d.drawNo + ', ' : ''}${esc(when)}: ${esc(d.nums.join(' '))}</option>`;
  }).join('');
  if (!TK.drawKey || !findDraw(TK.drawKey)) TK.drawKey = sel.value;
  sel.value = TK.drawKey;
}

function findByDrawNo(v) {
  const no = parseInt(String(v).replace(/[^0-9]/g, ''), 10);
  if (!no) return;
  const d = drawsForGame(TK.game).find(x => x.drawNo === no);
  if (d) { TK.drawKey = tkKey(d); $('#tkDraw').value = TK.drawKey; showDraw(); }
}

function showDraw() {
  const box = $('#tkResult'), d = findDraw(TK.drawKey);
  if (!d) { box.hidden = true; $('#tkMxWrap').hidden = true; return; }
  const nums = d.game === 'pick3' || d.game === 'cash4' ? d.nums : d.nums.map(Number);
  box.hidden = false;
  box.innerHTML = `<div class="tk-result-in"><span class="lab">Result</span>
    <span class="balls">${balls(d.game, nums, 'sm')}${extraBalls(d)}</span>
    <span class="tk-when">${d.drawNo ? 'Draw ' + d.drawNo + ', ' : ''}${esc(longDate(d.date))}${GAMES[d.game].kind === 'set' ? '' : ', ' + esc(periodLabel(d.game, d.period))}</span></div>`;
  // Multi-X option only for the games that have it
  const mxGame = ['play_way', 'pick3', 'cash4'].includes(d.game);
  $('#tkMxWrap').hidden = !mxGame;
  if (mxGame) { TK.mx = $('#tkMx').checked; syncMxBall(); }
}

function syncMxBall() {
  const d = findDraw(TK.drawKey);
  const known = d && d.mx ? d.mx : null;
  const wrap = $('#tkMxBallWrap');
  if (!TK.mx) { wrap.hidden = true; return; }
  wrap.hidden = false;
  if (known) { $('#tkMxBall').value = ['FP', '3X', '5X', '7X', '10X'].includes(known) ? known : ''; $('#tkMxBall').disabled = true; TK.mxBall = known; }
  else { if ($('#tkMxBall').disabled) { $('#tkMxBall').value = ''; } $('#tkMxBall').disabled = false; TK.mxBall = $('#tkMxBall').value; }
}

function runTicket() {
  const out = $('#tkOut'), game = TK.game, G = GAMES[game], d = findDraw(TK.drawKey);
  if (!d) { out.innerHTML = `<p class="tk-msg">Pick the draw your ticket was for first.</p>`; return; }
  const rows = [...$('#tkPlays').children];
  const results = [], problems = [];
  const mxBall = (TK.mx && ['play_way', 'pick3', 'cash4'].includes(game)) ? (d.mx || TK.mxBall || '') : '';
  rows.forEach((el, i) => {
    const play = readPlay(el, game);
    if (!play.numsStr && !play.amount) return; // skip a blank row
    const err = validPlay(play, game);
    if (err) { problems.push(`Play ${i + 1}: ${err}`); return; }
    results.push({ play, ...payoutPlay(game, play, d, mxBall) });
  });
  if (!results.length && !problems.length) { out.innerHTML = `<p class="tk-msg">Add at least one play.</p>`; return; }

  let total = 0, freeTotal = 0, anyUnknown = false, anyNeed = false;
  const cards = results.map((res, i) => {
    const won = res.cash > 0 || res.hasUnknown || res.freeTickets;
    total += res.cash; freeTotal += res.freeTickets;
    if (res.hasUnknown) anyUnknown = true;
    if (res.needInfo) anyNeed = true;
    const p = res.play;
    const played = `${esc(p.numsStr)}${p.bet && BET_TYPES[game] ? ', ' + (BET_TYPES[game].find(b => b[0] === p.bet)?.[1] || p.bet) : ''}${p.amount ? ', ' + ec(p.amount) : ''}`;
    const winLines = res.wins.filter(w => w.cash !== 0).map(w => `<li>${esc(w.label)}${w.cash != null ? ` <b>${esc(ec(w.cash))}</b>` : ''}</li>`).join('')
      || '<li class="tk-nowin">No win on this play</li>';
    const noteHtml = res.needInfo ? `<p class="tk-need">${esc(res.needInfo)}</p>` : '';
    return `<div class="tk-card ${won ? 'win' : ''}">
      <div class="tk-card-top"><b>Play ${i + 1}</b><span>${played}</span></div>
      <ul class="tk-wins">${winLines}</ul>
      ${res.freeTickets ? `<p class="tk-free">+ ${res.freeTickets} free ticket</p>` : ''}
      ${noteHtml}
      ${res.notes.length ? `<p class="tk-note2">${res.notes.map(esc).join(' ')}</p>` : ''}</div>`;
  }).join('');

  const head = `<div class="tk-total ${total > 0 || freeTotal || anyUnknown ? 'win' : ''}">
    <span>${total > 0 ? `You won <b>${esc(ec(total))}</b> in cash` : (anyUnknown ? 'You have a winning play' : 'No cash win on this ticket')}</span>
    ${freeTotal ? `<span class="tk-total-free">plus ${freeTotal} free ticket${freeTotal > 1 ? 's' : ''}</span>` : ''}</div>`;
  const notes = [];
  if (anyUnknown) notes.push('Some prizes (jackpots, and Lotto three or four number wins) are set by the NLA, so no cash figure is shown for them.');
  if (anyNeed) notes.push('Fill in the missing detail above to finish the total.');
  out.innerHTML = head + cards +
    (notes.length ? `<p class="tk-note2" style="margin-top:10px">${notes.map(esc).join(' ')}</p>` : '') +
    (problems.length ? `<div class="tk-msg">${problems.map(esc).join('<br>')}</div>` : '');
  track('ticket_check', { game, plays: results.length, won: total > 0 });
}

/* ---- "What could I win?" prize / stake calculator (fixed-odds games) ---- */
// [label, prize per EC$1]. Cash Pop's prize is the multiplier printed on the ticket.
const PAYOUT_OPTIONS = {
  play_way: [['Play Way, your number drawn', 24]],
  pick3: [['In-Line, exact order', 550], ['Mix, 3 different digits (6-Way)', 90], ['Mix, a pair (3-Way)', 180], ['Front, Split or Back Pair', 55]],
  cash4: [['In-Line, exact order', 5000], ['First 3 or Last 3', 500], ['Mix, 4 different digits (24-Way)', 200], ['Mix, one pair (12-Way)', 400], ['Mix, two pairs (6-Way)', 800], ['Mix, three the same (4-Way)', 1200]],
  cash_pop: [['Cash Pop, your number drawn', 0]],
};
const PC_GAMES = ['play_way', 'pick3', 'cash4', 'cash_pop'];
const MAX_PLAY = 10; // EC$ most games take per play line

function pcInit() {
  const g = $('#pcGame');
  if (g.dataset.ready) return;
  g.dataset.ready = '1';
  g.innerHTML = PC_GAMES.map(k => `<option value="${k}">${esc(GAMES[k].name)}</option>`).join('');
  g.value = 'cash4';
  const fillTypes = () => {
    const game = g.value, mx = ['play_way', 'pick3', 'cash4'].includes(game);
    $('#pcType').innerHTML = PAYOUT_OPTIONS[game].map(([t, per]) => `<option value="${per}">${esc(t)}</option>`).join('');
    $('#pcMultWrap').hidden = game !== 'cash_pop';
    $('#pcMxWrap').hidden = !mx;
    $('#pcType').closest('.field').hidden = game === 'cash_pop';
    pcCompute();
  };
  g.onchange = fillTypes;
  ['#pcType', '#pcMult', '#pcMx', '#pcStake', '#pcTarget'].forEach(sel => {
    const el = $(sel); if (el) { el.oninput = pcCompute; el.onchange = pcCompute; }
  });
  fillTypes();
}

function pcCompute() {
  const game = $('#pcGame').value, out = $('#pcOut'), note = $('#pcNote');
  const per = game === 'cash_pop' ? (parseFloat($('#pcMult').value) || 0) : Number($('#pcType').value);
  const mxMult = ['play_way', 'pick3', 'cash4'].includes(game) ? (parseInt($('#pcMx').value, 10) || 1) : 1;
  const perEff = per * mxMult;
  const stake = parseFloat($('#pcStake').value);
  const target = parseFloat($('#pcTarget').value);
  const mxTxt = mxMult > 1 ? ` (with Multi-X ${mxMult}X)` : '';
  const lines = [];
  if (game === 'cash_pop' && !per) { out.innerHTML = '<p>Enter the multiplier printed on your Cash Pop ticket (5 to 250).</p>'; note.textContent = ''; return; }
  if (stake > 0) lines.push(`An EC$${(+stake).toLocaleString()} play would win <b>${ec(stake * perEff)}</b> if it hits${mxTxt}.`);
  if (target > 0) {
    const need = Math.ceil(target / perEff);
    lines.push(`To win EC$${(+target).toLocaleString()}, play <b>EC$${need.toLocaleString()}</b>${mxTxt}, which wins ${ec(need * perEff)}.`);
    if (need > MAX_PLAY) lines.push(`The most you can play on one line is EC$${MAX_PLAY}. To reach that prize, add Multi-X, or split it over more than one play.`);
  }
  out.innerHTML = lines.length ? lines.map(l => `<p>${l}</p>`).join('') : '<p>Type an amount in one of the boxes above.</p>';
  note.textContent = (game === 'cash4' || game === 'pick3')
    ? 'A Mix prize depends on your digits: fewer ways to come means a bigger prize. Pick the one that matches your number.' : '';
}

/* ============================================================== downloads */
$('#dlGame').innerHTML += GAME_ORDER.map(g => `<option value="${g}">${esc(GAMES[g].name)}</option>`).join('');
$('#yearLinks').innerHTML = (() => {
  const ys = []; for (let y = 2018; y <= Number(today().slice(0, 4)); y++) ys.push(y);
  return ys.map(y => `<a class="btn plain sm" href="/api/archive?format=csv&from=${y}-01-01&to=${y}-12-31">${y}</a>`).join('') +
    '<a class="btn harbour sm" href="/api/archive?format=csv">All years</a>';
})();
$('#dlBtn').onclick = async () => {
  const btn = $('#dlBtn');
  const g = $('#dlGame').value, from = $('#dlFrom').value, to = $('#dlTo').value, fmt = $('#dlFmt').value;
  const qs = new URLSearchParams({ format: fmt }); if (g) qs.set('game', g); if (from) qs.set('from', from); if (to) qs.set('to', to);
  track('download', { game: g || null });
  if (IN_APP && window.SILNative) {   // the app hands file downloads to the phone's browser
    window.SILNative.openExternal(`${location.origin}/api/archive?${qs}`);
    return;
  }
  btn.disabled = true; btn.textContent = 'Preparing';
  try {
    const res = await fetch(`/api/archive?${qs}`);
    if (!res.ok) throw new Error();
    const n = res.headers.get('x-row-count');
    $('#dlCount').textContent = n ? `${Number(n).toLocaleString()} draws matched.` : '';
    saveBlob(await res.blob(), `results.${fmt}`);
  } catch {
    const raw = await (await fetch('/data/nla-results-all.json')).json();
    const H = ['draw_date','draw_time','game','game_name','draw_period','draw_number','winning_numbers','play_way_symbol','free_ticket_letter','multiplier','jackpot'];
    const out = raw.filter(r => (!g || r[2] === g) && (!from || r[0] >= from) && (!to || r[0] <= to));
    $('#dlCount').textContent = `${out.length.toLocaleString()} draws matched (from the saved archive, which may be a few weeks behind).`;
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    saveBlob(fmt === 'json' ? new Blob([JSON.stringify(out.map(r => Object.fromEntries(H.map((h, i) => [h, r[i]]))), null, 2)], { type: 'application/json' })
      : new Blob(['﻿' + [H.map(q).join(',')].concat(out.map(r => r.map(q).join(','))).join('\r\n')], { type: 'text/csv' }), `results.${fmt}`);
  } finally { btn.disabled = false; btn.textContent = 'Download'; }
};
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ============================================================ header/me */
onAuth((user, profile) => {
  const b = $('#meBtn');
  if (user) {
    const n = (profile?.display_name || user.email || '?').trim();
    b.innerHTML = `<span class="avatar" aria-hidden="true">${esc(n[0].toUpperCase())}</span>My alerts`;
  } else b.textContent = appDb ? 'Sign in' : 'Alerts';
});
// Android app download links: everywhere except inside the app itself
if (!IN_APP) $$('.apk-link').forEach(a => { a.href = APK_URL; a.addEventListener('click', () => track('download')); });

/* ================================================================ live */
async function refreshToday(notify = false) {
  try {
    const rows = await loadDay(today());
    const known = new Set(RECENT.map(r => `${r.draw_date}|${r.game}|${r.period || ''}`));
    const fresh = rows.filter(r => !known.has(`${r.draw_date}|${r.game}|${r.period || ''}`));
    if (fresh.length) {
      RECENT = [...fresh, ...RECENT];
      if (notify) {
        const f = fresh[0];
        toast(`New result: ${GAMES[f.game].name} ${periodLabel(f.game, f.period || '').toLowerCase()}, ${String(f.numbers).split(',').join(' ')}`, 6000);
        latestGame = f.game;
      }
      renderLatest(notify); renderJackpots();
      if (addLiveRows(rows)) computeWeek();
      if (currentView === 'results' && resultsDate === today()) renderDay(rows, today());
    }
  } catch {}
}

/* ================================================================ boot */
async function boot() {
  route();
  renderNext(); tick(); setInterval(tick, 1000);
  SETTINGS = await getSettings();
  mountAnnouncement();
  initAuth();

  try { RECENT = await loadRecent(8); } catch { RECENT = []; }
  renderLatest(); renderJackpots();

  loadHistory().then(rows => {
    ROWS = rows;
    computeWeek();
    if (currentView === 'stats') renderStats();
  });
  onHistory(rows => { ROWS = rows; });

  setInterval(() => { if (!document.hidden) refreshToday(true); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshToday(true); });
  if (IN_APP) track('app_open', { once: true });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
boot();
