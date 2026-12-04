// netlify/functions/train-predictions.mjs  (scheduled, every 30 minutes)
//
// 1. Loads the full draw history: the bundled archive plus every newer row from
//    the live public_archive view, so the models are trained up to the latest result.
// 2. Predicts every draw slot for the next six draw days and stores it.
//    Slots less than 10 minutes from their draw time are never overwritten, so
//    each stored prediction is frozen before its draw (an honest track record).
// 3. Scores stored predictions whose results are now published.
//
// Environment: SUPABASE_URL, SUPABASE_ANON_KEY (results project, read-only)
//              APP_SUPABASE_URL, APP_SUPABASE_SERVICE_KEY (player app project)
import {
  mergeRows, historyByGame, upcomingDays, predictSlot, scorePrediction,
  drawKey, gdToday, MODEL_VERSION,
} from '../../js/engine.mjs';
import { env, rest, restAll } from '../lib/rest.mjs';

export default async () => {
  const started = Date.now();
  try {
    const R_URL = env('SUPABASE_URL'), R_KEY = env('SUPABASE_ANON_KEY');
    const A_URL = env('APP_SUPABASE_URL'), A_KEY = env('APP_SUPABASE_SERVICE_KEY');
    const SITE = process.env.URL || process.env.DEPLOY_PRIME_URL;

    // ---- history up to now
    let bundled = [];
    try { bundled = await (await fetch(`${SITE}/data/nla-results-all.json`)).json(); }
    catch (e) { console.warn('bundled archive not reachable, using live data only', e.message); }
    const maxDate = bundled.reduce((m, r) => r[0] > m ? r[0] : m, '2018-01-01');
    const live = await restAll(R_URL, R_KEY,
      `public_archive?select=draw_date,period,game,draw_number,numbers&draw_date=gte.${maxDate}&order=draw_date.asc`);
    const rows = mergeRows(bundled, live);
    const hist = historyByGame(rows);
    const dataThrough = drawKey(rows[rows.length - 1]);

    // ---- predict and store future slots (frozen 10 minutes before each draw)
    // Slots that are already frozen keep their stored numbers, and every slot is told
    // what the earlier draws of the same game that day were given, so no draw of the
    // day repeats another (Pick 3 and Cash 4 not even as a Mix).
    const cutoff = Date.now() + 10 * 60e3;
    const days = upcomingDays(gdToday(), 6);
    const stored = await rest(A_URL, A_KEY,
      `nla_predictions?select=game,draw_date,period,numbers&draw_date=gte.${days[0].date}&draw_date=lte.${days[days.length - 1].date}`);
    const frozen = new Map((stored || []).map(r => [`${r.draw_date}|${r.game}|${r.period}`, r.numbers.split(',').map(Number)]));
    const out = [];
    for (const day of days) {
      const given = {};
      for (const s of day.slots) {
        const key = `${s.date}|${s.game}|${s.period}`;
        if (s.at <= cutoff) {
          if (frozen.has(key)) (given[s.game] ||= []).push(frozen.get(key));
          continue;
        }
        const p = predictSlot(hist[s.game], s.game, s.date, s.period, given[s.game] || []);
        if (!p) continue;
        (given[s.game] ||= []).push(p.numbers);
        out.push({
          game: s.game, draw_date: s.date, period: s.period,
          numbers: p.numbers.join(','), alternates: p.alternates.join(','), score: p.score,
          model_version: MODEL_VERSION, data_through: dataThrough, generated_at: new Date().toISOString(),
        });
      }
    }
    if (out.length) await rest(A_URL, A_KEY, 'nla_predictions?on_conflict=game,draw_date,period',
      { method: 'POST', body: out, prefer: 'resolution=merge-duplicates,return=minimal' });

    // ---- score predictions whose draws now have results
    const pending = await rest(A_URL, A_KEY,
      `nla_predictions?select=*&scored_at=is.null&draw_date=lte.${gdToday()}&order=draw_date.asc&limit=1000`);
    const byKey = new Map(rows.map(d => [drawKey(d), d]));
    const scored = [];
    for (const p of pending) {
      const actual = byKey.get(`${p.draw_date}|${p.game}|${p.period}`);
      if (!actual) continue;
      const r = scorePrediction(p.game, p.numbers.split(',').map(Number), actual.nums);
      scored.push({ ...p, actual: actual.nums.join(','), hits: r.hits, exact: r.exact, scored_at: new Date().toISOString() });
    }
    if (scored.length) await rest(A_URL, A_KEY, 'nla_predictions?on_conflict=game,draw_date,period',
      { method: 'POST', body: scored, prefer: 'resolution=merge-duplicates,return=minimal' });

    const msg = `trained on ${rows.length} draws through ${dataThrough}; stored ${out.length} predictions; scored ${scored.length}; ${Date.now() - started} ms`;
    console.log(msg);
    return new Response(msg);
  } catch (e) {
    console.error('train-predictions failed:', e.message);
    return new Response(e.message, { status: 500 });
  }
};

export const config = { schedule: '*/30 * * * *' };
