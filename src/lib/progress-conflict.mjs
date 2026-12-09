const sameValue=(a,b)=>a?.page===b?.page&&a?.percent===b?.percent;

export function isProgressConflict(item,local,cloud,before){
  if(item.progressConflict)return true;
  if(!local||!cloud||sameValue(local,cloud))return false;
  if(item.progressBase!==undefined)return item.progressBase===null||!sameValue(item.progressBase,cloud);
  return Boolean(before&&!sameValue(before,cloud)&&Date.parse(cloud.lastStudied)>Date.parse(before.lastStudied));
}
