// netlify/functions/notify-results.mjs  (scheduled, every 2 minutes)
//
// Looks for results posted today that have not been announced yet, records them
// (insert-if-new, so two overlapping runs can never alert twice), then sends one
// Web Push message per player device covering every new result for the games
// that player chose. Dead browser subscriptions are removed automatically.
//
// The Android app does not need this: it checks for new results itself in the
// background. This function serves browsers (Chrome, Edge, Firefox, installed
// iPhone web app).
//
// Environment: SUPABASE_URL, SUPABASE_ANON_KEY (results project, read-only)
//              APP_SUPABASE_URL, APP_SUPABASE_SERVICE_KEY (player app project)
//              VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:you@example.com)
import webpush from 'web-push';
import { GAMES, PERIODS, gdToday } from '../../js/engine.mjs';
import { env, rest } from '../lib/rest.mjs';

const label = (r) => GAMES[r.game].kind === 'set' ? 'Evening draw' : (PERIODS[r.period || '']?.label || 'Draw');
const show = (r) => String(r.numbers).split(',').map(n => r.game === 'pick3' || r.game === 'cash4' ? n : Number(n)).join(' ');

export default async () => {
  try {
    const R_URL = env('SUPABASE_URL'), R_KEY = env('SUPABASE_ANON_KEY');
    const A_URL = env('APP_SUPABASE_URL'), A_KEY = env('APP_SUPABASE_SERVICE_KEY');

    const sw = await rest(A_URL, A_KEY, 'site_settings?key=eq.alerts_enabled&select=value');
    if (sw[0] && sw[0].value === false) return new Response('alerts paused');

    const today = gdToday();
    const results = await rest(R_URL, R_KEY,
      `public_results?select=draw_date,game,period,numbers,multiplier,free_ticket_letter&draw_date=eq.${today}`);
    if (!results.length) return new Response('no results today yet');

    const rows = results.map(r => ({
      draw_key: `${r.draw_date}|${r.game}|${r.period || ''}`, game: r.game, draw_date: r.draw_date,
      period: r.period || '', numbers: r.numbers,
    }));

    // First ever run: remember today's results without alerting, so nobody gets a flood.
    const any = await rest(A_URL, A_KEY, 'notified_draws?select=draw_key&limit=1');
    if (!any.length) {
      await rest(A_URL, A_KEY, 'notified_draws?on_conflict=draw_key', { method: 'POST', body: rows, prefer: 'resolution=ignore-duplicates,return=minimal' });
      return new Response(`seeded ${rows.length} results without alerting`);
    }

    // Insert-if-new: only rows inserted by THIS run come back, so each result alerts once.
    const fresh = await rest(A_URL, A_KEY, 'notified_draws?on_conflict=draw_key',
      { method: 'POST', body: rows, prefer: 'resolution=ignore-duplicates,return=representation' });
    if (!fresh.length) return new Response('nothing new');

    webpush.setVapidDetails(env('VAPID_SUBJECT'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));
    const profiles = await rest(A_URL, A_KEY, 'player_profiles?select=user_id,alert_games&alerts_enabled=is.true');
    const wants = new Map(profiles.map(p => [p.user_id, new Set(p.alert_games)]));
    const subs = await rest(A_URL, A_KEY, 'push_subscriptions?select=id,user_id,endpoint,p256dh,auth,fail_count');

    const fullFresh = fresh.map(f => results.find(r => `${r.draw_date}|${r.game}|${r.period || ''}` === f.draw_key) || f);
    const sentPerDraw = new Map();
    let sent = 0, removed = 0;

    await Promise.all(subs.map(async (s) => {
      const games = wants.get(s.user_id);
      if (!games) return;
      const mine = fullFresh.filter(r => games.has(r.game));
      if (!mine.length) return;
      const title = mine.length === 1
        ? `${GAMES[mine[0].game].name}, ${label(mine[0]).toLowerCase()}: ${show(mine[0])}`
        : `${mine.length} new results`;
      const body = mine.length === 1
        ? [mine[0].multiplier && `Multi-X ${mine[0].multiplier}`, mine[0].free_ticket_letter && `Free ticket letter ${mine[0].free_ticket_letter}`, 'Tap to see all results'].filter(Boolean).join('. ')
        : mine.map(r => `${GAMES[r.game].short} ${show(r)}`).join(', ');
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title, body, url: '/#/results', tag: `results-${today}-${mine[0].period || mine[0].game}` }),
          { TTL: 3 * 3600, urgency: 'high' });
        sent++;
        mine.forEach(r => { const k = `${r.draw_date}|${r.game}|${r.period || ''}`; sentPerDraw.set(k, (sentPerDraw.get(k) || 0) + 1); });
        await rest(A_URL, A_KEY, `push_subscriptions?id=eq.${s.id}`, { method: 'PATCH', body: { last_ok_at: new Date().toISOString(), fail_count: 0 }, prefer: 'return=minimal' });
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410 || (s.fail_count || 0) >= 10) {
          await rest(A_URL, A_KEY, `push_subscriptions?id=eq.${s.id}`, { method: 'DELETE', prefer: 'return=minimal' });
          removed++;
        } else {
          await rest(A_URL, A_KEY, `push_subscriptions?id=eq.${s.id}`, { method: 'PATCH', body: { fail_count: (s.fail_count || 0) + 1 }, prefer: 'return=minimal' });
        }
      }
    }));

    for (const f of fresh) {
      const n = sentPerDraw.get(f.draw_key) || 0;
      if (n) await rest(A_URL, A_KEY, `notified_draws?draw_key=eq.${encodeURIComponent(f.draw_key)}`,
        { method: 'PATCH', body: { push_sent: n }, prefer: 'return=minimal' });
    }
    const msg = `${fresh.length} new results; ${sent} push messages sent; ${removed} dead subscriptions removed`;
    console.log(msg);
    return new Response(msg);
  } catch (e) {
    console.error('notify-results failed:', e.message);
    return new Response(e.message, { status: 500 });
  }
};

export const config = { schedule: '*/2 * * * *' };
