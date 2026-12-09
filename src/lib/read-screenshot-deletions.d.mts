import type { SupabaseClient } from '@supabase/supabase-js';
export function readScreenshotDeletions(client: SupabaseClient, userId: string): Promise<string[]>;
