// Aristocut — public client settings for Contul meu and /staff.
// Replace the two placeholders with the values from Supabase → Project Settings → API (see SETUP.md).
// Both are PUBLIC by design (the anon / publishable key only works through Row Level Security).
// Never put the service_role / secret key here.
window.ARISTOCUT_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseAnonKey: 'YOUR-SUPABASE-ANON-OR-PUBLISHABLE-KEY',
  privacyVersion: '2026-12'
};
