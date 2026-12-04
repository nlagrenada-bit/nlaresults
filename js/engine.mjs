// js/engine.mjs
//
// Prediction engine shared by the website (browser), the scheduled trainer
// (netlify/functions/train-predictions.mjs) and the admin accuracy report.
// Pure functions only: no DOM, no network.
//
// Every draw slot (game + date + draw period) gets its own prediction from an
// ensemble of five statistical models, trained on the full draw history up to
// the most recent published result. Each model is scaled 0..1 before it is
// weighted, so every model has a real say:
//
//   1. Frequency      Bayesian (Dirichlet-smoothed) long-run frequency, blended
//                     across all draws, the same draw period, and the same weekday
//   2. Markov chain   k-step transition from the last drawn value, plus the
//                     day-to-day chain of the same draw period
//                     (co-occurrence transitions for Lotto and Super 6)
//   3. Mean reversion how far each value is past its expected gap ("overdue"),
//                     overall and within the same draw period
//   4. Recency        exponentially weighted moving average, overall and per period
//   5. Monte Carlo    seeded bootstrap: resample recent draws hundreds of times and
//                     count how often each value comes out on top
//
// The final pick is drawn in proportion to the ensemble scores (probability
// matching, see TUNE) rather than always taking the top score. Tests on every
// game's history show fair, memoryless draws, so a fixed top pick only locked in
// noise and repeated day after day; drawn picks follow the models and still move.
//
// Draws of the same game on the same day never repeat a prediction (Pick 3 and
// Cash 4 never repeat it as a Mix either), so each draw covers different numbers.
//
// Lottery draws are independent random events. The ensemble describes patterns
// in past data; it cannot change the odds of any future draw. backtest() exists
// so that claim can be checked against real results rather than taken on trust.

export const MODEL_VERSION = 'ensemble-4.0';

const MON_SAT = [1, 2, 3, 4, 5, 6];
const DAILY = ['mid_morning', 'midday', 'mid_afternoon', 'evening'];
const POPS = ['kick_off', 'lunch', 'mid_rush', 'after_work', 'prime_time'];

/** Game rules and draw schedule. Days use JS numbering: 1 = Monday ... 6 = Saturday. */
export const GAMES = {
  play_way: { name: 'Play Way',     short: 'Play Way', kind: 'positional', lo: 1, hi: 36, pick: 1, days: MON_SAT, periods: DAILY, odds: 36 },
  pick3:    { name: 'Daily Pick 3', short: 'Pick 3',   kind: 'positional', lo: 0, hi: 9,  pick: 3, days: MON_SAT, periods: DAILY, odds: 1000 },
  cash4:    { name: 'Daily Cash 4', short: 'Cash 4',   kind: 'positional', lo: 0, hi: 9,  pick: 4, days: MON_SAT, periods: DAILY, odds: 10000 },
  cash_pop: { name: 'Cash Pop',     short: 'Cash Pop', kind: 'positional', lo: 1, hi: 15, pick: 1, days: MON_SAT, periods: POPS,  odds: 15 },
  lotto:    { name: 'Lotto',        short: 'Lotto',    kind: 'set',        lo: 1, hi: 34, pick: 5, days: [1, 3, 5], periods: [''], odds: 278256 },
  super6:   { name: 'Super 6',      short: 'Super 6',  kind: 'set',        lo: 1, hi: 28, pick: 6, days: [2, 5],    periods: [''], odds: 376740 },
};
export const GAME_ORDER = ['play_way', 'pick3', 'cash4', 'cash_pop', 'lotto', 'super6'];

/** Draw periods: display label and Grenada local draw time (UTC-4 all year). */
export const PERIODS = {
  mid_morning:   { label: 'Mid-Morning',   time: '09:45' },
  midday:        { label: 'Midday',        time: '12:45' },
  mid_afternoon: { label: 'Mid-Afternoon', time: '16:45' },
  evening:       { label: 'Evening',       time: '19:45' },
  kick_off:      { label: 'Morning Pop',   time: '08:45' },
  lunch:         { label: 'Midday Pop',    time: '11:45' },
  mid_rush:      { label: 'Afternoon Pop', time: '14:45' },
  after_work:    { label: 'Evening Pop',   time: '17:45' },
  prime_time:    { label: 'Night Pop',     time: '20:45' },
  '':            { label: 'Main draw',     time: '19:45' },
};

// The bundled CSV/JSON archive stores display labels, the live database stores keys.
const LABEL_TO_KEY = {
  daily:    { 'Mid-Morning': 'mid_morning', 'Midday': 'midday', 'Mid-Afternoon': 'mid_afternoon', 'Evening': 'evening' },
  cash_pop: { 'Morning': 'kick_off', 'Midday': 'lunch', 'Afternoon': 'mid_rush', 'Evening': 'after_work', 'Night': 'prime_time' },
};

/* ------------------------------------------------------------------ time */

/** Today's date in Grenada (UTC-4, no daylight saving). */
export function gdToday(now = Date.now()) {
  return new Date(now - 4 * 3600e3).toISOString().slice(0, 10);
}
/** Epoch milliseconds of a draw slot. */
export function slotTime(date, period) {
  return Date.parse(`${date}T${(PERIODS[period] || PERIODS['']).time}:00-04:00`);
}
export function dayOfWeek(date) {
  return new Date(date + 'T12:00:00Z').getUTCDay();
}
function addDays(date, n) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------- data prep */

/**
 * Normalise a row from either source into { date, game, period, drawNo, nums }.
 *  - bundled archive: [date, time, game, game_name, period_label, draw_no, numbers, ...]
 *  - live public_archive / public_results: { draw_date, game, period, draw_number, numbers }
 */
export function normalizeRow(r) {
  let date, game, period, drawNo, numbers, mx = null, ft = null;
  if (Array.isArray(r)) {
    [date, , game, , period, drawNo, numbers] = r;
    ft = r[8] || null; mx = r[9] || null;
    const map = game === 'cash_pop' ? LABEL_TO_KEY.cash_pop : LABEL_TO_KEY.daily;
    period = GAMES[game]?.kind === 'set' ? '' : (map[period] ?? '');
  } else {
    date = r.draw_date; game = r.game; period = r.period || '';
    drawNo = r.draw_number; numbers = r.numbers;
    mx = r.multiplier || null; ft = r.free_ticket_letter || null;
  }
  if (!GAMES[game] || !date || numbers == null) return null;
  const nums = String(numbers).split(',').map(s => s.trim()).filter(s => s !== '').map(Number);
  if (!nums.length || nums.some(n => !Number.isFinite(n))) return null;
  const d = { date, game, period, drawNo: drawNo ? Number(drawNo) : null, nums };
  if (mx) d.mx = String(mx).trim().toUpperCase();          // Multi-X result: FP, 2X, 3X, 5X, 7X, 10X
  if (ft) d.ft = String(ft).trim().toUpperCase().charAt(0); // Lotto / Super 6 free ticket letter
  return d;
}

export const drawKey = (d) => `${d.date}|${d.game}|${d.period}`;

/** Merge sources, drop duplicates (later sources win), sort chronologically. */
export function mergeRows(...sources) {
  const map = new Map();
  for (const src of sources) for (const raw of src) {
    const d = raw && raw.nums ? raw : normalizeRow(raw);
    if (!d) continue;
    const k = drawKey(d), prev = map.get(k);
    // a later source wins, but never loses the Multi-X / free ticket a fuller source had
    map.set(k, prev ? { ...d, mx: d.mx ?? prev.mx, ft: d.ft ?? prev.ft } : d);
  }
  return [...map.values()].sort((a, b) =>
    a.date === b.date ? slotTime(a.date, a.period) - slotTime(b.date, b.period) : a.date < b.date ? -1 : 1);
}

/** Split merged rows into a chronological history per game. */
export function historyByGame(rows) {
  const out = Object.fromEntries(GAME_ORDER.map(g => [g, []]));
  for (const d of rows) out[d.game]?.push(d);
  return out;
}

/* --------------------------------------------------------------- helpers */

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sum = (a) => a.reduce((s, v) => s + v, 0);
const normalize = (a) => { const t = sum(a); return t > 0 ? a.map(v => v / t) : a.map(() => 1 / a.length); };
const scaleMax = (a) => { const m = Math.max(...a); return m > 0 ? a.map(v => v / m) : a.map(() => 0); };

function dirichlet(values, K, lo, alpha = 1) {
  const c = new Array(K).fill(alpha);
  for (const v of values) { const i = v - lo; if (i >= 0 && i < K) c[i]++; }
  return normalize(c);
}
function ewma(values, K, lo, decay = 0.97, window = 400) {
  const w = new Array(K).fill(0);
  const start = Math.max(0, values.length - window);
  for (let i = values.length - 1, age = 0; i >= start; i--, age++) {
    const idx = values[i] - lo;
    if (idx >= 0 && idx < K) w[idx] += Math.pow(decay, age);
  }
  return normalize(w.map(v => v + 1e-9));
}
function overdue(values, K, lo, expectedGap) {
  const last = new Array(K).fill(-1);
  values.forEach((v, i) => { const idx = v - lo; if (idx >= 0 && idx < K) last[idx] = i; });
  return last.map(li => {
    const gap = li < 0 ? values.length : values.length - 1 - li;
    return Math.min(gap / expectedGap, 3) / 3;
  });
}
/** k-step Markov prediction from the last value, using a Laplace-smoothed transition matrix. */
function markov(values, K, lo, steps) {
  if (values.length < 2) return new Array(K).fill(1 / K);
  const T = Array.from({ length: K }, () => new Array(K).fill(1));
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1] - lo, b = values[i] - lo;
    if (a >= 0 && a < K && b >= 0 && b < K) T[a][b]++;
  }
  const P = T.map(normalize);
  let v = new Array(K).fill(0);
  v[values[values.length - 1] - lo] = 1;
  for (let s = 0; s < Math.max(1, steps); s++) {
    const nv = new Array(K).fill(0);
    for (let i = 0; i < K; i++) if (v[i]) for (let j = 0; j < K; j++) nv[j] += v[i] * P[i][j];
    v = nv;
  }
  return v;
}

// Ensemble weights. Every model is min-max scaled to 0..1 before weighting, so a
// weight is that model's real share of the decision. (Version 2 divided by the max
// only, which left Frequency, Markov and Monte Carlo nearly flat and let the
// overdue model decide almost every pick.)
const W = { freq: 0.22, markov: 0.18, overdue: 0.20, recency: 0.20, monte: 0.20 };
const MODEL_KEYS = ['freq', 'markov', 'overdue', 'recency', 'monte'];

const minMax = (a) => {
  let lo = Infinity, hi = -Infinity;
  for (const v of a) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const r = hi - lo;
  return r > 1e-12 ? a.map(v => (v - lo) / r) : a.map(() => 0.5);
};
const mix = (a, b, wa) => a.map((v, i) => wa * v + (1 - wa) * b[i]);

/** Combine model outputs into final scores 0..1. */
function ensemble(models) {
  const s = Object.fromEntries(MODEL_KEYS.map(k => [k, minMax(models[k])]));
  return s.freq.map((_, i) => MODEL_KEYS.reduce((t, k) => t + W[k] * s[k][i], 0));
}

function rankIdx(scores) {
  return scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(x => x[1]);
}

/**
 * Probability matching. Statistical tests on every game's history (2018 to 2026) show
 * fair, memoryless draws: no model beats chance. Always taking the single top-scoring
 * number therefore just locks in noise, and the same picks came back day after day.
 * Instead each number is drawn in proportion to exp(score / T): numbers the models
 * favour are picked more often, but picks move with every new result. The draw is
 * seeded by the slot and the latest result, so every visitor sees the same numbers.
 */
export const TUNE = { T: 0.12 };
const softWeights = (scores) => { const m = Math.max(...scores); return scores.map(v => Math.exp((v - m) / TUNE.T)); };
function drawIndex(w, rand) {
  let t = rand() * sum(w);
  for (let i = 0; i < w.length; i++) { t -= w[i]; if (t <= 0) return i; }
  return w.length - 1;
}
/** Draw k distinct indices with probability proportional to weights (Gumbel top-k). */
function drawDistinct(scores, k, rand) {
  return scores.map((v, i) => [v / TUNE.T - Math.log(-Math.log(Math.max(rand(), 1e-12))), i])
    .sort((a, b) => b[0] - a[0]).slice(0, k).map(x => x[1]);
}

/**
 * Monte Carlo (bootstrap). Resample the recent draws with replacement many times
 * and count how often each value comes out on top. A value that leads in almost
 * every resample has a robust edge; one that leads only sometimes is noise.
 * Seeded per draw slot, so each slot gets its own simulation.
 */
function bootstrapLeader(values, K, lo, rand, reps = 400, window = 240) {
  const v = values.slice(-window), n = v.length;
  if (n < 10) return new Array(K).fill(1 / K);
  const wins = new Array(K).fill(0), c = new Array(K);
  for (let r = 0; r < reps; r++) {
    c.fill(0);
    for (let i = 0; i < n; i++) { const x = v[(rand() * n) | 0] - lo; if (x >= 0 && x < K) c[x]++; }
    let best = 0, ties = 1;
    for (let j = 1; j < K; j++) {
      if (c[j] > c[best]) { best = j; ties = 1; }
      else if (c[j] === c[best] && rand() < 1 / ++ties) best = j;
    }
    wins[best]++;
  }
  return normalize(wins.map(w => w + 0.5));
}
function bootstrapSet(sets, K, lo, pick, rand, reps = 300, window = 150) {
  const v = sets.slice(-window), n = v.length;
  if (n < 10) return new Array(K).fill(1 / K);
  const wins = new Array(K).fill(0), c = new Array(K);
  for (let r = 0; r < reps; r++) {
    c.fill(0);
    for (let i = 0; i < n; i++) for (const x of v[(rand() * n) | 0]) { const j = x - lo; if (j >= 0 && j < K) c[j]++; }
    const top = c.map((x, j) => [x + rand() * 0.5, j]).sort((a, b) => b[0] - a[0]).slice(0, pick);
    for (const [, j] of top) wins[j]++;
  }
  return normalize(wins.map(w => w + 0.5));
}

/** Draw days of `game` after `fromDate` up to and including `toDate` (steps for a one-period chain). */
function daysAhead(game, fromDate, toDate) {
  const G = GAMES[game];
  let d = addDays(fromDate, 1), n = 0, guard = 0;
  while (d <= toDate && guard++ < 60) { if (G.days.includes(dayOfWeek(d))) n++; d = addDays(d, 1); }
  return Math.max(1, n);
}

/* ------------------------------------------------------------ prediction */

/**
 * Predict one draw slot.
 * @param {Array} history   chronological draws of THIS game, all before the slot
 * @param {string} game
 * @param {string} date     YYYY-MM-DD of the slot
 * @param {string} period   draw period key ('' for Lotto / Super 6)
 * @param {Array<number[]>} avoid  predictions already given to earlier draws of this
 *                          game on the same day. The slot will not repeat any of them
 *                          (for Pick 3 and Cash 4 not even as a Mix), so a player who
 *                          follows every draw of the day covers different numbers.
 * @returns {{numbers:number[], alternates:number[], score:number, perPosition?:Array, models:object}|null}
 */
export function predictSlot(history, game, date, period, avoid = []) {
  const G = GAMES[game];
  if (!G || history.length < 30) return null;
  const K = G.hi - G.lo + 1;
  const dow = dayOfWeek(date);
  const last = history[history.length - 1];
  const seed = hashString(`${MODEL_VERSION}|${game}|${date}|${period}|${drawKey(last)}`);
  const rand = mulberry32(seed);

  const samePeriod = history.filter(d => d.period === period);
  const sameDay = history.filter(d => dayOfWeek(d.date) === dow);
  // Draws of this game between the latest known result and this slot.
  const steps = stepsAhead(game, last, date, period);

  if (G.kind === 'positional') {
    const lastPer = samePeriod[samePeriod.length - 1];
    const stepsPer = lastPer ? daysAhead(game, lastPer.date, date) : 1;
    const ranked = [], scoreArr = [], modelTops = MODEL_KEYS.map(() => []);
    for (let p = 0; p < G.pick; p++) {
      const all = history.map(d => d.nums[p]).filter(v => v != null);
      const per = samePeriod.map(d => d.nums[p]).filter(v => v != null);
      const day = sameDay.map(d => d.nums[p]).filter(v => v != null);
      const hasPer = per.length >= 30;

      // 1. Frequency: all draws, this draw period, this weekday
      // last ~5 months overall, ~5 months of this draw time and of this weekday
      const fA = dirichlet(all.slice(-600), K, G.lo), fP = dirichlet(per.slice(-150), K, G.lo), fD = dirichlet(day.slice(-150), K, G.lo);
      const freq = fA.map((v, i) => (hasPer ? 0.5 : 0.85) * v + (hasPer ? 0.35 : 0) * fP[i] + 0.15 * fD[i]);
      // 2. Markov: k-step chain over every draw, plus the day-to-day chain of this draw period
      const markovAll = markov(all, K, G.lo, steps);
      const mk = hasPer ? mix(markovAll, markov(per, K, G.lo, stepsPer), 0.5) : markovAll;
      // 3. Mean reversion: gap since each value last appeared, overall and in this draw period
      const odAll = overdue(all, K, G.lo, K);
      const od = hasPer ? mix(odAll, overdue(per, K, G.lo, K), 0.5) : odAll;
      // 4. Recency: EWMA over every draw and over this draw period (similar horizon in days)
      const rAll = ewma(all, K, G.lo, 0.93, 150);
      const recency = hasPer ? mix(rAll, ewma(per, K, G.lo, 0.8, 40), 0.5) : rAll;
      // 5. Monte Carlo: bootstrap leader of this draw period's recent results
      const monte = bootstrapLeader(hasPer ? per : all, K, G.lo, rand, 400, 120);

      const models = { freq, markov: mk, overdue: od, recency, monte };
      MODEL_KEYS.forEach((k, j) => modelTops[j].push(rankIdx(models[k])[0] + G.lo));
      const s = ensemble(models);
      ranked.push(rankIdx(s));
      scoreArr.push(s);
    }

    // Draw the combination in proportion to the scores, never repeating an earlier draw today.
    const pick = samplePositional(G, ranked, scoreArr, avoid, rand);
    const alternates = [];
    pick.forEach((idx, p) => {
      const alt = ranked[p].filter(i => i !== idx).slice(0, 2);
      alternates.push(...alt.map(i => i + G.lo));
    });
    const posScores = pick.map((idx, p) => scoreArr[p][idx]);
    return {
      numbers: pick.map(i => i + G.lo),
      alternates,
      score: Math.round(100 * sum(posScores) / posScores.length),
      perPosition: ranked.map((order, p) => order.slice(0, 3).map(i => ({ n: i + G.lo, s: +scoreArr[p][i].toFixed(3) }))),
      models: Object.fromEntries(MODEL_KEYS.map((k, j) => [k, modelTops[j]])),
    };
  }

  // set games (Lotto, Super 6): choose G.pick distinct numbers
  const allSets = history.map(d => d.nums);
  const flat = allSets.slice(-150).flat();
  const daySets = sameDay.slice(-60).map(d => d.nums).flat();
  const fA = dirichlet(flat, K, G.lo), fD = dirichlet(daySets, K, G.lo);
  const freq = fA.map((v, i) => 0.8 * v + 0.2 * fD[i]);

  // recency: EWMA of presence
  const rec = new Array(K).fill(1e-9);
  for (let i = allSets.length - 1, age = 0; i >= Math.max(0, allSets.length - 150); i--, age++)
    for (const n of allSets[i]) { const j = n - G.lo; if (j >= 0 && j < K) rec[j] += Math.pow(0.93, age); }
  const recency = normalize(rec);

  // Markov: numbers that historically follow the numbers in the latest draw
  const C = Array.from({ length: K }, () => new Array(K).fill(1));
  for (let i = 1; i < allSets.length; i++)
    for (const a of allSets[i - 1]) for (const b of allSets[i]) {
      const ai = a - G.lo, bi = b - G.lo;
      if (ai >= 0 && ai < K && bi >= 0 && bi < K) C[ai][bi]++;
    }
  const mk = new Array(K).fill(0);
  for (const a of last.nums) { const ai = a - G.lo; if (ai < 0 || ai >= K) continue; normalize(C[ai]).forEach((v, j) => mk[j] += v); }
  const markovP = normalize(mk);

  // overdue: gap in draws since each number last appeared vs expected gap K / pick
  const lastSeen = new Array(K).fill(-1);
  allSets.forEach((set, i) => set.forEach(n => { const j = n - G.lo; if (j >= 0 && j < K) lastSeen[j] = i; }));
  const od = lastSeen.map(li => Math.min((li < 0 ? allSets.length : allSets.length - 1 - li) / (K / G.pick), 3) / 3);

  // Monte Carlo: bootstrap of the recent draws, how often each number makes the top G.pick
  const monte = bootstrapSet(allSets, K, G.lo, G.pick, rand, 300, 100);

  const models = { freq, markov: markovP, overdue: od, recency, monte };
  const s = ensemble(models);
  const order = rankIdx(s);
  // Probability matching: draw G.pick distinct numbers in proportion to their scores
  const key = (a) => a.slice().sort((x, y) => x - y).join(',');
  const avoidKeys = new Set(avoid.map(key));
  let chosen = drawDistinct(s, G.pick, rand);
  for (let t = 0; t < 30 && avoidKeys.has(key(chosen.map(i => i + G.lo))); t++) chosen = drawDistinct(s, G.pick, rand);
  const chosenSet = new Set(chosen);
  return {
    numbers: chosen.map(i => i + G.lo).sort((a, b) => a - b),
    alternates: order.filter(i => !chosenSet.has(i)).slice(0, 3).map(i => i + G.lo),
    score: Math.round(100 * sum(chosen.map(i => s[i])) / G.pick),
    models: Object.fromEntries(MODEL_KEYS.map(k => [k, rankIdx(models[k]).slice(0, G.pick).map(i => i + G.lo).sort((a, b) => a - b)])),
  };
}

/**
 * Draw one value per position in proportion to exp(score / T). Single-number games skip
 * numbers already given today; Pick 3 and Cash 4 skip any combination given earlier
 * today in any order (so Mix bets differ too). Falls back to the best unused combination.
 */
function samplePositional(G, ranked, scoreArr, avoid, rand) {
  const w = scoreArr.map(softWeights);
  const keyOf = (idx) => G.pick === 1 ? String(idx[0] + G.lo) : idx.map(i => i + G.lo).sort((a, b) => a - b).join(',');
  const used = new Set(avoid.map(a => G.pick === 1 ? String(a[0]) : a.slice().sort((x, y) => x - y).join(',')));
  for (let t = 0; t < 60; t++) {
    const idx = w.map(wp => drawIndex(wp, rand));
    if (!used.has(keyOf(idx))) return idx;
  }
  return choosePositional(G, ranked, scoreArr, avoid);
}

/**
 * Best-scoring combination of per-position values that is not in `avoid`.
 * Single-number games skip numbers already given today. Pick 3 and Cash 4 skip any
 * combination that matches an earlier one in any order (so Mix bets differ too).
 */
function choosePositional(G, ranked, scoreArr, avoid) {
  const top = ranked.map(o => o[0]);
  if (!avoid.length) return top;
  if (G.pick === 1) {
    const used = new Set(avoid.map(a => a[0] - G.lo));
    return [ranked[0].find(i => !used.has(i)) ?? ranked[0][0]];
  }
  const key = (idx) => idx.map(i => i + G.lo).sort((a, b) => a - b).join(',');
  const used = new Set(avoid.map(a => a.slice().sort((x, y) => x - y).join(',')));
  // Search the top 4 values per position (4^4 = 256 combinations at most) by total score.
  const depth = 4;
  let best = null, bestScore = -Infinity;
  const walk = (p, idx, tot) => {
    if (p === G.pick) { if (tot > bestScore && !used.has(key(idx))) { best = idx.slice(); bestScore = tot; } return; }
    for (const i of ranked[p].slice(0, depth)) { idx.push(i); walk(p + 1, idx, tot + scoreArr[p][i]); idx.pop(); }
  };
  walk(0, [], 0);
  return best || top;
}

/** Count scheduled draws of `game` after the `last` result up to and including the slot. */
function stepsAhead(game, last, date, period) {
  const G = GAMES[game];
  const target = slotTime(date, period);
  let d = last.date, steps = 0, guard = 0;
  while (d <= date && guard++ < 60) {
    if (G.days.includes(dayOfWeek(d)))
      for (const p of G.periods) {
        const t = slotTime(d, p);
        if (t > slotTime(last.date, last.period) && t <= target) steps++;
      }
    d = addDays(d, 1);
  }
  return Math.max(1, steps);
}

/* -------------------------------------------------------- slot schedule */

/**
 * The next `days` draw days (Monday to Saturday, rolling from today), each with
 * every scheduled draw of every game, in draw-time order.
 */
export function upcomingDays(fromDate = gdToday(), days = 6) {
  const out = [];
  let d = fromDate, guard = 0;
  while (out.length < days && guard++ < 14) {
    const dow = dayOfWeek(d);
    if (dow >= 1 && dow <= 6) {
      const slots = [];
      for (const g of GAME_ORDER) {
        const G = GAMES[g];
        if (!G.days.includes(dow)) continue;
        for (const p of G.periods) slots.push({ game: g, date: d, period: p, at: slotTime(d, p) });
      }
      slots.sort((a, b) => a.at - b.at || GAME_ORDER.indexOf(a.game) - GAME_ORDER.indexOf(b.game));
      out.push({ date: d, dow, slots });
    }
    d = addDays(d, 1);
  }
  return out;
}

/**
 * Predict every slot in upcomingDays(). History is trained up to the latest result.
 * `fixed` maps "date|game|period" to numbers already frozen for that slot (stored
 * predictions). Those are kept as they are and count as "already given" for the
 * later draws of the same day, so the site and the trainer make the same choices.
 */
export function predictWeek(rows, fromDate = gdToday(), days = 6, fixed = {}) {
  const hist = historyByGame(rows);
  return upcomingDays(fromDate, days).map(day => {
    const given = {};   // game -> predictions handed out earlier on this day
    return {
      ...day,
      slots: day.slots.map(s => {
        const k = `${s.date}|${s.game}|${s.period}`;
        const before = hist[s.game].filter(d => slotTime(d.date, d.period) < s.at);
        const prediction = predictSlot(before, s.game, s.date, s.period, given[s.game] || []);
        const used = fixed[k] || prediction?.numbers;
        if (used) (given[s.game] ||= []).push(used);
        return { ...s, prediction };
      }),
    };
  });
}

/* ------------------------------------------------------------- Multi-X guide */

/**
 * Multi-X (Play Way, Pick 3, Cash 4) doubles the stake. Its multiplier is drawn from a
 * ball machine with a fixed set of balls, so the odds are exact and past Multi-X results
 * cannot change them (the archive since 2025 matches these machines, chi-square p 0.41
 * and 0.60). Free Play (FP) on a winning ticket pays the prize as normal plus a free
 * ticket for the next draw of the same game. A losing ticket gets nothing from Multi-X.
 * On the normal machine winners get 2.00x on average for double the stake (a fair deal,
 * the free tickets are a small extra); on the 10X machine 2.17x, about 8% better.
 */
export const MULTIX_GAMES = ['play_way', 'pick3', 'cash4'];
export const MULTIX_MACHINES = {
  normal: { label: 'Normal Multi-X', balls: { '3X': 2, '5X': 1, '7X': 1, FP: 10 } },
  promo: { label: '10X Promotion', balls: { '3X': 1, '5X': 1, '7X': 1, '10X': 1, FP: 14 } },
};
export const mxValue = (m) => m === 'FP' ? 1 : (parseInt(m, 10) || null);

/** Exact odds and value of one Multi-X machine. */
export function multiXOdds(machine = 'normal') {
  const b = MULTIX_MACHINES[machine].balls;
  const total = sum(Object.values(b));
  const p = Object.fromEntries(Object.entries(b).map(([k, n]) => [k, n / total]));
  const avg = sum(Object.entries(b).map(([k, n]) => mxValue(k) * n)) / total;
  return {
    machine, label: MULTIX_MACHINES[machine].label, total, p,
    avg,                         // average prize multiplier for a winner (FP counts as 1x)
    freeTicket: p.FP,            // chance a winner also gets a free ticket
    cashChance: 1 - p.FP,        // chance a winner's prize is multiplied (3X or better)
    // value per dollar against a plain ticket (free tickets, a small extra, left out)
    valuePerDollar: avg / 2,
  };
}

/** Is the 10X promotion machine in use for this game? A 10X result in the last 7 days says yes. */
export function multiXPromoActive(history) {
  const last = history[history.length - 1];
  if (!last) return false;
  const since = addDays(last.date, -7);
  for (let i = history.length - 1; i >= 0 && history[i].date >= since; i--) if (history[i].mx === '10X') return true;
  return false;
}

/** "5 times in 7" style wording for a probability n / d. */
function timesIn(n, d) {
  const g = (x, y) => (y ? g(y, x % y) : x), k = g(n, d);
  return `${n / k} time${n / k === 1 ? '' : 's'} in ${d / k}`;
}

/**
 * Multi-X guide for one predicted draw, in plain words for players.
 * @param {Array} history  chronological draws of this game (with .mx)
 * @param {string} game
 * @param {object} [opts]  { promo: true | false } from the site switch; otherwise detected
 * @returns {{verdict:'promo'|'normal', label:string, summary:string, tip:string,
 *            odds:object, detected:boolean}|null}
 */
export function multiXAdvice(history, game, opts = {}) {
  if (!MULTIX_GAMES.includes(game)) return null;
  const detected = multiXPromoActive(history);
  const promo = typeof opts.promo === 'boolean' ? opts.promo : detected;
  const machine = promo ? 'promo' : 'normal';
  const o = multiXOdds(machine), b = MULTIX_MACHINES[machine].balls;
  const free = timesIn(b.FP, o.total), cash = timesIn(o.total - b.FP, o.total);
  const mults = Object.keys(b).filter(k => k !== 'FP').map(k => parseInt(k, 10));
  const multText = mults.slice(0, -1).join(', ') + (promo ? ' or even ' : ' or ') + mults[mults.length - 1];
  const summary = promo
    ? `The 10X promotion is on. Multi-X costs the same again as your ticket. If you win, ${cash} your prize is paid ${multText} times over, and the other ${free} you get your prize plus a free ticket for the next draw. On average it pays back a little more than it costs, so this is the best time to add it.`
    : `Multi-X costs the same again as your ticket. If you win, ${cash} your prize is paid ${multText} times over, and the other ${free} you get your prize plus a free ticket for the next draw. On average it pays back what it costs, so add it if you want the chance of a bigger win.`;
  const tip = `${summary} If you do not win, Multi-X gives nothing. A big multiplier is never "due": every Multi-X ball is a fresh draw.`;
  return {
    verdict: machine,
    label: promo ? '10X promo on: best time for Multi-X' : 'Multi-X: a fair deal',
    summary, tip, odds: o, detected,
  };
}

/* --------------------------------------------------------- scoring/backtest */

/**
 * Count distinct permutations of a digit array.
 * For Pick 3: all different = 6-Way, one pair = 3-Way, all same = 1-Way.
 * For Cash 4: 24/12/6/4/1-Way depending on digit repetition.
 */
export function mixWays(nums) {
  const freq = new Map();
  for (const n of nums) freq.set(n, (freq.get(n) || 0) + 1);
  let denom = 1;
  for (const c of freq.values()) for (let i = 2; i <= c; i++) denom *= i;
  let numer = 1;
  for (let i = 2; i <= nums.length; i++) numer *= i;
  return numer / denom;
}

/**
 * Count consecutive leading position matches (for Front Pair / First 3).
 * Returns how many digits from position 0 onward match in exact order.
 */
export function frontHits(predicted, actual) {
  let n = 0;
  for (let i = 0; i < predicted.length; i++) {
    if (predicted[i] === actual[i]) n++; else break;
  }
  return n;
}

/**
 * Count consecutive trailing position matches (for Back Pair / Last 3).
 * Returns how many digits from the last position backward match in exact order.
 */
export function backHits(predicted, actual) {
  let n = 0;
  for (let i = predicted.length - 1; i >= 0; i--) {
    if (predicted[i] === actual[i]) n++; else break;
  }
  return n;
}

/**
 * Digit-by-digit comparison for Pick 3 / Cash 4.
 * marksPred[i] / marksAct[i]: 'exact' (right digit, right place), 'mix' (right digit, other place) or ''.
 * A repeated digit counts only as often as it appears in both (1-1-2-3 against 1-2-2-9 shares one 1 and one 2).
 */
export function digitMatch(predicted, actual) {
  const n = predicted.length;
  const marksPred = Array(n).fill(''), marksAct = Array(n).fill('');
  const left = new Map();
  for (let i = 0; i < n; i++) {
    if (predicted[i] === actual[i]) { marksPred[i] = marksAct[i] = 'exact'; }
    else left.set(actual[i], (left.get(actual[i]) || 0) + 1);
  }
  let moved = 0;
  for (let i = 0; i < n; i++) {
    if (marksPred[i]) continue;
    const c = left.get(predicted[i]) || 0;
    if (c > 0) { left.set(predicted[i], c - 1); marksPred[i] = 'mix'; moved++; }
  }
  // mark the drawn digits that were matched out of place
  const used = new Map();
  for (let i = 0; i < n; i++) if (marksPred[i] === 'mix') used.set(predicted[i], (used.get(predicted[i]) || 0) + 1);
  for (let i = 0; i < n; i++) {
    if (marksAct[i]) continue;
    const c = used.get(actual[i]) || 0;
    if (c > 0) { used.set(actual[i], c - 1); marksAct[i] = 'mix'; }
  }
  const exactCount = marksPred.filter(m => m === 'exact').length;
  return { inPlace: exactCount, moved, anyOrder: exactCount + moved, marksPred, marksAct };
}

/**
 * NLA fixed-odds prizes per EC$1 wager (multiply by the wager; Multi-X multiplies again).
 * A Box (Mix) prize depends on how many ways the digits can fall: fewer ways means a bigger prize.
 * Cash 4: 4 different = 24-Way, one pair = 12-Way, two pairs = 6-Way, three the same = 4-Way.
 * Pick 3: 3 different = 6-Way, a pair = 3-Way.
 */
export const PRIZES = {
  pick3: { 'In-Line': 550, 'Box 6-Way': 90, 'Box 3-Way': 180, 'Front Pair': 55, 'Back Pair': 55, 'Split Pair': 55 },
  cash4: { 'In-Line': 5000, 'First 3': 500, 'Last 3': 500, 'Box 24-Way': 200, 'Box 12-Way': 400, 'Box 6-Way': 800, 'Box 4-Way': 1200 },
};

/** The prize bets a pick would have won, best first: [{ bet, prize (EC$ per EC$1 or null) }]. */
export function winningBets(game, r) {
  const out = [], P = PRIZES[game] || {};
  if (!r || !GAMES[game] || GAMES[game].kind !== 'positional' || GAMES[game].pick < 3) return out;
  const add = (bet, key) => out.push({ bet, prize: P[key || bet] ?? null });
  if (r.exact) add('In-Line');
  if (r.box) add(`Box ${r.mixWays}-Way`);
  if (game === 'cash4') {
    if (r.first3 && !r.exact) add('First 3');
    if (r.last3 && !r.exact) add('Last 3');
  } else {
    if (r.frontPair && !r.exact) add('Front Pair');
    if (r.backPair && !r.exact) add('Back Pair');
    if (r.splitPair && !r.exact) add('Split Pair');
  }
  return out;
}

/**
 * How a prediction did against an actual result.
 * Returns hits, exact, box, plus for positional multi-digit games:
 *   mixMatch  - same digits any order (box match)
 *   mixWays   - number of distinct permutations of the drawn numbers
 *   front     - consecutive leading position matches
 *   back      - consecutive trailing position matches
 *   frontPair - true if first 2 digits match in order (Pick 3 / Cash 4)
 *   backPair  - true if last 2 digits match in order (Pick 3 / Cash 4)
 *   first3    - true if first 3 digits match in order (Cash 4 only)
 *   last3     - true if last 3 digits match in order (Cash 4 only)
 *   splitPair - true if first and last digits match in place (Pick 3)
 *   anyOrder  - digits right in any order (repeats counted once per match)
 *   moved     - digits right but in another place
 *   marksPred / marksAct - per-ball 'exact' | 'mix' | ''
 */
export function scorePrediction(game, predicted, actual) {
  const G = GAMES[game];
  if (G.kind === 'positional') {
    const positional = predicted.reduce((n, v, i) => n + (v === actual[i] ? 1 : 0), 0);
    const exact = positional === G.pick;
    const box = G.pick > 1 && [...predicted].sort().join() === [...actual].sort().join();
    const result = { hits: positional, exact, box };

    if (G.pick > 1) {
      result.mixMatch = box;
      result.mixWays = mixWays(actual);
      result.front = frontHits(predicted, actual);
      result.back = backHits(predicted, actual);
      result.frontPair = result.front >= 2;
      result.backPair = result.back >= 2;
      if (G.pick === 3) result.splitPair = predicted[0] === actual[0] && predicted[2] === actual[2];
      Object.assign(result, digitMatch(predicted, actual));
      if (G.pick === 4) {
        result.first3 = predicted[0] === actual[0] && predicted[1] === actual[1] && predicted[2] === actual[2];
        result.last3 = predicted[1] === actual[1] && predicted[2] === actual[2] && predicted[3] === actual[3];
      }
    }
    return result;
  }
  const set = new Set(actual);
  const hits = predicted.filter(n => set.has(n)).length;
  return { hits, exact: hits === G.pick, box: false };
}

/** What pure chance would score, for comparison. */
export function baseline(game) {
  const G = GAMES[game], K = G.hi - G.lo + 1;
  if (G.kind === 'positional') return { hitsPerDraw: G.pick / K, exactRate: 1 / Math.pow(K, G.pick) };
  return { hitsPerDraw: (G.pick * G.pick) / K, exactRate: 1 / G.odds };
}

/**
 * Walk-forward backtest: for each of the last `n` draws, train only on the draws
 * before it, predict, and compare with what was actually drawn.
 */
export function backtest(rows, game, n = 200) {
  const hist = historyByGame(rows)[game];
  const start = Math.max(60, hist.length - n);
  let tested = 0, hits = 0, exact = 0, box = 0, altHits = 0, anyOrder = 0, nearMix = 0, prizeWins = 0;
  for (let i = start; i < hist.length; i++) {
    const target = hist[i];
    const p = predictSlot(hist.slice(0, i), game, target.date, target.period);
    if (!p) continue;
    const r = scorePrediction(game, p.numbers, target.nums);
    tested++; hits += r.hits; exact += r.exact ? 1 : 0; box += r.box ? 1 : 0;
    if (r.anyOrder != null) { anyOrder += r.anyOrder; if (!r.box && r.anyOrder === GAMES[game].pick - 1) nearMix++; }
    if (winningBets(game, r).length) prizeWins++;
    if (GAMES[game].pick === 1 && (r.hits || p.alternates.includes(target.nums[0]))) altHits++;
  }
  const b = baseline(game);
  return {
    game, tested,
    hitsPerDraw: tested ? hits / tested : 0,
    exactRate: tested ? exact / tested : 0,
    boxRate: tested ? box / tested : 0,
    boxWins: box, nearMix, prizeWins,
    anyOrderPerDraw: tested ? anyOrder / tested : 0,
    top3Rate: GAMES[game].pick === 1 && tested ? altHits / tested : null,
    baselineHitsPerDraw: b.hitsPerDraw,
    baselineExactRate: b.exactRate,
    baselineTop3Rate: GAMES[game].pick === 1 ? 3 / (GAMES[game].hi - GAMES[game].lo + 1) : null,
  };
}
