// js/data.js - draw data: bundled archive + live rows from the results database.
import { mergeRows, normalizeRow, drawKey } from './engine.mjs';
import { resultsDb } from './core.js';

let rows = null;            // merged chronological history (engine format)
let loading = null;
const listeners = new Set();

/** Subscribe to history changes (new results merged in). */
export function onHistory(fn) { listeners.add(fn); if (rows) fn(rows); return () => listeners.delete(fn); }
const emit = () => listeners.forEach(fn => { try { fn(rows); } catch (e) { console.error(e); } });

/**
 * Full history up to the latest published draw: the bundled archive (fast, cached)
 * topped up with every newer row from the live public_archive view.
 */
export function loadHistory() {
  if (!loading) loading = (async () => {
    let bundled = [];
    try { bundled = await (await fetch('/data/nla-results-all.json')).json(); }
    catch (e) { console.warn('Bundled archive unavailable', e); }
    const maxDate = bundled.reduce((m, r) => r[0] > m ? r[0] : m, '2018-01-01');

    // Newer draws from the live archive. If the view lacks the Multi-X / Free Ticket
    // columns the request fails, so try again without them rather than freezing the
    // history at the bundled date (that froze predictions day after day).
    const page = async (cols) => {
      const out = [];
      for (let p = 0; p < 40; p++) {
        const { data, error } = await resultsDb.from('public_archive').select(cols)
          .gte('draw_date', maxDate)
          .order('draw_date', { ascending: true }).order('draw_number', { ascending: true })
          .range(p * 1000, p * 1000 + 999);
        if (error) throw error;
        out.push(...data);
        if (data.length < 1000) break;
      }
      return out;
    };
    let live = [];
    try { live = await page('draw_date,period,game,draw_number,numbers,multiplier,free_ticket_letter'); }
    catch (e) {
      console.warn('Live archive with Multi-X columns failed, retrying without them', e);
      try { live = await page('draw_date,period,game,draw_number,numbers'); }
      catch (e2) { console.warn('Live archive top-up failed; using bundled data only', e2); }
    }

    rows = mergeRows(bundled, live);
    emit();
    return rows;
  })();
  return loading;
}

/** Merge freshly fetched result rows (public_results format). Returns true if anything was new. */
export function addLiveRows(list) {
  if (!rows) return false;
  const known = new Set(rows.slice(-400).map(drawKey));
  const fresh = list.map(normalizeRow).filter(d => d && !known.has(drawKey(d)));
  if (!fresh.length) return false;
  rows = mergeRows(rows, fresh);
  emit();
  return true;
}

export const latestRows = () => rows;

/** One day's results, with today's payouts (enforced by the database view). */
export async function loadDay(date) {
  const { data, error } = await resultsDb.from('public_results').select('*').eq('draw_date', date);
  if (error) throw error;
  return data || [];
}

/** Most recent results per game (for the hero and jackpots). */
export async function loadRecent(days = 8) {
  const since = new Date(Date.now() - 4 * 3600e3 - days * 86400e3).toISOString().slice(0, 10);
  const { data, error } = await resultsDb.from('public_results').select('*')
    .gte('draw_date', since).order('draw_date', { ascending: false }).limit(400);
  if (error) throw error;
  return data || [];
}

const monthCache = new Map();
export async function monthDays(ym) {
  if (monthCache.has(ym)) return monthCache.get(ym);
  const set = new Set();
  monthCache.set(ym, set);
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  try {
    const { data } = await resultsDb.from('public_results').select('draw_date')
      .gte('draw_date', ym + '-01').lte('draw_date', last);
    (data || []).forEach(r => set.add(r.draw_date));
  } catch {}
  return set;
}
