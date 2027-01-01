import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDisplayCache, readDisplayEntry, clearDisplayCache } from '../src/lib/display-cache.ts';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const options={deadlineMs:15,freshMs:100,maxAgeMs:1000,retryMs:30};
test('long running read stays single flight even beyond freshness interval',async()=>{
 const cache=createDisplayCache();let calls=0,resolve;const loader=()=>{calls++;return new Promise(r=>{resolve=r;});};
 const a=await readDisplayEntry(cache,'panel',loader,options);assert.equal(a.pending,true);assert.equal(a.value,undefined);
 await sleep(110);const b=await readDisplayEntry(cache,'panel',loader,options);assert.equal(calls,1);assert.equal(b.pending,true);
 resolve({usage:8});await sleep(0);const c=await readDisplayEntry(cache,'panel',loader,options);assert.equal(c.value.usage,8);assert.equal(c.pending,false);
});
test('stale last known good value remains available during refresh and failure',async()=>{
 const cache=createDisplayCache();await readDisplayEntry(cache,'panel',()=>Promise.resolve(42),options);
 await sleep(105);const r=await readDisplayEntry(cache,'panel',()=>Promise.reject(Error('offline')),options);
 assert.equal(r.value,42);assert.equal(r.stale,true);await sleep(0);
 const failed=await readDisplayEntry(cache,'panel',()=>{throw Error('should wait before retry');},options);assert.equal(failed.value,42);assert.equal(failed.error,'offline');assert.ok(failed.failedAt>0);
 const again=await readDisplayEntry(cache,'panel',()=>{throw Error('still cooling down');},options);assert.equal(again.failedAt,failed.failedAt);
});
test('cache invalidation never publishes an old in-flight result',async()=>{
 const cache=createDisplayCache();let resolve;await readDisplayEntry(cache,'panel',()=>new Promise(r=>{resolve=r;}),options);
 clearDisplayCache(cache);resolve('old');await sleep(0);
 const r=await readDisplayEntry(cache,'panel',()=>Promise.resolve('new'),options);assert.equal(r.value,'new');
});

test('catalog refresh waits for a verified replacement and shares the flight', async()=>{
 const cache=createDisplayCache(), opts={...options,freshMs:1,deadlineMs:100,awaitRefresh:true};
 await readDisplayEntry(cache,'catalog',async()=>['old'],opts);
 await sleep(8);
 let calls=0;
 const read=()=>readDisplayEntry(cache,'catalog',async()=>{calls++;await sleep(12);return ['new']},opts);
 const entries=await Promise.all([read(),read(),read()]);
 assert.equal(calls,1);
 for(const entry of entries){assert.deepEqual(entry.value,['new']);assert.equal(entry.pending,false)}
});
test('failed catalog reads keep stale data ineligible and do not invent a successful empty catalog',async()=>{
 const cache=createDisplayCache(),opts={...options,freshMs:1,awaitRefresh:true};
 await readDisplayEntry(cache,'catalog',async()=>['old'],opts);
 await sleep(8);
 const next=await readDisplayEntry(cache,'catalog',async()=>{throw Error('offline')},opts);
 assert.equal(next.stale,true);assert.equal(next.pending,false);assert.equal(next.error,'offline');
});

test('meter can warm UI but cannot republish a pre-mutation or superseded inventory', async () => {
  const { sharedDisplayCache, inventoryGeneration, publishDisplayEntry } = await import('../src/lib/display-cache.ts');
  const cache = sharedDisplayCache();
  const key = 'demo:1', gen = inventoryGeneration(), start = Date.now()-50;
  publishDisplayEntry(key,'now',start,gen);
  publishDisplayEntry(key,'old',start-10,gen);
  const first=await readDisplayEntry(cache,key,async()=>assert.fail('duplicate fetch'),{...options,freshMs:30000});
  assert.equal(first.value,'now');
  assert.equal(first.observedAt,start);
  clearDisplayCache(cache);
  publishDisplayEntry(key,'pre-write',Date.now(),gen);
  publishDisplayEntry(key,'slow',Date.now()-31000,inventoryGeneration());
  assert.equal(cache.entries.size,0);
  let resolve;
  await readDisplayEntry(cache,key,()=>new Promise(r=>{resolve=r}),options);
  publishDisplayEntry(key,'newest',Date.now(),inventoryGeneration());
  resolve('outdated');await sleep(0);
  assert.equal(cache.entries.get(key).value,'newest');
  clearDisplayCache(cache);
});

test('display readings stay owner-scoped, out-of-order safe and expire',async()=>{
 const { rememberUsage, lastUsage } = await import('../src/lib/display-cache.ts');
 const at=Date.now(), point={owner:'one',at,usedGB:2};
 rememberUsage('test',point);
 rememberUsage('test',{owner:'one',at:at-1,usedGB:1});
 rememberUsage('test',{owner:'one',at,usedGB:NaN});
 assert.deepEqual(lastUsage('test','one',at+1),point);
 assert.equal(lastUsage('test','two',at+1),undefined);
 assert.equal(lastUsage('test','one',at-1),undefined);
 assert.equal(lastUsage('test','one',at+3600000),undefined);
});
