// js/engine.mjs
//
// Prediction engine shared by the website (browser), the scheduled trainer
// (netlify/functions/train-predictions.mjs) and the admin accuracy report.
// Pure functions only: no DOM, no network.
//
// Every draw slot (game + date + draw period) gets its own prediction from an
// ensemble of five statistical models, trained on the full draw history up to
// the most recent published result:
//
//   1. Frequency      Bayesian (Dirichlet-smoothed) long-run frequency, blended
//                     across all draws, the same draw period, and the same weekday
//   2. Markov chain   k-step transition probability from the last drawn value
//                     (co-occurrence transitions for Lotto and Super 6)
//   3. Mean reversion how far each value is past its expected gap ("overdue")
//   4. Recency        exponentially weighted moving average (decay 0.97 per draw)
//   5. Monte Carlo    10,000 seeded simulated draws from the blended distribution
//
// Lottery draws are independent random events. The ensemble describes patterns
// in past data; it cannot change the odds of any future draw. backtest() exists
// so that claim can be checked against real results rather than taken on trust.

export const MODEL_VERSION = 'ensemble-2.0';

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
  let date, game, period, drawNo, numbers;
  if (Array.isArray(r)) {
    [date, , game, , period, drawNo, numbers] = r;
    const map = game === 'cash_pop' ? LABEL_TO_KEY.cash_pop : LABEL_TO_KEY.daily;
    period = GAMES[game]?.kind === 'set' ? '' : (map[period] ?? '');
  } else {
    date = r.draw_date; game = r.game; period = r.period || '';
    drawNo = r.draw_number; numbers = r.numbers;
  }
  if (!GAMES[game] || !date || numbers == null) return null;
  const nums = String(numbers).split(',').map(s => s.trim()).filter(s => s !== '').map(Number);
  if (!nums.length || nums.some(n => !Number.isFinite(n))) return null;
  return { date, game, period, drawNo: drawNo ? Number(drawNo) : null, nums };
}

export const drawKey = (d) => `${d.date}|${d.game}|${d.period}`;

/** Merge sources, drop duplicates (later sources win), sort chronologically. */
export function mergeRows(...sources) {
  const map = new Map();
  for (const src of sources) for (const raw of src) {
    const d = raw && raw.nums ? raw : normalizeRow(raw);
    if (d) map.set(drawKey(d), d);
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

const W = { freq: 0.25, markov: 0.20, overdue: 0.20, recency: 0.20, monte: 0.15 };

/** Combine model outputs into final scores (each model scaled 0..1 before weighting). */
function ensemble(models) {
  const f = scaleMax(models.freq), m = scaleMax(models.markov), o = scaleMax(models.overdue),
        r = scaleMax(models.recency), mc = scaleMax(models.monte);
  return f.map((_, i) => W.freq * f[i] + W.markov * m[i] + W.overdue * o[i] + W.recency * r[i] + W.monte * mc[i]);
}

function rankIdx(scores) {
  return scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(x => x[1]);
}

/* ------------------------------------------------------------ prediction */

/**
 * Predict one draw slot.
 * @param {Array} history   chronological draws of THIS game, all before the slot
 * @param {string} game
 * @param {string} date     YYYY-MM-DD of the slot
 * @param {string} period   draw period key ('' for Lotto / Super 6)
 * @returns {{numbers:number[], alternates:number[], score:number, models:object}|null}
 */
export function predictSlot(history, game, date, period) {
  const G = GAMES[game];
  if (!G || history.length < 30) return null;
  const K = G.hi - G.lo + 1;
  const dow = dayOfWeek(date);
  const last = history[history.length - 1];
  const seed = hashString(`${MODEL_VERSION}|${game}|${date}|${period}|${drawKey(last)}`);
  const rand = mulberry32(seed);

  const samePeriod = history.filter(d => d.period === period);
  const sameDay = history.filter(d => dayOfWeek(d.date) === dow);
  // How many draws of this game sit between the latest known result and this slot.
  const steps = stepsAhead(game, last, date, period);

  if (G.kind === 'positional') {
    const numbers = [], alternates = [], scores = [], perPosition = [];
    for (let p = 0; p < G.pick; p++) {
      const all = history.map(d => d.nums[p]).filter(v => v != null);
      const per = samePeriod.map(d => d.nums[p]).filter(v => v != null);
      const day = sameDay.map(d => d.nums[p]).filter(v => v != null);

      const fA = dirichlet(all, K, G.lo), fP = dirichlet(per, K, G.lo), fD = dirichlet(day, K, G.lo);
      const freq = fA.map((v, i) => 0.6 * v + 0.25 * fP[i] + 0.15 * fD[i]);
      const rP = ewma(per, K, G.lo);
      const recency = ewma(all, K, G.lo).map((v, i) => 0.7 * v + 0.3 * rP[i]);
      const mk = markov(all, K, G.lo, steps);
      const od = overdue(all, K, G.lo, K);
      const blend = normalize(freq.map((v, i) => 0.35 * v + 0.25 * recency[i] + 0.25 * mk[i] + 0.15 * (od[i] / K + 1e-9)));
      const monte = simulatePositional(blend, rand, 10000);

      const s = ensemble({ freq, markov: mk, overdue: od, recency, monte });
      const order = rankIdx(s);
      numbers.push(order[0] + G.lo);
      alternates.push(order[1] + G.lo, order[2] + G.lo);
      scores.push(s[order[0]]);
      perPosition.push(order.slice(0, 3).map(i => ({ n: i + G.lo, s: +s[i].toFixed(3) })));
    }
    return {
      numbers,
      alternates: G.pick === 1 ? alternates.slice(0, 2) : alternates,
      score: Math.round(100 * sum(scores) / scores.length),
      perPosition,
    };
  }

  // set games (Lotto, Super 6): choose G.pick distinct numbers
  const allSets = history.map(d => d.nums);
  const flat = allSets.flat();
  const daySets = sameDay.map(d => d.nums).flat();
  const fA = dirichlet(flat, K, G.lo), fD = dirichlet(daySets, K, G.lo);
  const freq = fA.map((v, i) => 0.8 * v + 0.2 * fD[i]);

  // recency: EWMA of presence
  const rec = new Array(K).fill(1e-9);
  for (let i = allSets.length - 1, age = 0; i >= Math.max(0, allSets.length - 300); i--, age++)
    for (const n of allSets[i]) rec[n - G.lo] += Math.pow(0.97, age);
  const recency = normalize(rec);

  // Markov: numbers that historically follow the numbers in the latest draw
  const C = Array.from({ length: K }, () => new Array(K).fill(1));
  for (let i = 1; i < allSets.length; i++)
    for (const a of allSets[i - 1]) for (const b of allSets[i]) C[a - G.lo][b - G.lo]++;
  const mk = new Array(K).fill(0);
  for (const a of last.nums) { const row = normalize(C[a - G.lo]); row.forEach((v, j) => mk[j] += v); }
  const markovP = normalize(mk);

  // overdue: gap in draws since each number last appeared vs expected gap K / pick
  const lastSeen = new Array(K).fill(-1);
  allSets.forEach((set, i) => set.forEach(n => lastSeen[n - G.lo] = i));
  const od = lastSeen.map(li => Math.min((li < 0 ? allSets.length : allSets.length - 1 - li) / (K / G.pick), 3) / 3);

  const blend = normalize(freq.map((v, i) => 0.35 * v + 0.25 * recency[i] + 0.25 * markovP[i] + 0.15 * (od[i] / K + 1e-9)));
  const monte = simulateSet(blend, G.pick, rand, 10000);
  const s = ensemble({ freq, markov: markovP, overdue: od, recency, monte });
  const order = rankIdx(s);
  const chosen = order.slice(0, G.pick);
  return {
    numbers: chosen.map(i => i + G.lo).sort((a, b) => a - b),
    alternates: order.slice(G.pick, G.pick + 3).map(i => i + G.lo),
    score: Math.round(100 * sum(chosen.map(i => s[i])) / G.pick),
  };
}

function simulatePositional(p, rand, n) {
  const cdf = []; let c = 0; for (const v of p) cdf.push(c += v);
  const hits = new Array(p.length).fill(0);
  for (let i = 0; i < n; i++) {
    const r = rand() * c; let j = 0;
    while (j < cdf.length - 1 && r > cdf[j]) j++;
    hits[j]++;
  }
  return hits.map(h => h / n);
}
function simulateSet(p, k, rand, n) {
  const hits = new Array(p.length).fill(0);
  for (let i = 0; i < n; i++) {
    const w = p.slice(); let total = sum(w);
    for (let t = 0; t < k; t++) {
      let r = rand() * total, j = 0;
      while (j < w.length - 1 && r > w[j]) { r -= w[j]; j++; }
      hits[j]++; total -= w[j]; w[j] = 0;
    }
  }
  return hits.map(h => h / n);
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

/** Predict every slot in upcomingDays(). History is trained up to the latest result. */
export function predictWeek(rows, fromDate = gdToday(), days = 6) {
  const hist = historyByGame(rows);
  return upcomingDays(fromDate, days).map(day => ({
    ...day,
    slots: day.slots.map(s => {
      const before = hist[s.game].filter(d => slotTime(d.date, d.period) < s.at);
      return { ...s, prediction: predictSlot(before, s.game, s.date, s.period) };
    }),
  }));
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
  let tested = 0, hits = 0, exact = 0, box = 0, altHits = 0;
  for (let i = start; i < hist.length; i++) {
    const target = hist[i];
    const p = predictSlot(hist.slice(0, i), game, target.date, target.period);
    if (!p) continue;
    const r = scorePrediction(game, p.numbers, target.nums);
    tested++; hits += r.hits; exact += r.exact ? 1 : 0; box += r.box ? 1 : 0;
    if (GAMES[game].pick === 1 && (r.hits || p.alternates.includes(target.nums[0]))) altHits++;
  }
  const b = baseline(game);
  return {
    game, tested,
    hitsPerDraw: tested ? hits / tested : 0,
    exactRate: tested ? exact / tested : 0,
    boxRate: tested ? box / tested : 0,
    top3Rate: GAMES[game].pick === 1 && tested ? altHits / tested : null,
    baselineHitsPerDraw: b.hitsPerDraw,
    baselineExactRate: b.exactRate,
    baselineTop3Rate: GAMES[game].pick === 1 ? 3 / (GAMES[game].hi - GAMES[game].lo + 1) : null,
  };
}
