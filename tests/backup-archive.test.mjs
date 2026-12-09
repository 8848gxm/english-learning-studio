import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { strToU8, zipSync } from 'fflate';
import { createBackupArchive, readBackupArchive } from '../src/lib/backup-archive.mjs';

const catalog = [{ id: 'b1', title: 'Sample', author: 'Demo', level: 'B1', progress: 0, units: [{ id: 'u1', title: 'Unit 1', subtitle: '', lessons: [] }] }];

test('restores a small archive with ZIP64 local headers and data descriptors', async () => {
  // Generated with Python zipfile, force_zip64=True, using a non-seekable output.
  const bytes = await readFile(new URL('./fixtures/forced-zip64.zip', import.meta.url));
  const restored = await readBackupArchive(new Blob([bytes]));
  assert.equal(restored.resources.length, 1);
  assert.equal(await restored.resources[0].blob.text(), 'example');
});

test('backup ZIP round-trips catalog, notes, progress and binary media', async () => {
  const original = new Uint8Array([0, 1, 2, 127, 255, 10]);
  const created = await createBackupArchive({
    books: catalog,
    notes: [{ id: 'n1', unitId: 'u1', body: 'review', updatedAt: '2026-10-28T00:00:00Z' }],
    progress: [{ unitId: 'u1', percent: 45, page: 9, lastStudied: '2026-10-28T00:00:00Z' }],
    resources: [{ id: 'r1', unitId: 'u1', name: 'lesson.pdf', kind: 'pdf', mime: 'application/pdf', blob: new Blob([original]), createdAt: '2026-10-28T00:00:00Z' }],
  });
  const decoded = await readBackupArchive(created.blob);
  assert.equal(decoded.manifest.books[0].title, 'Sample');
  assert.equal(decoded.manifest.notes[0].body, 'review');
  assert.equal(decoded.manifest.progress[0].page, 9);
  assert.deepEqual(new Uint8Array(await decoded.resources[0].blob.arrayBuffer()), original);
});

test('rejects a file that is not a ZIP archive', async () => {
  await assert.rejects(readBackupArchive(new Blob(['not a zip file'])), /有效的 ZIP/);
});

test('rejects an archive whose central directory or end record is truncated', async () => {
  const archive=await createBackupArchive({books:catalog,notes:[],progress:[],resources:[]});
  for(const missing of [1,22,40]) {
    await assert.rejects(readBackupArchive(archive.blob.slice(0,archive.blob.size-missing)),/不完整或目录损坏/);
  }
});

test('rejects a damaged central directory and a mismatched directory CRC', async () => {
  const archive=await createBackupArchive({books:catalog,notes:[],progress:[],resources:[]});
  const original=new Uint8Array(await archive.blob.arrayBuffer());
  const offset=new DataView(original.buffer).getUint32(original.length-6,true);
  const badSignature=original.slice();badSignature[offset]=0;
  await assert.rejects(readBackupArchive(new Blob([badSignature])),/目录损坏/);
  const badCrc=original.slice();badCrc[offset+16]^=1;
  await assert.rejects(readBackupArchive(new Blob([badCrc])),/中央目录与文件内容不一致/);
});

test('checks ZIP64 end records and their directory offsets', async () => {
  const archive=await createBackupArchive({books:catalog,notes:[],progress:[],resources:[]});
  const original=new Uint8Array(await archive.blob.arrayBuffer()),pos=original.length-22;
  const old=new DataView(original.buffer),extra=new Uint8Array(76),v=new DataView(extra.buffer);
  v.setUint32(0,0x06064b50,true);v.setBigUint64(4,44n,true);v.setUint16(12,45,true);v.setUint16(14,45,true);
  v.setBigUint64(24,BigInt(old.getUint16(pos+8,true)),true);v.setBigUint64(32,BigInt(old.getUint16(pos+10,true)),true);
  v.setBigUint64(40,BigInt(old.getUint32(pos+12,true)),true);v.setBigUint64(48,BigInt(old.getUint32(pos+16,true)),true);
  v.setUint32(56,0x07064b50,true);v.setBigUint64(64,BigInt(pos),true);v.setUint32(72,1,true);
  const end=original.slice(pos);const endView=new DataView(end.buffer);endView.setUint16(8,0xffff,true);endView.setUint16(10,0xffff,true);endView.setUint32(12,0xffffffff,true);endView.setUint32(16,0xffffffff,true);
  const zip64=new Blob([original.slice(0,pos),extra,end]);
  assert.equal((await readBackupArchive(zip64)).manifest.books[0].title,'Sample');
  v.setBigUint64(48,1n,true);
  await assert.rejects(readBackupArchive(new Blob([original.slice(0,pos),extra,end])),/不完整或目录损坏/);
});

test('backup preserves historical notes sharing a unit without losing either record', async () => {
  const notes=[
    {id:'n1',unitId:'u1',body:'earlier',updatedAt:'2026-10-28T00:00:00Z'},
    {id:'n2',unitId:'u1',body:'later',updatedAt:'2026-10-29T00:00:00Z'},
  ];
  const archive=await createBackupArchive({books:catalog,notes,progress:[],resources:[]});
  const restored=await readBackupArchive(archive.blob);
  assert.deepEqual(restored.manifest.notes,notes);
});

test('backup preserves a pending cloud note conflict and rejects malformed conflict metadata', async () => {
  const notes=[{id:'local',unitId:'u1',body:'offline draft',updatedAt:'2026-10-28T00:00:00Z'}];
  const noteConflicts=[{unitId:'u1',cloudNote:{id:'backup-cloud:u1',unitId:'u1',body:'cloud version',updatedAt:'2026-10-29T00:00:00Z'}}];
  const archive=await createBackupArchive({books:catalog,notes,progress:[],resources:[],noteConflicts});
  const restored=await readBackupArchive(archive.blob);
  assert.deepEqual(restored.manifest.noteConflicts,noteConflicts);
  await assert.rejects(createBackupArchive({books:catalog,notes,progress:[],resources:[],noteConflicts:[{...noteConflicts[0],unitId:'unknown'}]}),/冲突数据无效/);
  await assert.rejects(createBackupArchive({books:catalog,notes,progress:[],resources:[],noteConflicts:[...noteConflicts,...noteConflicts]}),/冲突数据无效/);
});

test('backup preserves progress conflicts and rejects mismatched units', async () => {
  const progress=[{unitId:'u1',page:7,percent:25,lastStudied:'2026-10-28T00:00:00Z'}];
  const progressConflicts=[{unitId:'u1',cloudProgress:{unitId:'u1',page:9,percent:30,lastStudied:'2026-10-29T00:00:00Z'}}];
  const archive=await createBackupArchive({books:catalog,notes:[],progress,resources:[],progressConflicts});
  assert.deepEqual((await readBackupArchive(archive.blob)).manifest.progressConflicts,progressConflicts);
  await assert.rejects(createBackupArchive({books:catalog,notes:[],progress,resources:[],progressConflicts:[{...progressConflicts[0],unitId:'other'}]}),/进度冲突数据无效/);
});

test('classic ZIP capacity is checked before reading oversized media', async () => {
  let reads=0;
  const item=size=>({id:'r1',unitId:'u1',name:'large.mp4',kind:'video',mime:'video/mp4',createdAt:'2026-10-29T00:00:00Z',blob:{size,stream(){reads++;throw new Error('must not read')} }});
  await assert.rejects(createBackupArchive({books:catalog,notes:[],progress:[],resources:[item(0xffffffff)]}),/ZIP 格式限制/);
  await assert.rejects(createBackupArchive({books:catalog,notes:[],progress:[],resources:[item(0x80000000),{...item(0x80000000),id:'r2'}]}),/ZIP 格式限制/);
  await assert.rejects(createBackupArchive({books:catalog,notes:[],progress:[],resources:[item(0xfffffffe-100)]}),/完整备份超过/);
  await assert.rejects(createBackupArchive({books:catalog,notes:[],progress:[],resources:Array(0xfffe).fill(null)}),/资源数量超过/);
  assert.equal(reads,0);
});

test('export rejects a manifest too large for its own restore reader', async () => {
  await assert.rejects(createBackupArchive({
    books:catalog,resources:[],progress:[],
    notes:[{id:'n',unitId:'u1',body:'x'.repeat(16*1024*1024),updatedAt:'2026-10-29T00:00:00Z'}],
  }),/备份清单超过允许大小/);
});

test('export rejects an incomplete resource stream', async () => {
  const blob={size:10,stream:()=>new ReadableStream({start(controller){controller.enqueue(new Uint8Array([1]));controller.close()}})};
  await assert.rejects(createBackupArchive({books:catalog,notes:[],progress:[],resources:[{id:'r',unitId:'u1',name:'file.pdf',kind:'pdf',mime:'application/pdf',createdAt:'2026-10-29T00:00:00Z',blob}]}),/资源读取不完整/);
});

test('ZIP preflight accounts for UTF-8 names and every entry overhead', async () => {
  const archive=await createBackupArchive({books:catalog,notes:[],progress:[],resources:[
    {id:'r',unitId:'u1',name:'课堂 音频.wav',kind:'audio',mime:'audio/wav',createdAt:'2026-10-29T00:00:00Z',blob:new Blob([new Uint8Array([1,2,3])])},
  ]});
  const encoder=new TextEncoder(), manifestBytes=encoder.encode(JSON.stringify(archive.manifest)).length;
  const nameBytes=encoder.encode(archive.manifest.resources[0].path).length;
  const predicted=22+manifestBytes+92+2*encoder.encode('manifest.json').length+3+92+2*nameBytes;
  assert.equal(archive.blob.size,predicted);
  assert.deepEqual(new Uint8Array(await (await readBackupArchive(archive.blob)).resources[0].blob.arrayBuffer()),new Uint8Array([1,2,3]));
});

test('restore stops reading when a resource exceeds its manifest size', async () => {
  const manifest={format:'english-learning-studio-backup',formatVersion:1,appVersion:'0.1.1',createdAt:'2026-10-29T00:00:00Z',books:[],notes:[],progress:[],resources:[
    {id:'r',unitId:'u1',name:'file.bin',kind:'pdf',mime:'application/pdf',createdAt:'2026-10-29T00:00:00Z',size:1,crc32:'00000000',path:'resources/file.bin'},
  ]};
  const archive=zipSync({'manifest.json':strToU8(JSON.stringify(manifest)),'resources/file.bin':new Uint8Array(50000)},{level:0});
  let offset=0,cancelled=false;
  const blob={size:archive.length,slice:(...args)=>new Blob([archive]).slice(...args),stream:()=>new ReadableStream({
    pull(controller){if(offset>=archive.length){controller.close();return}const end=Math.min(offset+64,archive.length);controller.enqueue(archive.slice(offset,end));offset=end},
    cancel(){cancelled=true},
  })};
  await assert.rejects(readBackupArchive(blob),/资源校验失败/);
  assert.ok(offset<archive.length,'reader should stop before consuming the oversized resource');
  assert.equal(cancelled,true);
});

test('does not export an archive that its own restore validator would reject', async () => {
  await assert.rejects(createBackupArchive({
    books: catalog,
    notes: [],
    progress: [{ unitId: 'u1', percent: 120, page: 0, lastStudied: '2026-10-29T00:00:00.000Z' }],
    resources: [],
  }), /进度数据无效/);
});

test('rejects backup manifests that could break the workspace or cloud constraints', async () => {
  const base = {
    format: 'english-learning-studio-backup', formatVersion: 1, appVersion: '0.1.1', createdAt: '2026-10-29T00:00:00.000Z',
    books: [], notes: [], progress: [], resources: [],
  };
  const invalidManifests = [
    { manifest: { ...base, books: [{ id: 'b1', title: 'Book', units: [] }] }, error: /教材目录无效/ },
    { manifest: { ...base, notes: [
      { id: 'same', unitId: 'u1', body: 'first', updatedAt: '2026-10-29T00:00:00.000Z' },
      { id: 'same', unitId: 'u2', body: 'second', updatedAt: '2026-10-29T00:00:00.000Z' },
    ] }, error: /重复的笔记 ID/ },
    { manifest: { ...base, progress: [{ unitId: 'u1', percent: 101, page: 1, lastStudied: '2026-10-29T00:00:00.000Z' }] }, error: /进度数据无效/ },
    { manifest: { ...base, progress: [{ unitId: 'u1', percent: 40, page: 0, lastStudied: '2026-10-29T00:00:00.000Z' }] }, error: /进度数据无效/ },
    { manifest: { ...base, notes: [{ id: 'n1', unitId: 'u1', body: 'note', updatedAt: 'not-a-date' }] }, error: /笔记数据无效/ },
  ];

  for (const { manifest, error } of invalidManifests) {
    const archive = new Blob([zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)) })], { type: 'application/zip' });
    await assert.rejects(readBackupArchive(archive), error);
  }
});
