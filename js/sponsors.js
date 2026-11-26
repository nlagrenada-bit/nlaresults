// js/sponsors.js - sponsor carousel. Shown only when switched on from the
// private settings page; the database itself hides sponsors while it is off.
import { appDb, esc, track, getSettings, $ } from './core.js';

let sponsorsPromise;
function loadSponsors() {
  if (!sponsorsPromise) sponsorsPromise = (async () => {
    if (!appDb) return [];
    const settings = await getSettings();
    if (settings.sponsors_enabled !== true) return [];
    const { data, error } = await appDb.from('sponsors')
      .select('id,name,tagline,cta_label,link_url,image_url,bg_color,text_color,placement,sort_order')
      .order('sort_order', { ascending: true });
    return error ? [] : data;
  })();
  return sponsorsPromise;
}

/** Fill a placeholder (#sponsors-home etc.) with a carousel for that placement. */
export async function mountSponsors(placement) {
  const host = document.getElementById(`sponsors-${placement}`);
  if (!host || host.dataset.mounted) return;
  const list = (await loadSponsors()).filter(s => s.placement === 'all' || s.placement === placement);
  if (!list.length) { host.hidden = true; return; }
  host.dataset.mounted = '1';
  host.hidden = false;
  const secs = Math.max(3, Number((await getSettings()).sponsor_seconds) || 6);

  host.innerHTML = `
    <div class="sp-frame" role="region" aria-roledescription="carousel" aria-label="Sponsors">
      <span class="sp-label">Sponsored</span>
      <div class="sp-track">${list.map((s, i) => `
        <a class="sp-slide${s.image_url ? ' has-img' : ''}" role="group" aria-roledescription="slide"
           aria-label="${i + 1} of ${list.length}: ${esc(s.name)}"
           href="${esc(s.link_url || '#')}" target="_blank" rel="sponsored noopener" data-id="${s.id}"
           style="background:${esc(s.bg_color)};color:${esc(s.text_color)}" ${i ? 'tabindex="-1"' : ''}>
          ${s.image_url ? `<img class="bg" src="${esc(s.image_url)}" alt="" loading="lazy">` : ''}
          <div>
            <h3>${esc(s.name)}</h3>
            ${s.tagline ? `<p>${esc(s.tagline)}</p>` : ''}
            ${s.link_url ? `<span class="btn gold sm">${esc(s.cta_label || 'Visit sponsor')}</span>` : ''}
          </div>
        </a>`).join('')}
      </div>
      ${list.length > 1 ? `<button class="sp-nav prev" aria-label="Previous sponsor">&#8249;</button>
      <button class="sp-nav next" aria-label="Next sponsor">&#8250;</button>` : ''}
    </div>
    ${list.length > 1 ? `<div class="sp-dots">${list.map((s, i) =>
      `<button aria-label="Show ${esc(s.name)}" ${i ? '' : 'aria-current="true"'}></button>`).join('')}</div>` : ''}`;

  const track_ = host.querySelector('.sp-track');
  const slides = [...host.querySelectorAll('.sp-slide')];
  const dots = [...host.querySelectorAll('.sp-dots button')];
  let idx = 0, timer = null, paused = false;

  const impression = () => {
    const s = list[idx];
    const rect = host.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < innerHeight && !document.hidden)
      track('sponsor_impression', { sponsor: s.id, view: placement, once: true });
  };
  const go = (n) => {
    idx = (n + list.length) % list.length;
    track_.style.transform = `translateX(${-100 * idx}%)`;
    slides.forEach((el, i) => el.tabIndex = i === idx ? 0 : -1);
    dots.forEach((d, i) => d.toggleAttribute('aria-current', i === idx));
    impression();
  };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const start = () => { if (list.length > 1 && !reduce) { clearInterval(timer); timer = setInterval(() => !paused && go(idx + 1), secs * 1000); } };

  host.querySelector('.sp-nav.prev')?.addEventListener('click', () => go(idx - 1));
  host.querySelector('.sp-nav.next')?.addEventListener('click', () => go(idx + 1));
  dots.forEach((d, i) => d.addEventListener('click', () => go(i)));
  host.addEventListener('mouseenter', () => paused = true);
  host.addEventListener('mouseleave', () => paused = false);
  host.addEventListener('focusin', () => paused = true);
  host.addEventListener('focusout', () => paused = false);
  slides.forEach(el => el.addEventListener('click', (e) => {
    if (el.getAttribute('href') === '#') { e.preventDefault(); return; }
    track('sponsor_click', { sponsor: el.dataset.id, view: placement });
  }));
  // swipe
  let x0 = null;
  track_.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; paused = true; }, { passive: true });
  track_.addEventListener('touchend', e => {
    if (x0 != null) { const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) go(idx + (dx < 0 ? 1 : -1)); }
    x0 = null; paused = false;
  });
  new IntersectionObserver(es => es.forEach(en => en.isIntersecting && impression()), { threshold: .5 }).observe(host);
  start();
}

/** Announcement bar at the very top, set from the private settings page. */
export async function mountAnnouncement() {
  const a = (await getSettings()).announcement;
  const el = $('#announce');
  if (!a || !a.enabled || !a.text) { el.hidden = true; return; }
  el.innerHTML = a.link && /^https?:\/\//.test(a.link)
    ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.text)}</a>` : esc(a.text);
  el.hidden = false;
}
