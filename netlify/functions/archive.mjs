// netlify/functions/archive.mjs
//
// Generates results downloads live from Supabase, so the archive is never
// stale — no scheduled regeneration, no stored files to go out of date.
//
//   GET /api/archive?format=csv&game=lotto&from=2024-01-01&to=2024-12-31
//   GET /api/archive?format=json
//
// Reads only public_archive, which contains no payout figures at all. The
// response is cached at the CDN edge for an hour, so repeat downloads of the
// same filter are served without touching the database.

const PAGE = 1000;           // PostgREST returns at most ~1000 rows per request
const MAX_PAGES = 40;        // hard ceiling: 40,000 rows, well above the ~23k archive

const GAMES = new Set(['play_way', 'pick3', 'cash4', 'cash_pop', 'lotto', 'super6']);
const GAME_LABEL = {
  play_way: 'Play Way', pick3: 'Daily Pick 3', cash4: 'Daily Cash 4',
  cash_pop: 'Cash Pop', lotto: 'Lotto', super6: 'Super 6',
};
const PERIOD_LABEL = {
  mid_morning: 'Mid-Morning', midday: 'Midday', mid_afternoon: 'Mid-Afternoon',
  evening: 'Evening', kick_off: 'Morning', lunch: 'Midday', mid_rush: 'Afternoon',
  after_work: 'Evening', prime_time: 'Night',
};
const TIME_OF = {
  mid_morning: '09:45', midday: '12:45', mid_afternoon: '16:45', evening: '19:45',
  kick_off: '08:45', lunch: '11:45', mid_rush: '14:45', after_work: '17:45',
  prime_time: '20:45',
};
const SYMBOLS = ['SUN','FISH','HOUSE','CROSSROAD','DOG','DEATH','MONEY','SPIDER','CAT','POLICE',
'SNAKE','CAR','BLACK BIRD','OLD WOMAN','LIZARD','BUS DRIVER','MONGOOSE','LOVE-MAKING','BLOOD',
'BELLY','WEDDING','GARBAGE','RAT','STRONG MAN','FIRE','YARD FOWL','SPIRIT','BOAT','SICKNESS',
'BEAUTIFUL WOMAN','COCKROACH','DIRTY WATER','CENTIPEDE','MACKO','CRAPAUD','VAGRANT'];

const HEADER = ['draw_date','draw_time','game','game_name','draw_period','draw_number',
                'winning_numbers','play_way_symbol','free_ticket_letter','multiplier','jackpot'];

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Quote every field: this is what stops Excel eating leading zeros. */
const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

function toRow(r) {
  const sym = r.game === 'play_way' ? (SYMBOLS[Number(r.numbers) - 1] || '') : '';
  return [
    r.draw_date,
    TIME_OF[r.period] || (r.game === 'lotto' || r.game === 'super6' ? '19:45' : ''),
    r.game,
    GAME_LABEL[r.game] || r.game,
    PERIOD_LABEL[r.period] || '',
    r.draw_number ?? '',
    r.numbers ?? '',
    sym,
    r.free_ticket_letter ?? '',
    r.multiplier ?? '',
    r.jackpot ?? '',
  ];
}

export default async (request) => {
  const url = new URL(request.url);
  const format = (url.searchParams.get('format') || 'csv').toLowerCase();
  const game = url.searchParams.get('game') || '';
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';

  if (!['csv', 'json'].includes(format)) return bad('format must be csv or json');
  if (game && !GAMES.has(game)) return bad('unknown game');
  if (from && !isDate(from)) return bad('from must be YYYY-MM-DD');
  if (to && !isDate(to)) return bad('to must be YYYY-MM-DD');

  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!base || !key) return bad('The results archive is not configured.', 500);

  // Build the PostgREST query once; only the range header changes per page.
  const params = new URLSearchParams();
  params.set('select', 'draw_date,period,game,draw_number,numbers,multiplier,free_ticket_letter,jackpot');
  params.set('order', 'draw_date.asc,game.asc');
  if (game) params.set('game', `eq.${game}`);
  if (from) params.set('draw_date', `gte.${from}`);
  // PostgREST needs repeated keys for two conditions on one column
  const qs = params.toString() + (to ? `&draw_date=lte.${to}` : '');
  const endpoint = `${base}/rest/v1/public_archive?${qs}`;

  const rows = [];
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const start = page * PAGE;
      const res = await fetch(endpoint, {
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          Range: `${start}-${start + PAGE - 1}`,
          'Range-Unit': 'items',
          Accept: 'application/json',
        },
      });
      if (!res.ok) return bad(`The archive could not be read (${res.status}).`, 502);
      const batch = await res.json();
      rows.push(...batch);
      if (batch.length < PAGE) break;      // last page
    }
  } catch (e) {
    return bad('The archive is temporarily unavailable.', 503);
  }

  const label = [game || 'all-games', from || 'start', to || 'latest'].join('_');

  if (format === 'json') {
    const objs = rows.map((r) => Object.fromEntries(HEADER.map((h, i) => [h, toRow(r)[i]])));
    return new Response(JSON.stringify(objs, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="nla-results_${label}.json"`,
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*',
        'x-row-count': String(rows.length),
      },
    });
  }

  const csv = [HEADER.map(q).join(',')]
    .concat(rows.map((r) => toRow(r).map(q).join(',')))
    .join('\r\n');

  return new Response('\ufeff' + csv, {      // BOM so Excel reads UTF-8 correctly
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="nla-results_${label}.csv"`,
      'cache-control': 'public, max-age=3600',
      'access-control-allow-origin': '*',
      'x-row-count': String(rows.length),
    },
  });
};

function bad(message, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status, headers: { 'content-type': 'application/json' },
  });
}

export const config = { path: '/api/archive' };
