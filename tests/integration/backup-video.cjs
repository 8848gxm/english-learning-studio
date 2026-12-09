// Real browser-generated video; isolated contexts and loopback only.
const {chromium}=require(process.env.ELS_TEST_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
const url=new URL(process.env.ELS_TEST_APP_URL||'http://127.0.0.1:5173/');
if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new Error('Loopback test server required');
async function savedBytes(page,name){return page.evaluate(name=>new Promise((resolve,reject)=>{const req=indexedDB.open('english-learning-studio');req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction('resources','readonly'),get=tx.objectStore('resources').getAll();tx.oncomplete=async()=>{try{const row=get.result.find(item=>item.name===name);if(!row)throw Error('video missing');resolve([...new Uint8Array(await row.blob.arrayBuffer())])}catch(error){reject(error)}finally{db.close()}};tx.onerror=()=>reject(tx.error)}}),name)}
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--autoplay-policy=no-user-gesture-required'],...(process.env.ELS_TEST_BROWSER?{executablePath:process.env.ELS_TEST_BROWSER}:{})});
 try{
  const a=await browser.newContext({acceptDownloads:true}),source=await a.newPage();await source.goto(url.href);
  await source.locator('.continue-info .primary-button').click();
  const mediaName=process.env.ELS_TEST_MP4?'mdn-sample.mp4':'synthetic-video.webm';
  const recorded=process.env.ELS_TEST_MP4 ? (await source.locator('#resource-input').setInputFiles({name:mediaName,mimeType:'video/mp4',buffer:require('node:fs').readFileSync(process.env.ELS_TEST_MP4)}),require('node:fs').statSync(process.env.ELS_TEST_MP4).size) : await source.locator('#resource-input').evaluate(async input=>{
   const canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;const ctx=canvas.getContext('2d');
   if(!ctx||!canvas.captureStream||!window.MediaRecorder)throw Error('browser recording is unavailable');
   const stream=canvas.captureStream(15),recorder=new MediaRecorder(stream,{mimeType:'video/webm'}),parts=[];
   recorder.ondataavailable=event=>{if(event.data.size)parts.push(event.data)};
   const finished=new Promise((resolve,reject)=>{recorder.onstop=resolve;recorder.onerror=()=>reject(Error('recording failed'))});
   recorder.start();let frame=0;const timer=setInterval(()=>{ctx.fillStyle=frame++%2?'#268060':'#e5b860';ctx.fillRect(0,0,160,90)},60);
   await new Promise(resolve=>setTimeout(resolve,1400));clearInterval(timer);recorder.stop();await finished;stream.getTracks().forEach(track=>track.stop());
   const file=new File(parts,'synthetic-video.webm',{type:'video/webm'});const transfer=new DataTransfer();transfer.items.add(file);input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return file.size;
  });
  assert.ok(recorded>0);await source.locator('.resource-row').filter({hasText:mediaName}).waitFor();const before=await savedBytes(source,mediaName);
  await source.locator('aside').getByRole('button',{name:'设置与同步'}).click();
  const [download]=await Promise.all([source.waitForEvent('download'),source.getByRole('button',{name:'下载完整备份'}).click()]);const backup=await download.path();assert.ok(backup);
  const b=await browser.newContext(),target=await b.newPage();target.on('dialog',dialog=>void dialog.accept());await target.goto(url.href);
  await target.locator('aside').getByRole('button',{name:'设置与同步'}).click();await target.locator('input[accept=".zip,application/zip"]').setInputFiles(backup);
  await target.getByText('恢复完成',{exact:false}).waitFor({timeout:30000});assert.deepEqual(await savedBytes(target,mediaName),before);
  await target.locator('.recent-units button').filter({hasText:'The way we live'}).click();
  await target.locator('.resource-row').filter({hasText:mediaName}).locator('.resource-name').click();
  const video=target.locator('.media-modal video');await video.waitFor();await video.evaluate(element=>element.play());
  await target.waitForFunction(()=>document.querySelector('.media-modal video')?.currentTime>0.1,null,{timeout:15000});
  console.log(`PASS: ${recorded}-byte ${mediaName} backed up and restored byte-for-byte; video playback advanced in isolated Edge.`);
  await b.close();await a.close();
 }finally{await browser.close()}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
