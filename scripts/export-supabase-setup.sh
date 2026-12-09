#!/bin/sh
set -eu

project_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
migration_dir="$project_dir/supabase/migrations"

for name in \
  001_study_sync.sql \
  002_catalog_sync.sql \
  003_attachment_delete.sql \
  004_prevent_stale_writes.sql \
  005_attachment_owner_key.sql \
  006_screenshot_tombstones.sql \
  007_note_compare_and_swap.sql \
  008_require_conditional_note_writes.sql \
  009_note_monotonic_versions.sql \
  010_progress_conditional_writes.sql
do
  file="$migration_dir/$name"
  if [ ! -f "$file" ]; then
    printf 'Missing Supabase migration: %s\n' "$file" >&2
    exit 1
  fi
  printf '\n-- ===== BEGIN %s =====\n' "$name"
  cat "$file"
  printf '\n-- ===== END %s =====\n' "$name"
done
