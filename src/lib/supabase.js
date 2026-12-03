import { createClient } from '@supabase/supabase-js';

const supabaseUrl =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL) ||
  'https://dthbtvdnzaphyfkeqxfv.supabase.co';

const supabaseAnonKey =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY) ||
  'sb_publishable_3RsibVlv-EA8LybfsHJzvA_y4Yc9yn6';

export const supabaseProjectRef = new URL(supabaseUrl).hostname.split('.')[0];
export const supabaseProjectStorageKey = (key) => `${key}:${supabaseProjectRef}`;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
