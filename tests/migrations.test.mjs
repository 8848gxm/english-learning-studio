import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const migrationFiles = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .filter(name => name.endsWith('.sql'))
  .sort();

const migrations = new Map(migrationFiles.map(name => [
  name,
  readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'),
]));
const allSql = [...migrations.values()].join('\n').toLowerCase();

test('every RLS and Storage policy can be safely recreated by its migration', () => {
  let policyCount = 0;

  for (const file of migrationFiles) {
    const sql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8');
    const statements = /\b(drop policy if exists|create policy)\s+"([^"]+)"\s+on\s+([\w.]+)/gi;
    const preparedDrops = new Set();

    for (const match of sql.matchAll(statements)) {
      const [, operation, name, table] = match;
      const key = `${table.toLowerCase()}::${name}`;

      if (operation.toLowerCase().startsWith('drop')) {
        preparedDrops.add(key);
        continue;
      }

      policyCount += 1;
      assert.ok(preparedDrops.has(key), `${file}: CREATE POLICY "${name}" on ${table} needs a matching earlier DROP POLICY IF EXISTS`);
      preparedDrops.delete(key);
    }
  }

  assert.equal(policyCount, 21, 'update the expected policy count when migrations change');
});

test('study tables restrict reads and writes to the authenticated owner', () => {
  const expected = {
    study_notes: ['select', 'insert', 'update'],
    unit_progress: ['select', 'insert', 'update'],
    study_attachments: ['select', 'insert', 'update', 'delete'],
    study_books: ['select', 'insert', 'update', 'delete'],
    study_attachment_deletions: ['select', 'insert', 'update'],
  };

  for (const [table, operations] of Object.entries(expected)) {
    assert.match(allSql, new RegExp(`alter table public\\.${table} enable row level security`), `${table} must have RLS enabled`);
    for (const operation of operations) {
      assert.match(
        allSql,
        new RegExp(`create policy "[^"]+" on public\\.${table}\\s+for ${operation} to authenticated`),
        `${table} must define an authenticated ${operation} policy`,
      );
    }
  }

  for (const table of ['study_notes', 'unit_progress', 'study_attachments', 'study_books', 'study_attachment_deletions']) {
    const policies = allSql.match(new RegExp(`create policy "[^"]+" on public\\.${table}[^;]+`, 'g')) ?? [];
    assert.ok(policies.length > 0, `${table} must have policies`);
    for (const policy of policies) assert.match(policy, /auth\.uid\(\)\s*=\s*user_id/, `${table} policy must scope rows to auth.uid()`);
  }
});

test('screenshot storage is private, bounded, and scoped by the owner folder', () => {
  const setup = migrations.get('001_study_sync.sql').toLowerCase();
  assert.match(setup, /values\s*\('study-screenshots'\s*,\s*'study-screenshots'\s*,\s*false\s*,\s*31457280/);
  assert.match(setup, /array\s*\['image\/png'\s*,\s*'image\/jpeg'\s*,\s*'image\/webp'\]/);

  const policies = allSql.match(/create policy "[^"]+" on storage\.objects[^;]+/g) ?? [];
  assert.equal(policies.length, 4, 'read, insert, update, and delete policies are required');
  for (const policy of policies) {
    assert.match(policy, /bucket_id\s*=\s*'study-screenshots'/);
    assert.match(policy, /storage\.foldername\(name\)\)\[1\]\s*=\s*auth\.uid\(\)::text/);
  }
});

test('stale note, progress, and catalog updates have database triggers', () => {
  const migration = migrations.get('004_prevent_stale_writes.sql').toLowerCase();
  assert.match(migration, /old\.updated_at\s*>\s*new\.updated_at\s+then\s+return old/);
  assert.match(migration, /old\.last_studied\s*>\s*new\.last_studied\s+then\s+return old/);

  for (const table of ['study_notes', 'unit_progress', 'study_books']) {
    assert.match(migration, new RegExp(`create trigger ${table}_keep_newer\\s+before update on public\\.${table}\\s+for each row execute function public\\.keep_newer_study_record`));
  }
  assert.match(migration, /jsonb_agg\(selected\.unit/);
  assert.match(migration, /jsonb_array_elements/);
});

test('attachment migration changes the primary key to owner and screenshot ID', () => {
  const migration = migrations.get('005_attachment_owner_key.sql').toLowerCase();
  assert.match(migration, /drop constraint if exists study_attachments_pkey/);
  assert.match(migration, /primary key\s*\(user_id\s*,\s*id\)/);
  assert.match(migration, /begin\s*;/);
  assert.match(migration, /commit\s*;/);
});
