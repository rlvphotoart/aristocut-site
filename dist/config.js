// Aristocut — public client settings for Contul meu and /staff.
// Values from Supabase → Project Settings → API Keys (project "aristocut", Frankfurt).
// Both are PUBLIC by design (the anon / publishable key only works through Row Level Security).
// Never put the service_role / secret key here.
window.ARISTOCUT_CONFIG = {
  supabaseUrl: 'https://acsdgzkqitjlvmcsxiav.supabase.co',
  supabaseAnonKey: 'sb_publishable_NIM57ScvuWqkTsqoK-TpUQ_ClSbC0Ok',
  privacyVersion: '2026-12',
};
