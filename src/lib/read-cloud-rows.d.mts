import type { SupabaseClient } from '@supabase/supabase-js';
export function readCloudRows(client: SupabaseClient, table: string, columns: string, key: string, userId: string): Promise<Record<string, any>[]>;
