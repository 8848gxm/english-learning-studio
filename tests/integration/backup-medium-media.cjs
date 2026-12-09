// Exercise a moderately sized synthetic file, never actual user materials.
const {chromium}=require(process.env.ELS_TEST_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
const url=new URL(process.env.ELS_TEST_APP_URL||'http://127.0.0.1:5173/');
if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new Error('Loopback test server required');
const size=64*1024*1024;
async function digestInWorkspace(page,name){return page.evaluate(name=>new Promise((resolve,reject)=>{const req=indexedDB.open('english-learning-studio');req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction('resources','readonly'),get=tx.objectStore('resources').getAll();tx.oncomplete=async()=>{try{const row=get.result.find(item=>item.name===name);if(!row)throw Error('test media not found');const hash=await crypto.subtle.digest('SHA-256',await row.blob.arrayBuffer());resolve({size:row.blob.size,sha256:[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('')})}catch(e){reject(e)}finally{db.close()}};tx.onerror=()=>reject(tx.error)}}),name)}
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--autoplay-policy=no-user-gesture-required'],...(process.env.ELS_TEST_BROWSER?{executablePath:process.env.ELS_TEST_BROWSER}:{})});
 try{
  const a=await browser.newContext({acceptDownloads:true}),source=await a.newPage();await source.goto(url.href);
  await source.locator('.continue-info .primary-button').click();
  await source.locator('#resource-input').evaluate((input,size)=>{const bytes=new Uint8Array(size);const view=new DataView(bytes.buffer);const ascii=(offset,text)=>{for(let i=0;i<text.length;i++)bytes[offset+i]=text.charCodeAt(i)};ascii(0,'RIFF');view.setUint32(4,size-8,true);ascii(8,'WAVE');ascii(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);ascii(36,'data');view.setUint32(40,size-44,true);for(let i=44;i<bytes.length;i++)bytes[i]=(i*31+(i>>>16))&255;const list=new DataTransfer();list.items.add(new File([bytes],'synthetic-medium-audio.wav',{type:'audio/wav'}));input.files=list.files;input.dispatchEvent(new Event('change',{bubbles:true}));},size);
  await source.locator('.resource-row').filter({hasText:'synthetic-medium-audio.wav'}).waitFor({timeout:60000});
  const before=await digestInWorkspace(source,'synthetic-medium-audio.wav');assert.equal(before.size,size);
  await source.locator('aside').getByRole('button',{name:'设置与同步'}).click();
  const [download]=await Promise.all([source.waitForEvent('download',{timeout:120000}),source.getByRole('button',{name:'下载完整备份'}).click()]);const backup=await download.path();assert.ok(backup);
  const b=await browser.newContext(),target=await b.newPage();target.on('dialog',dialog=>void dialog.accept());await target.goto(url.href);
  await target.locator('aside').getByRole('button',{name:'设置与同步'}).click();
  await target.locator('input[accept=".zip,application/zip"]').setInputFiles(backup);
  await target.getByText('恢复完成',{exact:false}).waitFor({timeout:120000});
  const after=await digestInWorkspace(target,'synthetic-medium-audio.wav');assert.deepEqual(after,before);
  await target.locator('.recent-units button').filter({hasText:'The way we live'}).click();
  await target.locator('.resource-row').filter({hasText:'synthetic-medium-audio.wav'}).locator('.resource-name').click();
  const audio=target.locator('.audio-preview audio');await audio.waitFor();
  await target.waitForFunction(()=>{const a=document.querySelector('.audio-preview audio');return a&&Number.isFinite(a.duration)&&a.duration>2000},null,{timeout:30000});
  await audio.evaluate(element=>element.play());
  await target.waitForFunction(()=>document.querySelector('.audio-preview audio')?.currentTime>0.1,null,{timeout:15000});
  console.log(`PASS: 64 MiB synthetic WAV exported, restored and played in isolated Edge; SHA-256 ${after.sha256} matched.`);
  await b.close();await a.close();
 }finally{await browser.close()}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
