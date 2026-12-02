// js/account.js - player sign-in, alert choices, saved numbers, device alerts.
import { GAMES, GAME_ORDER } from './engine.mjs';
import { C, appDb, NATIVE, IN_APP, IS_ANDROID, APK_URL, PLATFORM, $, esc, toast, track, getSettings } from './core.js';

let user = null;
let profile = null;
let recovering = false;   // arrived from a "reset password" email link
const authListeners = new Set();
export const currentUser = () => user;
export const currentProfile = () => profile;
export function onAuth(fn) { authListeners.add(fn); fn(user, profile); }
const emit = () => authListeners.forEach(fn => fn(user, profile));

export async function initAuth() {
  if (!appDb) { emit(); return; }
  const { data } = await appDb.auth.getSession();
  user = data.session?.user || null;
  if (user) await loadProfile();
  emit();
  syncNative();   // keep the phone's background checker matched to the account on every launch
  appDb.auth.onAuthStateChange(async (event, session) => {
    const was = user?.id;
    user = session?.user || null;
    if (user && user.id !== was) await loadProfile();
    if (!user) profile = null;
    if (event === 'PASSWORD_RECOVERY') { recovering = true; location.hash = '#/account'; }
    emit();
    syncNative();
    if (location.hash.startsWith('#/account')) renderAccount();
  });
}

async function loadProfile() {
  const { data } = await appDb.from('player_profiles').select('*').eq('user_id', user.id).maybeSingle();
  profile = data || { user_id: user.id, alerts_enabled: true, alert_games: [...GAME_ORDER], saved_numbers: [] };
  if (!data) await appDb.from('player_profiles').upsert(profile);
  if (profile.last_platform !== PLATFORM)
    appDb.from('player_profiles').update({ last_platform: PLATFORM }).eq('user_id', user.id).then(() => {});
}

async function saveProfile(patch) {
  Object.assign(profile, patch, { updated_at: new Date().toISOString() });
  const { error } = await appDb.from('player_profiles').update(patch).eq('user_id', user.id);
  if (error) { toast('That change did not save. Check your connection and try again.'); return false; }
  syncNative();
  return true;
}

/** Keep the Android app's background alert checker in step with the account. */
function syncNative() {
  if (!NATIVE) return;
  const on = !!(user && profile && profile.alerts_enabled);
  try {
    NATIVE.setAlerts(JSON.stringify({ enabled: on, games: on ? profile.alert_games : [], email: user?.email || '' }));
  } catch (e) { console.warn(e); }
}

/* ------------------------------------------------------------ web push */
function b64ToBytes(s) {
  const pad = '='.repeat((4 - s.length % 4) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function deviceAlertState() {
  if (NATIVE) {
    try { return JSON.parse(NATIVE.getAlertState()); } catch { return { permission: 'default' }; }
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return { permission: 'unsupported' };
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && await reg.pushManager.getSubscription();
  return { permission: Notification.permission, subscribed: !!sub };
}
async function enableDeviceAlerts() {
  if (NATIVE) {
    NATIVE.requestNotificationPermission();
    syncNative();
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window))
    throw new Error(/iPhone|iPad/.test(navigator.userAgent)
      ? 'On iPhone, tap Share then "Add to Home Screen", open the site from there, and try again.'
      : 'This browser cannot receive alerts. Try Chrome, Edge or Firefox.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings, then try again.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(C.vapidPublicKey) });
  const j = sub.toJSON();
  const { error } = await appDb.from('push_subscriptions').upsert({
    user_id: user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
    user_agent: navigator.userAgent.slice(0, 200),
  }, { onConflict: 'endpoint' });
  if (error) throw new Error('Alerts were allowed but could not be registered. Please try again.');
}
async function disableDeviceAlerts() {
  if (NATIVE) { syncNative(); return; }
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = reg && await reg.pushManager.getSubscription();
  if (sub) {
    await appDb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
    await sub.unsubscribe();
  }
}
// Called by the Android app after the permission prompt closes.
window.onNativePermission = () => { if (location.hash.startsWith('#/account')) renderAccount(); };

/* -------------------------------------------------------------- views */
const root = () => $('#accountRoot');

export async function renderAccount() {
  if (!appDb) {
    root().innerHTML = `<div class="panel panel-pad empty"><b>Player accounts are coming soon</b>
      Results, predictions and stats are open to everyone without an account.</div>`;
    return;
  }
  if (!user) return renderSignedOut();
  if (recovering) return renderSetPassword();
  return renderSignedIn();
}

function renderSetPassword() {
  root().innerHTML = `
    <form class="panel panel-pad" id="pwForm" style="max-width:480px">
      <h2 style="margin-top:0">Set a new password</h2>
      <div class="field"><label for="pw1">New password (8 or more characters)</label>
        <input id="pw1" type="password" autocomplete="new-password" required minlength="8"></div>
      <button class="btn red" type="submit" style="margin-top:16px">Save new password</button>
      <div id="pwMsg" aria-live="polite"></div>
    </form>`;
  $('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await appDb.auth.updateUser({ password: $('#pw1').value });
    if (error) { $('#pwMsg').innerHTML = `<p class="msg err">${esc(friendly(error))}</p>`; return; }
    recovering = false;
    toast('New password saved');
    renderAccount();
  };
}

function renderSignedOut() {
  root().innerHTML = `
    <div class="sec-head"><div><h2>Your account</h2>
      <p>A free account lets you choose which games send you alerts, and save the numbers you play.</p></div></div>
    <div class="auth-grid">
      <form class="panel panel-pad" id="signinForm">
        <h3 style="margin-top:0">Sign in</h3>
        <div class="field"><label for="siEmail">Email</label><input id="siEmail" type="email" autocomplete="email" required></div>
        <div class="field" style="margin-top:12px"><label for="siPass">Password</label><input id="siPass" type="password" autocomplete="current-password" required minlength="8"></div>
        <div class="hero-actions" style="margin-top:16px">
          <button class="btn red" type="submit">Sign in</button>
          <button class="btn plain sm" type="button" id="forgotBtn">Forgot password</button>
        </div>
        <div id="siMsg" aria-live="polite"></div>
      </form>
      <form class="panel panel-pad" id="signupForm">
        <h3 style="margin-top:0">Create a free account</h3>
        <div class="field"><label for="suName">First name</label><input id="suName" autocomplete="given-name" maxlength="60"></div>
        <div class="field" style="margin-top:12px"><label for="suEmail">Email</label><input id="suEmail" type="email" autocomplete="email" required></div>
        <div class="field" style="margin-top:12px"><label for="suPass">Password (8 or more characters)</label><input id="suPass" type="password" autocomplete="new-password" required minlength="8"></div>
        <label style="display:flex;gap:10px;margin-top:14px;font-size:14.5px;align-items:flex-start">
          <input type="checkbox" id="suAge" required style="width:20px;height:20px;margin-top:2px">
          <span>I am 18 or older and I understand this site is independent of the NLA.</span></label>
        <button class="btn harbour" type="submit" style="margin-top:16px">Create account</button>
        <div id="suMsg" aria-live="polite"></div>
      </form>
    </div>
    ${appCard()}`;

  $('#signinForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('#siMsg');
    const { error } = await appDb.auth.signInWithPassword({ email: $('#siEmail').value.trim(), password: $('#siPass').value });
    msg.innerHTML = error ? `<p class="msg err">${esc(friendly(error))}</p>` : '';
    if (!error) toast('Signed in');
  };
  $('#forgotBtn').onclick = async () => {
    const email = $('#siEmail').value.trim();
    const msg = $('#siMsg');
    if (!email) { msg.innerHTML = '<p class="msg err">Enter your email address first, then tap Forgot password.</p>'; return; }
    const { error } = await appDb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/#/account' });
    msg.innerHTML = error ? `<p class="msg err">${esc(friendly(error))}</p>`
      : '<p class="msg ok">Check your email for a link to set a new password.</p>';
  };
  $('#signupForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('#suMsg');
    const { data, error } = await appDb.auth.signUp({
      email: $('#suEmail').value.trim(), password: $('#suPass').value,
      options: { data: { display_name: $('#suName').value.trim() }, emailRedirectTo: location.origin + '/#/account' },
    });
    if (error) { msg.innerHTML = `<p class="msg err">${esc(friendly(error))}</p>`; return; }
    track('signup');
    msg.innerHTML = data.session ? '<p class="msg ok">Account created. Welcome!</p>'
      : '<p class="msg ok">Almost done. We sent you an email: tap the link in it to confirm, then sign in here.</p>';
  };
}

function friendly(err) {
  const m = String(err.message || err);
  if (/invalid login/i.test(m)) return 'That email and password do not match. Check them, or tap Forgot password.';
  if (/not confirmed/i.test(m)) return 'Please confirm your email first. Look for our message in your inbox or spam folder.';
  if (/already registered/i.test(m)) return 'There is already an account with that email. Sign in instead.';
  if (/rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  return m;
}

function appCard() {
  if (IN_APP) return '';
  return `<div class="panel panel-pad app-card get-app" style="margin-top:20px">
    <img class="icon" src="/assets/icons/icon-192.png" alt="">
    <div style="flex:1;min-width:220px"><b>Get the Android app</b><br>
      <span class="note">Alerts arrive even when the app is closed. Install, open, and sign in with this account. ${IS_ANDROID ? '' : 'Open this page on your Android phone to install. '}iPhone app coming soon.</span></div>
    <a class="btn red" href="${esc(APK_URL)}" download="spicy-numbers.apk" onclick="window.__silTrack&&window.__silTrack('download')">Download app</a></div>`;
}

async function renderSignedIn() {
  const settings = await getSettings();
  const name = profile?.display_name || user.email.split('@')[0];
  const dev = await deviceAlertState();
  const deviceOn = NATIVE ? dev.permission === 'granted' && dev.enabled : dev.subscribed && dev.permission === 'granted';
  const saved = Array.isArray(profile.saved_numbers) ? profile.saved_numbers : [];

  root().innerHTML = `
    <div class="sec-head"><div><h2>Hello, ${esc(name)}</h2><p>Signed in as ${esc(user.email)}</p></div>
      <button class="btn plain sm" id="signOut">Sign out</button></div>

    <div class="auth-grid">
      <div class="panel panel-pad">
        <h3 style="margin-top:0">Result alerts</h3>
        ${settings.alerts_enabled === false ? '<p class="msg err">Alerts are paused for maintenance. Your choices are saved.</p>' : ''}
        <div class="toggle"><div><b>Send me alerts</b><br><span class="note">When a new result is posted for a game you pick below.</span></div>
          <label class="switch"><input type="checkbox" id="alMaster" ${profile.alerts_enabled ? 'checked' : ''} aria-label="Send me alerts"><span></span></label></div>
        ${GAME_ORDER.map(g => `
          <div class="toggle"><span class="game-tag g-${g}">${GAMES[g].name}</span>
            <label class="switch"><input type="checkbox" data-game="${g}" ${profile.alert_games.includes(g) ? 'checked' : ''}
              ${profile.alerts_enabled ? '' : 'disabled'} aria-label="Alerts for ${GAMES[g].name}"><span></span></label></div>`).join('')}
      </div>

      <div class="panel panel-pad">
        <h3 style="margin-top:0">This ${IN_APP ? 'phone' : 'device'}</h3>
        ${deviceBlock(dev, deviceOn)}
        <div id="devMsg" aria-live="polite"></div>

        <h3 style="margin-top:26px">Saved numbers</h3>
        <p class="note" style="margin-top:0">Save the numbers you play, then check them in one tap.</p>
        <div id="savedList">${saved.length ? saved.map((s, i) => `
          <div class="match"><span class="game-tag g-${esc(s.game)}" style="min-width:120px">${esc(GAMES[s.game]?.short || s.game)}</span>
            <span class="balls">${s.nums.split(' ').map(n => `<span class="ball xs g-${esc(s.game)}">${esc(n)}</span>`).join('')}</span>
            <span style="margin-left:auto;display:flex;gap:8px">
              <a class="btn plain sm" href="#/?check=${encodeURIComponent(s.game + ':' + s.nums)}">Check</a>
              <button class="btn plain sm" data-del="${i}" aria-label="Remove saved numbers">Remove</button></span></div>`).join('')
          : '<p class="note">No saved numbers yet. Use Check my numbers on the home page, then tap Save.</p>'}</div>
      </div>
    </div>

    <details class="how" style="margin-top:24px"><summary>Delete my account</summary>
      <p class="note">This removes your account, alert choices and saved numbers. It cannot be undone.</p>
      <button class="btn plain sm" id="delAcct">Delete my account</button></details>
    ${appCard()}`;

  $('#signOut').onclick = async () => {
    if (!NATIVE) await disableDeviceAlerts().catch(() => {});
    await appDb.auth.signOut();
    toast('Signed out');
  };
  $('#alMaster').onchange = async (e) => {
    await saveProfile({ alerts_enabled: e.target.checked });
    track(e.target.checked ? 'alerts_on' : 'alerts_off');
    renderAccount();
  };
  root().querySelectorAll('input[data-game]').forEach(inp => inp.onchange = async () => {
    const games = [...root().querySelectorAll('input[data-game]:checked')].map(i => i.dataset.game);
    await saveProfile({ alert_games: games });
    toast('Alert choices saved');
  });
  root().querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    const list = saved.filter((_, i) => i !== Number(b.dataset.del));
    await saveProfile({ saved_numbers: list });
    renderAccount();
  });
  $('#devOn')?.addEventListener('click', async () => {
    const msg = $('#devMsg');
    try {
      await enableDeviceAlerts();
      if (!profile.alerts_enabled) await saveProfile({ alerts_enabled: true });
      track('alerts_on');
      msg.innerHTML = '<p class="msg ok">Alerts are on for this device.</p>';
      setTimeout(renderAccount, 1200);
    } catch (err) { msg.innerHTML = `<p class="msg err">${esc(err.message)}</p>`; }
  });
  $('#devOff')?.addEventListener('click', async () => {
    await disableDeviceAlerts();
    toast('Alerts turned off for this device');
    renderAccount();
  });
  $('#devTest')?.addEventListener('click', () => { NATIVE?.checkNow(); toast('Checking for new results now'); });
  $('#delAcct').onclick = async () => {
    if (!confirmDelete()) return;
    await disableDeviceAlerts().catch(() => {});
    const { error } = await appDb.rpc('delete_my_account');
    if (error) { toast('The account could not be deleted. Please try again.'); return; }
    await appDb.auth.signOut();
    toast('Your account has been deleted');
  };
}

function confirmDelete() {
  const ans = prompt('Type DELETE to remove your account permanently.');
  return ans && ans.trim().toUpperCase() === 'DELETE';
}

function deviceBlock(dev, on) {
  if (dev.permission === 'unsupported')
    return `<p class="note">${/iPhone|iPad/.test(navigator.userAgent)
      ? 'On iPhone, alerts work after you add this site to your Home Screen (Share, then Add to Home Screen) and open it from there.'
      : 'This browser cannot show alerts. Chrome, Edge and Firefox can.'}</p>`;
  if (on) return `<p><span class="chip ok">Alerts on</span></p>
      <p class="note">${IN_APP ? 'The app checks for new results in the background, about every 15 minutes, even when closed.' : 'This browser will show an alert when a new result is posted.'}</p>
      <div class="hero-actions">${NATIVE ? '<button class="btn plain sm" id="devTest">Check now</button>' : ''}
      ${NATIVE ? '' : '<button class="btn plain sm" id="devOff">Turn off on this device</button>'}</div>`;
  if (dev.permission === 'denied')
    return `<p><span class="chip">Blocked</span></p><p class="note">Notifications are blocked. ${IN_APP
      ? 'Open your phone Settings, then Apps, Spicy Numbers, Notifications, and allow them.'
      : 'Allow notifications for this site in your browser settings, then reload.'}</p>`;
  return `<p class="note">Alerts are not on for this ${IN_APP ? 'phone' : 'browser'} yet.</p>
    <button class="btn red" id="devOn">Turn on alerts here</button>`;
}

/** Save a line of numbers from the checker. */
export async function saveNumbers(game, nums) {
  if (!appDb) return toast('Accounts are not available yet');
  if (!user) { location.hash = '#/account'; toast('Sign in to save your numbers'); return; }
  const list = Array.isArray(profile.saved_numbers) ? profile.saved_numbers : [];
  if (list.some(s => s.game === game && s.nums === nums)) return toast('Already saved');
  if (list.length >= 30) return toast('You can save up to 30 lines');
  if (await saveProfile({ saved_numbers: [...list, { game, nums }] })) toast('Numbers saved to your account');
}
