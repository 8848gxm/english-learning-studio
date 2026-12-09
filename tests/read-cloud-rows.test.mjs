import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {readCloudRows} from '../src/lib/read-cloud-rows.mjs';

test('actual Supabase client pages a capped account-scoped query to completion',async()=>{
 const source=['a','b','c','d','e'].map(unit_id=>({unit_id,body:unit_id}));let calls=0;
 const fetch=async(input,init)=>{calls++;const url=new URL(String(input));assert.equal(url.searchParams.get('user_id'),'eq.owner');assert.equal(url.searchParams.get('order'),'unit_id.asc');assert.match(new Headers(init.headers).get('prefer'),/count=exact/);const after=url.searchParams.get('unit_id')?.slice(3);const matched=source.filter(row=>!after||row.unit_id>after);const page=matched.slice(0,2);return new Response(JSON.stringify(page),{headers:{'content-type':'application/json','content-range':page.length?`0-${page.length-1}/${matched.length}`:`*/${matched.length}`}})};
 const client=createClient('https://example.invalid','fake-key',{global:{fetch},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 assert.deepEqual(await readCloudRows(client,'study_notes','unit_id,body','unit_id','owner'),source);assert.equal(calls,4);
});
test('a later page error or truncated empty response never returns a partial snapshot',async()=>{
 for(const mode of ['failure','empty','duplicate']){let calls=0;const client={from(){const q={select(){return this},eq(){return this},order(){return this},limit(){return this},gt(){return this},then(resolve,reject){calls++;const response=calls===1?{data:[{id:'a'}],count:2,error:null}:mode==='failure'?{data:null,count:null,error:new Error('page failed'),status:503}:mode==='empty'?{data:[],count:1,error:null}:{data:[{id:'a'}],count:1,error:null};return Promise.resolve(response).then(resolve,reject)}};return q}};await assert.rejects(readCloudRows(client,'t','id','id','owner'))}
});
