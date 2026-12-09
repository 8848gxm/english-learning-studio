export function mergeLatestByUnit(cloudRows, localRows, unitField, timeField) {
  const latest = new Map(cloudRows.map(row => [row[unitField], row]));
  for (const local of localRows) {
    const cloud = latest.get(local[unitField]);
    const localTime = Date.parse(String(local[timeField] ?? ''));
    const cloudTime = Date.parse(String(cloud?.[timeField] ?? ''));
    const localStamp = Number.isFinite(localTime) ? localTime : 0;
    const cloudStamp = Number.isFinite(cloudTime) ? cloudTime : 0;
    if (!cloud || localStamp >= cloudStamp) latest.set(local[unitField], local);
  }
  return [...latest.values()];
}

export function nextMonotonicTimestamp(previousTime, lastGenerated = 0, now = Date.now()) {
  const previous = Date.parse(String(previousTime ?? ''));
  const previousFloor = Number.isFinite(previous) ? previous + 1 : 0;
  return new Date(Math.max(now, lastGenerated + 1, previousFloor)).toISOString();
}

export function normalizePageNumber(value) {
  const page = Number(value);
  if (!Number.isFinite(page)) return 1;
  return Math.min(2147483647, Math.max(1, Math.trunc(page)));
}

export function matchesOutboxSnapshot(current, expected) {
  if (!current || !expected) return false;
  if (expected.revision) return current.revision === expected.revision;
  return !current.revision && current.updatedAt === expected.updatedAt;
}

export function mergeBookCatalog(cloudBooks, localBooks) {
  const merged = new Map(cloudBooks.map(book => [book.id, book]));
  for (const local of localBooks) {
    const cloud = merged.get(local.id);
    if (!cloud) { merged.set(local.id, local); continue; }
    const cloudTime = Date.parse(String(cloud.updatedAt ?? ''));
    const localTime = Date.parse(String(local.updatedAt ?? ''));
    const cloudStamp = Number.isFinite(cloudTime) ? cloudTime : 0;
    const localStamp = Number.isFinite(localTime) ? localTime : 0;
    const preferred = localStamp >= cloudStamp ? local : cloud;
    const units = new Map((cloud.units ?? []).map(unit => [unit.id, unit]));
    let addedUnit = false;
    for (const unit of local.units ?? []) {
      if (!units.has(unit.id)) { units.set(unit.id, unit); addedUnit = true; }
    }
    for (const unit of preferred.units ?? []) units.set(unit.id, unit);
    const updatedAt = addedUnit
      ? nextMonotonicTimestamp(localStamp >= cloudStamp ? local.updatedAt : cloud.updatedAt)
      : (localStamp >= cloudStamp ? local.updatedAt : cloud.updatedAt);
    merged.set(local.id, { ...preferred, units: [...units.values()], ...(updatedAt ? { updatedAt } : {}) });
  }
  return [...merged.values()];
}
