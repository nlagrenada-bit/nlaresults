// js/config.js
// The ONLY file you need to edit to connect the site. Keep a copy of your
// filled-in version: future site updates will not overwrite this file.

window.SIL_CONFIG = {
  brand: 'Spice Isle Lottery Insights',
  brandShort: 'Lottery Insights',

  // 1) Draw results: your existing Results Desk project, read-only public views.
  //    The publishable key can only read public_results and public_archive.
  results: {
    url: 'https://wynigmiquitkuujgviqg.supabase.co',
    key: 'sb_publishable_jzLBo2aJLtJ2jx4uAM4dVQ_qDmLlCZd',
  },

  // 2) Player app: the NEW, separate Supabase project (sign-in, alerts,
  //    sponsors, settings, reporting). Paste its Project URL and publishable
  //    (anon) key here. Until you do, the site still works: sign-in, alerts and
  //    sponsors simply stay hidden.
  app: {
    url: 'https://api.wsko.win',   // e.g. 'https://abcdefghijklmnop.supabase.co'
    key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzkxOTAwNzgwLCJleHAiOjE5NDk1ODA3ODB9.03raBcrVtUqUIbB1nZpf_NTb3-hlcbkV0wvO59X91Tg',   // e.g. 'sb_publishable_...'
  },
  

  // 3) Browser push alerts: the PUBLIC half of your VAPID key pair.
  //    The private half goes in Netlify as VAPID_PRIVATE_KEY (never here).
  vapidPublicKey: 'BPh6cTQoZyCcI49aytRvYct28WJ6IA-C6CKkbAap8E1eG9DEV2cj9agPgg3yXN-YgHvOpWuFohWbLDorbZa6NV4',

  // 4) Android app download offered to Android visitors.
  androidApk: '/app/lottery-insights.apk',
};
