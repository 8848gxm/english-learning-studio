import test from 'node:test';
import assert from 'node:assert/strict';
import { readScreenshotDeletions } from '../src/lib/read-screenshot-deletions.mjs';
import { createClient } from '@supabase/supabase-js';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function clientFor(rows, { cap=2, failAt=0, stalled=false, omitCount=false } = {}) {
  let calls=0;
  return { from(table) {
    assert.equal(table,'study_attachment_deletions');
    const query={ cursor:null, user:null,
      select(columns, options){assert.equal(columns,'attachment_id');assert.equal(options.count,'exact');return this},
      eq(field,value){assert.equal(field,'user_id');this.user=value;return this},
      not(field,op,value){assert.deepEqual([field,op,value],['deleted_at','is',null]);return this},
      order(field,options){assert.equal(field,'attachment_id');assert.equal(options.ascending,true);return this},
      limit(value){assert.equal(value,500);return this},
      gt(field,value){assert.equal(field,'attachment_id');this.cursor=value;return this},
      then(resolve,reject){
        calls++;
        if(calls===failAt)return Promise.resolve({data:null,error:new Error('page failed'),count:null,status:503}).then(resolve,reject);
        const matching=rows.filter(row=>row.user_id===this.user&&row.deleted_at&&(stalled||!this.cursor||row.attachment_id>this.cursor)).sort((a,b)=>a.attachment_id.localeCompare(b.attachment_id));
        return Promise.resolve({data:matching.slice(0,cap).map(({attachment_id})=>({attachment_id})),error:null,count:omitCount?null:matching.length}).then(resolve,reject);
      }
    };return query;
  }};
}
const rows=[1,2,3,4,5].map(n=>({user_id:'a',attachment_id:id(n),deleted_at:'2026-01-01'}));
rows.push({user_id:'b',attachment_id:id(6),deleted_at:'2026-01-01'},{user_id:'a',attachment_id:id(7),deleted_at:null});

test('reads all deletion markers despite a server cap below requested page size', async()=>{
  assert.deepEqual(await readScreenshotDeletions(clientFor(rows),'a'),[1,2,3,4,5].map(id));
});
test('rejects incomplete, failed or non-advancing reads rather than returning a partial list', async()=>{
  await assert.rejects(readScreenshotDeletions(clientFor(rows,{failAt:2}),'a'),/page failed/);
  await assert.rejects(readScreenshotDeletions(clientFor(rows,{stalled:true}),'a'),/顺序或标识无效/);
  await assert.rejects(readScreenshotDeletions(clientFor(rows,{omitCount:true}),'a'),/读取不完整/);
  await assert.rejects(readScreenshotDeletions(clientFor(rows,{cap:0}),'a'),/读取不完整/);
});
test('actual Supabase client sends scoped, ordered keyset queries and parses capped responses', async()=>{
  let calls=0;
  const fetch=async(input,init)=>{
    calls++;
    const url=new URL(String(input));
    assert.equal(url.pathname,'/rest/v1/study_attachment_deletions');
    assert.equal(url.searchParams.get('user_id'),'eq.a');
    assert.equal(url.searchParams.get('deleted_at'),'not.is.null');
    assert.equal(url.searchParams.get('order'),'attachment_id.asc');
    assert.match(new Headers(init.headers).get('prefer'),/count=exact/);
    const cursor=url.searchParams.get('attachment_id')?.slice(3);
    const matching=rows.filter(row=>row.user_id==='a'&&row.deleted_at&&(!cursor||row.attachment_id>cursor));
    const page=matching.slice(0,2).map(({attachment_id})=>({attachment_id}));
    return new Response(JSON.stringify(page),{status:200,headers:{'content-type':'application/json','content-range':page.length?`0-${page.length-1}/${matching.length}`:`*/${matching.length}`}});
  };
  const client=createClient('https://example.invalid','fake-public-key',{global:{fetch},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  assert.deepEqual(await readScreenshotDeletions(client,'a'),[1,2,3,4,5].map(id));
  assert.equal(calls,4);
});

test('missing deletion schema prompts a migration upgrade', async()=>{
  const client=clientFor(rows);const original=client.from;client.from=table=>{const query=original(table);query.then=(resolve,reject)=>Promise.resolve({data:null,error:{code:'PGRST205'},count:null,status:404}).then(resolve,reject);return query};
  await assert.rejects(readScreenshotDeletions(client,'a'),/迁移 006/);
});
