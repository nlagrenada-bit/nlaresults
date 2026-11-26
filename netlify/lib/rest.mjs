// netlify/lib/rest.mjs - tiny PostgREST helper for the scheduled functions.

export function env(name, required = true) {
  const v = process.env[name];
  if (required && !v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

/** Call a Supabase REST endpoint. New-style keys (sb_...) go in apikey only; legacy JWT keys also as Bearer. */
export async function rest(base, key, path, { method = 'GET', body, prefer, range } = {}) {
  const headers = { apikey: key, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  if (range) { headers.Range = range; headers['Range-Unit'] = 'items'; }
  const res = await fetch(`${base}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} failed: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** Every row of a view/table, 1,000 at a time. */
export async function restAll(base, key, path, maxPages = 40) {
  const out = [];
  for (let p = 0; p < maxPages; p++) {
    const batch = await rest(base, key, path, { range: `${p * 1000}-${p * 1000 + 999}` });
    out.push(...batch);
    if (batch.length < 1000) break;
  }
  return out;
}
