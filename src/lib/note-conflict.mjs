// Old queued items have no baseline; preserve their previous timestamp check.
export function isNoteConflict(item, local, cloud, before) {
  if(item.noteConflict)return true;
  if(!local||!cloud||local.body===cloud.body)return false;
  if(item.noteBase!==undefined)return item.noteBase===null||item.noteBase.body!==cloud.body;
  return Boolean(before&&before.body!==cloud.body&&Date.parse(cloud.updatedAt)>Date.parse(before.updatedAt));
}
