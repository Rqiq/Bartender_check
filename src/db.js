import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

export const MANAGER_IDS = new Set(
  (process.env.MANAGER_IDS || "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter(Boolean)
);
