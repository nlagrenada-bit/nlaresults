// js/admin.js - private settings and reporting. Security lives in the database:
// every write and every report checks is_admin() server-side, so this page is
// only a front end. Without an admin account it can read and change nothing.
import * as E from './engine.mjs';
import { loadHistory } from './data.js';

const { GAMES, GAME_ORDER } = E;
const C = window.SIL_CONFIG;
const db = C.app && C.app.url && C.app.key
  ? window.supabase.createClient(C.app.url, C.app.key, { auth: { storageKey: 'sil-admin-auth', persistSession: true } })
  : null;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString();
const pane = (n) => $(`[data-pane="${n}"]`);
let toastT;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3000); }
function csv(name, header, rows) {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const blob = new Blob(['﻿' + [header.map(q).join(',')].concat(rows.map(r => r.map(q).join(','))).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
}

/* ================================================================== gate */
async function gate() {
  if (!db) {
    $('#gate').innerHTML = `<div class="panel panel-pad" style="margin-top:30px"><h2 style="margin-top:0">Not connected yet</h2>
      <p>Fill in <b>app.url</b> and <b>app.key</b> in <code>js/config.js</code> with your player database details, deploy, then come back here.</p></div>`;
    return;
  }
  const { data } = await db.auth.getSession();
  if (!data.session) return signInForm();
  const { data: ok, error } = await db.rpc('is_admin');
  if (error || !ok) {
    $('#gate').innerHTML = `<div class="panel panel-pad" style="margin-top:30px"><h2 style="margin-top:0">No access</h2>
      <p>${esc(data.session.user.email)} is not on the admin list. Ask the site owner to add this account.</p>
      <button class="btn plain" id="out">Sign out</button></div>`;
    $('#out').onclick = async () => { await db.auth.signOut(); gate(); };
    return;
  }
  $('#gate').innerHTML = '';
  $('#who').innerHTML = `${esc(data.session.user.email)} &nbsp; <button class="btn line sm" id="signout">Sign out</button>`;
  $('#signout').onclick = async () => { await db.auth.signOut(); location.reload(); };
  $('#console').hidden = false;
  showTab('overview');
}
function signInForm() {
  $('#gate').innerHTML = `<form class="panel panel-pad" id="f" style="max-width:440px;margin:40px auto">
    <h2 style="margin-top:0">Sign in</h2>
    <div class="field"><label for="e">Email</label><input id="e" type="email" autocomplete="username" required></div>
    <div class="field" style="margin-top:12px"><label for="p">Password</label><input id="p" type="password" autocomplete="current-password" required></div>
    <button class="btn red" style="margin-top:16px">Sign in</button><div id="m" aria-live="polite"></div></form>`;
  $('#f').onsubmit = async (ev) => {
    ev.preventDefault();
    const { error } = await db.auth.signInWithPassword({ email: $('#e').value.trim(), password: $('#p').value });
    if (error) $('#m').innerHTML = `<p class="msg err">${esc(error.message)}</p>`; else gate();
  };
}

const loaded = {};
function showTab(name) {
  $$('.admin-tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  $$('[data-pane]').forEach(p => p.hidden = p.dataset.pane !== name);
  if (!loaded[name]) { loaded[name] = true; TABS[name](); }
}
$$('.admin-tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));

/* =============================================================== reports */
let days = 30, metric = 'visitors', daily = [];
async function overview() {
  const p = pane('overview');
  p.innerHTML = '<p class="note">Loading reports</p>';
  const [ov, dl, vw] = await Promise.all([
    db.rpc('admin_overview', { p_days: days }), db.rpc('admin_daily', { p_days: Math.min(days, 365) }), db.rpc('admin_views', { p_days: days })]);
  if (ov.error) { p.innerHTML = `<p class="msg err">${esc(ov.error.message)}</p>`; return; }
  const o = ov.data; daily = dl.data || [];
  const ctr = o.sponsor_views ? (100 * o.sponsor_clicks / o.sponsor_views).toFixed(2) + '%' : 'none yet';
  p.innerHTML = `
    <div class="sec-head"><div><h2>Reports</h2><p>Anonymous usage counts. Times are Grenada time.</p></div>
      <div class="seg-ctl" id="range">${[7, 30, 90, 365].map(d => `<button aria-pressed="${d === days}" data-d="${d}">${d === 365 ? '1 year' : d + ' days'}</button>`).join('')}</div></div>
    <div class="kpis">
      ${kpi('Visitors', o.visitors, 'unique browsers and phones')}
      ${kpi('Page views', o.page_views)}
      ${kpi('App users', o.app_visitors, `${num(o.app_opens)} app opens`)}
      ${kpi('Number checks', o.checks)}
      ${kpi('Players', o.players_total, `${num(o.players_new)} new in this period`)}
      ${kpi('Alerts on', o.alerts_on, `${num(o.push_devices)} browsers with push`)}
      ${kpi('Results alerted', o.notified_draws, `${num(o.pushes_sent)} push messages sent`)}
      ${kpi('Sponsor views', o.sponsor_views, `${num(o.sponsor_clicks)} clicks, ${ctr}`)}
    </div>
    <div class="panel panel-pad" style="margin-top:16px">
      <div class="sec-head" style="margin-bottom:0"><div><h3 style="margin:0" id="chartTitle"></h3></div>
        <div class="seg-ctl" id="metric">${[['visitors', 'Visitors'], ['page_views', 'Page views'], ['app_opens', 'App opens'], ['signups', 'Sign-ups']]
          .map(([k, l]) => `<button aria-pressed="${k === metric}" data-m="${k}">${l}</button>`).join('')}</div></div>
      <div class="chart" id="chart"><div class="tip" id="tip"></div></div>
      <details class="how"><summary>Show as a table</summary><div id="dailyTable" class="scroll-x"></div></details>
      <button class="btn plain sm" id="dlDaily" style="margin-top:12px">Download daily figures (CSV)</button>
    </div>
    <div class="grid2" style="margin-top:16px">
      <div class="panel panel-pad"><h3 style="margin-top:0">Most visited pages</h3>
        <table class="data"><thead><tr><th>Page</th><th class="n">Views</th></tr></thead>
        <tbody>${(vw.data || []).map(r => `<tr><td>${esc(r.view)}</td><td class="n">${num(r.views)}</td></tr>`).join('') || '<tr><td colspan="2" class="note">No visits yet</td></tr>'}</tbody></table></div>
      <div class="panel panel-pad"><h3 style="margin-top:0">Players with alerts, by game</h3>
        <table class="data"><thead><tr><th>Game</th><th class="n">Players</th></tr></thead>
        <tbody>${GAME_ORDER.map(g => `<tr><td><span class="game-tag g-${g}">${GAMES[g].name}</span></td><td class="n">${num(o.alerts_by_game?.[g])}</td></tr>`).join('')}</tbody></table></div>
    </div>`;
  $$('#range button').forEach(b => b.onclick = () => { days = Number(b.dataset.d); overview(); });
  $$('#metric button').forEach(b => b.onclick = () => { metric = b.dataset.m; $$('#metric button').forEach(x => x.setAttribute('aria-pressed', x === b)); drawChart(); });
  $('#dlDaily').onclick = () => csv(`daily-report-${days}d.csv`, ['date', 'visitors', 'page_views', 'app_opens', 'signups'],
    daily.map(d => [d.day, d.visitors, d.page_views, d.app_opens, d.signups]));
  drawChart();
}
const kpi = (label, v, sub = '') => `<div class="kpi"><span>${label}</span><b>${num(v)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;

function niceMax(v) { if (v <= 5) return 5; const p = Math.pow(10, Math.floor(Math.log10(v))); return Math.ceil(v / p * 2) / 2 * p; }
function drawChart() {
  const labels = { visitors: 'Visitors per day', page_views: 'Page views per day', app_opens: 'App opens per day', signups: 'New players per day' };
  $('#chartTitle').textContent = labels[metric];
  const host = $('#chart'), W = Math.max(320, host.clientWidth), H = 240, L = 44, B = 26, T = 10;
  const vals = daily.map(d => Number(d[metric]) || 0);
  const max = niceMax(Math.max(1, ...vals));
  const band = (W - L) / Math.max(1, vals.length), bw = Math.min(24, band * 0.7);
  const y = v => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max].map(v => Math.round(v));
  const fmt = v => v >= 10000 ? (v / 1000).toFixed(0) + 'K' : v.toLocaleString();
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${labels[metric]}">`;
  ticks.forEach(t => svg += `<line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="#DCE7E9" stroke-width="1"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end" font-size="12" fill="#647A86">${fmt(t)}</text>`);
  vals.forEach((v, i) => {
    const x = L + band * i + (band - bw) / 2, h = (H - T - B) - (y(v) - T), r = Math.min(4, h);
    if (v > 0) svg += `<path d="M${x},${y(0)} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + bw - r} Q${x + bw},${y(v)} ${x + bw},${y(v) + r} V${y(0)} Z" fill="#2A8DB0"/>`;
    svg += `<rect class="hit" data-i="${i}" x="${L + band * i}" y="${T}" width="${band}" height="${H - T - B}" fill="transparent"/>`;
  });
  const step = Math.ceil(vals.length / 8);
  const last = vals.length - 1;
  daily.forEach((d, i) => { if (i % step === 0 || (i === last && last % step >= step / 2)) svg += `<text x="${L + band * i + band / 2}" y="${H - 6}" text-anchor="middle" font-size="12" fill="#647A86">${d.day.slice(5)}</text>`; });
  svg += '</svg>';
  host.innerHTML = svg + '<div class="tip" id="tip"></div>';
  const tip = $('#tip');
  $$('.hit', host).forEach(r => {
    r.onmouseenter = () => {
      const i = Number(r.dataset.i), rect = host.getBoundingClientRect(), box = r.getBoundingClientRect();
      tip.textContent = `${daily[i].day}: ${num(vals[i])}`;
      tip.style.left = (box.left - rect.left + box.width / 2) + 'px';
      tip.style.top = (y(vals[i]) / H * host.querySelector('svg').getBoundingClientRect().height) + 'px';
      tip.style.opacity = 1;
    };
    r.onmouseleave = () => tip.style.opacity = 0;
  });
  $('#dailyTable').innerHTML = `<table class="data"><thead><tr><th>Date</th><th class="n">Visitors</th><th class="n">Page views</th><th class="n">App opens</th><th class="n">Sign-ups</th></tr></thead>
    <tbody>${[...daily].reverse().map(d => `<tr><td>${d.day}</td><td class="n">${num(d.visitors)}</td><td class="n">${num(d.page_views)}</td><td class="n">${num(d.app_opens)}</td><td class="n">${num(d.signups)}</td></tr>`).join('')}</tbody></table>`;
}
addEventListener('resize', () => { if (!pane('overview').hidden && daily.length) drawChart(); });

/* ============================================================== settings */
async function getSetting(key, fallback) {
  const { data } = await db.from('site_settings').select('value').eq('key', key).maybeSingle();
  return data ? data.value : fallback;
}
async function setSetting(key, value) {
  const { data: u } = await db.auth.getUser();
  const { error } = await db.from('site_settings').upsert({ key, value, updated_at: new Date().toISOString(), updated_by: u.user?.id });
  toast(error ? `Not saved: ${error.message}` : 'Saved. Visitors see it on their next page load.');
  return !error;
}
const sw = (id, on, label, sub) => `<div class="toggle"><div><b>${label}</b><br><span class="note">${sub}</span></div>
  <label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} aria-label="${label}"><span></span></label></div>`;

async function settings() {
  const p = pane('settings');
  const [pred, alerts, ann, promo] = await Promise.all([getSetting('predictions_enabled', true), getSetting('alerts_enabled', true),
    getSetting('announcement', { enabled: false, text: '', link: '' }),
    getSetting('multix_promo', { play_way: 'auto', pick3: 'auto', cash4: 'auto' })]);
  const promoRow = (g, name) => `<div class="field" style="margin-top:10px"><label for="mx_${g}">${name}</label>
      <select id="mx_${g}" data-g="${g}">
        <option value="auto" ${(promo[g] || 'auto') === 'auto' ? 'selected' : ''}>Detect automatically</option>
        <option value="on" ${promo[g] === 'on' ? 'selected' : ''}>10X promotion is on</option>
        <option value="off" ${promo[g] === 'off' ? 'selected' : ''}>No promotion (normal machine)</option>
      </select></div>`;
  p.innerHTML = `<div class="sec-head"><div><h2>Site switches</h2><p>Changes take effect for visitors on their next page load.</p></div></div>
    <div class="grid2">
      <div class="panel panel-pad">
        ${sw('sPred', pred === true, 'Predictions', 'Show the Predictions page and predicted numbers on the home page.')}
        ${sw('sAlerts', alerts === true, 'Result alerts', 'Send push alerts when new results are posted. Turn off to pause all alerts.')}
      </div>
      <div class="panel panel-pad">
        <h3 style="margin-top:0">Multi-X 10X promotion</h3>
        <p class="note" style="margin-top:0">Tells players when the 10X promotion machine is in use. Set it to on when a promotion starts and back to automatic when it ends. Automatic only notices a promotion once a 10X ball has come up, which can take a day or two.</p>
        ${promoRow('play_way', 'Play Way')}${promoRow('pick3', 'Pick 3')}${promoRow('cash4', 'Cash 4')}
      </div>
      <form class="panel panel-pad" id="annForm">
        <h3 style="margin-top:0">Announcement bar</h3>
        <p class="note" style="margin-top:0">A gold strip across the top of every page, for news such as a draw delay.</p>
        ${sw('aOn', ann.enabled, 'Show the announcement', 'Visible to everyone while on.')}
        <div class="field"><label for="aText">Message</label><input id="aText" maxlength="160" value="${esc(ann.text)}"></div>
        <div class="field" style="margin-top:12px"><label for="aLink">Link (optional, starts with https://)</label><input id="aLink" type="url" value="${esc(ann.link)}"></div>
        <button class="btn harbour" style="margin-top:14px">Save announcement</button>
      </form>
    </div>`;
  $('#sPred').onchange = e => setSetting('predictions_enabled', e.target.checked);
  $('#sAlerts').onchange = e => setSetting('alerts_enabled', e.target.checked);
  ['play_way', 'pick3', 'cash4'].forEach(g => $(`#mx_${g}`).onchange = () => {
    promo[g] = $(`#mx_${g}`).value;
    setSetting('multix_promo', { ...promo });
  });
  $('#annForm').onsubmit = e => {
    e.preventDefault();
    const link = $('#aLink').value.trim();
    if (link && !/^https:\/\//.test(link)) return toast('The link must start with https://');
    setSetting('announcement', { enabled: $('#aOn').checked, text: $('#aText').value.trim(), link });
  };
}

/* ============================================================== sponsors */
let sponsors = [], editing = null;
async function sponsorsTab() {
  const p = pane('sponsors');
  const [on, secs, list, rep] = await Promise.all([getSetting('sponsors_enabled', false), getSetting('sponsor_seconds', 6),
    db.from('sponsors').select('*').order('sort_order'), db.rpc('admin_sponsor_report', { p_days: 30 })]);
  sponsors = list.data || [];
  const repMap = new Map((rep.data || []).map(r => [r.sponsor_id, r]));
  p.innerHTML = `<div class="sec-head"><div><h2>Sponsors</h2><p>The carousel appears on the home, results and predictions pages when switched on and at least one sponsor is active.</p></div></div>
    <div class="panel panel-pad">
      ${sw('spOn', on === true, 'Show the sponsor carousel', 'When off, sponsors are hidden everywhere (the database stops serving them).')}
      <div class="toggle"><div><b>Seconds per slide</b><br><span class="note">How long each sponsor shows before the next.</span></div>
        <input id="spSecs" type="number" min="3" max="30" value="${Number(secs) || 6}" style="width:90px;font:inherit;padding:8px;border-radius:8px;border:2px solid var(--line)"></div>
    </div>
    <div class="panel panel-pad" style="margin-top:16px">
      <div class="sec-head" style="margin-bottom:6px"><div><h3 style="margin:0">Sponsor list</h3><p class="note" style="margin:4px 0 0">Views and clicks are for the last 30 days.</p></div>
        <button class="btn red sm" id="spNew">Add a sponsor</button></div>
      <div class="scroll-x"><table class="data"><thead><tr><th>Order</th><th>Sponsor</th><th>Shows on</th><th>Runs</th><th class="n">Views</th><th class="n">Clicks</th><th class="n">Click rate</th><th>Active</th><th></th></tr></thead>
      <tbody>${sponsors.map(s => { const r = repMap.get(s.id) || {}; return `<tr>
        <td>${s.sort_order}</td><td><b>${esc(s.name)}</b><br><span class="note">${esc(s.tagline || '')}</span></td>
        <td>${esc(s.placement === 'all' ? 'All pages' : s.placement)}</td>
        <td class="note">${s.starts_on || 'now'} to ${s.ends_on || 'no end'}</td>
        <td class="n">${num(r.impressions)}</td><td class="n">${num(r.clicks)}</td><td class="n">${r.ctr != null ? r.ctr + '%' : ''}</td>
        <td><label class="switch"><input type="checkbox" data-act="${s.id}" ${s.active ? 'checked' : ''} aria-label="Active"><span></span></label></td>
        <td><div class="rowbtns" style="flex-wrap:nowrap"><button class="btn plain sm" data-edit="${s.id}">Edit</button><button class="btn plain sm" data-del="${s.id}">Delete</button></div></td></tr>`; }).join('')
        || '<tr><td colspan="9" class="note">No sponsors yet. Add one to get started.</td></tr>'}</tbody></table></div>
      <button class="btn plain sm" id="spCsv" style="margin-top:12px">Download sponsor report (CSV)</button>
    </div>
    <div id="spEditor"></div>`;
  $('#spOn').onchange = e => setSetting('sponsors_enabled', e.target.checked);
  $('#spSecs').onchange = e => setSetting('sponsor_seconds', Math.min(30, Math.max(3, Number(e.target.value) || 6)));
  $('#spNew').onclick = () => editor(null);
  $('#spCsv').onclick = () => csv('sponsor-report-30d.csv', ['sponsor', 'active', 'views', 'clicks', 'click_rate_pct'],
    (rep.data || []).map(r => [r.name, r.active, r.impressions, r.clicks, r.ctr]));
  $$('[data-edit]').forEach(b => b.onclick = () => editor(sponsors.find(s => s.id === b.dataset.edit)));
  $$('[data-del]').forEach(b => b.onclick = async () => {
    const s = sponsors.find(x => x.id === b.dataset.del);
    if (!confirm(`Delete ${s.name}? Its report history is kept.`)) return;
    const { error } = await db.from('sponsors').delete().eq('id', s.id);
    toast(error ? error.message : 'Sponsor deleted'); sponsorsTab();
  });
  $$('[data-act]').forEach(i => i.onchange = async () => {
    const { error } = await db.from('sponsors').update({ active: i.checked, updated_at: new Date().toISOString() }).eq('id', i.dataset.act);
    toast(error ? error.message : (i.checked ? 'Sponsor is live' : 'Sponsor hidden'));
  });
}

function editor(s) {
  editing = s;
  const v = s || { name: '', tagline: '', cta_label: 'Visit sponsor', link_url: '', image_url: '', bg_color: '#0B4F6C', text_color: '#FFFFFF', placement: 'all', active: true, sort_order: sponsors.length, starts_on: '', ends_on: '' };
  $('#spEditor').innerHTML = `<form class="panel panel-pad" id="spForm" style="margin-top:16px">
    <h3 style="margin-top:0">${s ? 'Edit ' + esc(s.name) : 'New sponsor'}</h3>
    <div class="grid2">
      <div>
        <div class="field"><label for="fName">Sponsor name</label><input id="fName" required maxlength="80" value="${esc(v.name)}"></div>
        <div class="field" style="margin-top:12px"><label for="fTag">Message (up to 160 characters)</label><input id="fTag" maxlength="160" value="${esc(v.tagline || '')}"></div>
        <div class="formrow" style="margin-top:12px">
          <div class="field"><label for="fCta">Button text</label><input id="fCta" maxlength="30" value="${esc(v.cta_label)}"></div>
          <div class="field"><label for="fLink">Link (https://)</label><input id="fLink" type="url" value="${esc(v.link_url || '')}"></div></div>
        <div class="field" style="margin-top:12px"><label for="fImg">Background picture</label><input id="fImg" type="file" accept="image/png,image/jpeg,image/webp"></div>
        <p class="note" style="margin:4px 0 0">Wide pictures work best, about 1600 by 400 pixels, under 1 MB.${v.image_url ? ` Current: <a href="${esc(v.image_url)}" target="_blank" rel="noopener">view</a> <button type="button" class="btn plain sm" id="fImgClear">Remove picture</button>` : ''}</p>
      </div>
      <div>
        <div class="formrow">
          <div class="field"><label for="fBg">Background colour</label><input id="fBg" type="color" value="${esc(v.bg_color)}"></div>
          <div class="field"><label for="fFg">Text colour</label><input id="fFg" type="color" value="${esc(v.text_color)}"></div>
          <div class="field"><label for="fOrder">Order</label><input id="fOrder" type="number" min="0" value="${v.sort_order}"></div></div>
        <div class="field" style="margin-top:12px"><label for="fPlace">Show on</label><select id="fPlace">
          ${[['all', 'All pages'], ['home', 'Home page only'], ['results', 'Results page only'], ['predictions', 'Predictions page only']]
            .map(([k, l]) => `<option value="${k}" ${v.placement === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="formrow" style="margin-top:12px">
          <div class="field"><label for="fFrom">Start date (optional)</label><input id="fFrom" type="date" value="${v.starts_on || ''}"></div>
          <div class="field"><label for="fTo">End date (optional)</label><input id="fTo" type="date" value="${v.ends_on || ''}"></div></div>
        <label style="display:flex;gap:10px;margin-top:12px;align-items:center"><input type="checkbox" id="fActive" ${v.active ? 'checked' : ''} style="width:20px;height:20px"> Active</label>
      </div>
    </div>
    <p class="note">Preview</p><div class="sp-preview" id="spPrev"></div>
    <div class="rowbtns" style="margin-top:16px"><button class="btn red">Save sponsor</button><button class="btn plain" type="button" id="fCancel">Cancel</button></div>
    <div id="fMsg" aria-live="polite"></div></form>`;
  let imageUrl = v.image_url || '';
  const preview = () => {
    $('#spPrev').innerHTML = `<div class="sp-frame"><span class="sp-label">Sponsored</span><div class="sp-track">
      <div class="sp-slide${imageUrl ? ' has-img' : ''}" style="background:${esc($('#fBg').value)};color:${esc($('#fFg').value)}">
      ${imageUrl ? `<img class="bg" src="${esc(imageUrl)}" alt="">` : ''}<div><h3>${esc($('#fName').value || 'Sponsor name')}</h3>
      ${$('#fTag').value ? `<p>${esc($('#fTag').value)}</p>` : ''}${$('#fLink').value ? `<span class="btn gold sm">${esc($('#fCta').value || 'Visit sponsor')}</span>` : ''}</div></div></div></div>`;
  };
  $$('#spForm input, #spForm select').forEach(i => i.addEventListener('input', preview));
  preview();
  $('#fImgClear')?.addEventListener('click', () => { imageUrl = ''; preview(); });
  $('#fImg').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 1.5e6) { toast('Please use a picture under 1.5 MB'); e.target.value = ''; return; }
    const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z]/g, '');
    const path = `${crypto.randomUUID()}.${ext}`;
    $('#fMsg').innerHTML = '<p class="note">Uploading picture</p>';
    const { error } = await db.storage.from('sponsor-images').upload(path, f, { contentType: f.type, upsert: false });
    if (error) { $('#fMsg').innerHTML = `<p class="msg err">${esc(error.message)}</p>`; return; }
    imageUrl = db.storage.from('sponsor-images').getPublicUrl(path).data.publicUrl;
    $('#fMsg').innerHTML = ''; preview();
  };
  $('#fCancel').onclick = () => { $('#spEditor').innerHTML = ''; };
  $('#spForm').onsubmit = async (e) => {
    e.preventDefault();
    const link = $('#fLink').value.trim();
    if (link && !/^https:\/\//.test(link)) { $('#fMsg').innerHTML = '<p class="msg err">The link must start with https://</p>'; return; }
    const row = {
      name: $('#fName').value.trim(), tagline: $('#fTag').value.trim() || null, cta_label: $('#fCta').value.trim() || 'Visit sponsor',
      link_url: link || null, image_url: imageUrl || null, bg_color: $('#fBg').value.toUpperCase(), text_color: $('#fFg').value.toUpperCase(),
      placement: $('#fPlace').value, sort_order: Number($('#fOrder').value) || 0, active: $('#fActive').checked,
      starts_on: $('#fFrom').value || null, ends_on: $('#fTo').value || null, updated_at: new Date().toISOString(),
    };
    const q = editing ? db.from('sponsors').update(row).eq('id', editing.id) : db.from('sponsors').insert(row);
    const { error } = await q;
    if (error) { $('#fMsg').innerHTML = `<p class="msg err">${esc(error.message)}</p>`; return; }
    toast('Sponsor saved'); sponsorsTab();
  };
  $('#spForm').scrollIntoView({ behavior: 'smooth' });
}

/* =============================================================== players */
let players = [];
async function playersTab() {
  const p = pane('players');
  const { data, error } = await db.rpc('admin_players', { p_limit: 1000, p_offset: 0 });
  if (error) { p.innerHTML = `<p class="msg err">${esc(error.message)}</p>`; return; }
  players = data || [];
  p.innerHTML = `<div class="sec-head"><div><h2>Players</h2><p>${num(players.length)} accounts. This is personal data: use it only to run the service, and do not share it.</p></div>
    <div class="rowbtns"><input id="pSearch" placeholder="Search email or name" style="font:inherit;padding:9px 12px;border-radius:999px;border:2px solid var(--line)">
    <button class="btn plain sm" id="pCsv">Download (CSV)</button></div></div>
    <div class="panel panel-pad scroll-x"><table class="data"><thead><tr><th>Email</th><th>Name</th><th>Joined</th><th>Last sign-in</th><th>Alerts</th><th>Games</th><th>Uses</th><th class="n">Push devices</th></tr></thead>
    <tbody id="pBody"></tbody></table></div>`;
  const draw = () => {
    const q = $('#pSearch').value.toLowerCase();
    $('#pBody').innerHTML = players.filter(r => !q || (r.email || '').toLowerCase().includes(q) || (r.display_name || '').toLowerCase().includes(q))
      .map(r => `<tr><td>${esc(r.email)}</td><td>${esc(r.display_name || '')}</td><td>${(r.created_at || '').slice(0, 10)}</td><td>${(r.last_sign_in || '').slice(0, 10)}</td>
        <td>${r.alerts_enabled ? '<span class="chip ok">On</span>' : '<span class="chip">Off</span>'}</td>
        <td>${(r.alert_games || []).map(g => GAMES[g]?.short || g).join(', ')}</td><td>${esc(r.last_platform || '')}</td><td class="n">${r.push_devices}</td></tr>`).join('')
      || '<tr><td colspan="8" class="note">No players match</td></tr>';
  };
  $('#pSearch').oninput = draw; draw();
  $('#pCsv').onclick = () => csv('players.csv', ['email', 'name', 'joined', 'last_sign_in', 'alerts_on', 'alert_games', 'platform', 'push_devices'],
    players.map(r => [r.email, r.display_name, r.created_at, r.last_sign_in, r.alerts_enabled, (r.alert_games || []).join(' '), r.last_platform, r.push_devices]));
}

/* ============================================================ predictions */
async function predictionsTab() {
  const p = pane('predictions');
  const { data, error } = await db.rpc('admin_prediction_report', { p_days: 90 });
  const rows = data || [];
  p.innerHTML = `<div class="sec-head"><div><h2>Prediction accuracy</h2>
    <p>Live record: predictions frozen 10 minutes before each draw by the scheduled trainer, then scored against the result. Pure chance is shown for comparison. Being close to chance is the expected, honest outcome for a fair lottery.</p></div></div>
    <div class="panel panel-pad scroll-x">${error ? `<p class="msg err">${esc(error.message)}</p>` : rows.length ? `
      <table class="data"><thead><tr><th>Game</th><th class="n">Draws scored (90 days)</th><th class="n">Matched per draw</th><th class="n">Chance</th><th class="n">Exact wins</th><th class="n">Chance expects</th><th>Last scored</th></tr></thead>
      <tbody>${rows.map(r => { const b = E.baseline(r.game); return `<tr><td><span class="game-tag g-${r.game}">${GAMES[r.game]?.name || r.game}</span></td>
        <td class="n">${num(r.scored)}</td><td class="n">${Number(r.avg_hits).toFixed(3)}</td><td class="n">${b.hitsPerDraw.toFixed(3)}</td>
        <td class="n">${num(r.exact_wins)}</td><td class="n">${(b.exactRate * r.scored).toFixed(2)}</td><td>${r.last_scored}</td></tr>`; }).join('')}</tbody></table>`
      : '<p class="note">No scored predictions yet. The scheduled trainer stores and scores them automatically once it is running.</p>'}</div>
    <div class="panel panel-pad" style="margin-top:16px">
      <h3 style="margin-top:0">Backtest on demand</h3>
      <p class="note" style="margin-top:0">Replays the last draws of every game: the models are trained only on earlier draws, then compared with what was drawn. Takes 10 to 30 seconds.</p>
      <div class="rowbtns"><select id="btN" style="font:inherit;padding:8px;border-radius:8px;border:2px solid var(--line)">
        <option value="100">Last 100 draws</option><option value="250" selected>Last 250 draws</option><option value="500">Last 500 draws</option></select>
        <button class="btn harbour sm" id="btRun">Run backtest</button></div>
      <div id="btOut" class="scroll-x" style="margin-top:12px"></div>
    </div>`;
  $('#btRun').onclick = async () => {
    const out = $('#btOut'), n = Number($('#btN').value);
    out.innerHTML = '<p class="note">Loading every past draw and replaying</p>';
    const rows = await loadHistory();
    const w = new Worker(new URL('./predict-worker.mjs', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      w.terminate();
      if (e.data.error) { out.innerHTML = `<p class="msg err">${esc(e.data.error)}</p>`; return; }
      const rep = e.data.report;
      out.innerHTML = `<table class="data"><thead><tr><th>Game</th><th class="n">Draws</th><th class="n">Matched per draw</th><th class="n">Chance</th><th class="n">Exact wins</th><th class="n">Chance expects</th><th class="n">Top 3 hit rate</th><th class="n">Chance</th></tr></thead>
        <tbody>${rep.map(r => `<tr><td><span class="game-tag g-${r.game}">${GAMES[r.game].name}</span></td><td class="n">${r.tested}</td>
          <td class="n">${r.hitsPerDraw.toFixed(3)}</td><td class="n">${r.baselineHitsPerDraw.toFixed(3)}</td>
          <td class="n">${Math.round(r.exactRate * r.tested)}</td><td class="n">${(r.baselineExactRate * r.tested).toFixed(2)}</td>
          <td class="n">${r.top3Rate != null ? (100 * r.top3Rate).toFixed(1) + '%' : ''}</td><td class="n">${r.baselineTop3Rate != null ? (100 * r.baselineTop3Rate).toFixed(1) + '%' : ''}</td></tr>`).join('')}</tbody></table>
        <button class="btn plain sm" id="btCsv" style="margin-top:10px">Download (CSV)</button>`;
      $('#btCsv').onclick = () => csv(`backtest-${n}.csv`, ['game', 'draws', 'matched_per_draw', 'chance_matched', 'exact_wins', 'chance_exact', 'top3_rate', 'chance_top3'],
        rep.map(r => [r.game, r.tested, r.hitsPerDraw, r.baselineHitsPerDraw, Math.round(r.exactRate * r.tested), r.baselineExactRate * r.tested, r.top3Rate ?? '', r.baselineTop3Rate ?? '']));
    };
    w.postMessage({ type: 'backtest', rows, n });
  };
}

const TABS = { overview, sponsors: sponsorsTab, settings, players: playersTab, predictions: predictionsTab };
gate();
