// js/config.js
// The ONLY file you need to edit to connect the site. Keep a copy of your
// filled-in version: future site updates will not overwrite this file.

window.SIL_CONFIG = {
  brand: 'Spicy Numbers',
  brandShort: 'Spicy Numbers',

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
    url: 'https://api.pitchboard.dev',   // e.g. 'https://abcdefghijklmnop.supabase.co'
    key: 'sb_publishable_GaVqaLrPrk9ymftgSA3nlQ_EIcHvXpj',   // e.g. 'sb_publishable_...'
  },

  // 3) Browser push alerts: the PUBLIC half of your VAPID key pair.
  //    The private half goes in Netlify as VAPID_PRIVATE_KEY (never here).
  vapidPublicKey: 'BPh6cTQoZyCcI49aytRvYct28WJ6IA-C6CKkbAap8E1eG9DEV2cj9agPgg3yXN-YgHvOpWuFohWbLDorbZa6NV4',

  // 4) Android app download offered to Android visitors.
  androidApk: '/app/spicy-numbers.apk',

  // Optional: mark a Multi-X 10X promotion as running, so the guide says so from the
  // first draw. true = all Multi-X games, or a list such as ['play_way'].
  // The Multi-X switch on the private settings page (/admin/, Site switches) is easier
  // and takes priority. Leave this null to detect the promotion from recent 10X results.
  multixPromo: null,
};
