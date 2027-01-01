import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function compile(source, injected) {
  const exports = {};
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  new Function('exports', ...Object.keys(injected), code)(exports, ...Object.values(injected));
  return exports;
}

test('duplicate stats in one inbound use the same winner for single and batch usage', () => {
  const s = fs.readFileSync('src/lib/reseller-helpers.ts', 'utf8');
  const { canonicalUserUsage, canonicalUsageByEmail } = compile(
    s.slice(0, s.indexOf('import { db }')) +
    s.slice(s.indexOf('export function canonicalUsageByEmail'), s.indexOf('/**\n * اعتبارسنجی تخصیص')),
    {},
  );
  const panels = [{ panelId:'one', inbounds:[{clientStats:[
    {email:'fixture',up:1,down:0},{email:'fixture',up:4,down:1},
  ]}]}];
  assert.equal(canonicalUserUsage(panels,'fixture').usedBytes,5);
  assert.equal(canonicalUsageByEmail(panels).get('fixture').usedBytes,5);
});

test('overlapping readers share a slow flight and reuse completion briefly; mutation invalidates it', async () => {
  const s = fs.readFileSync('src/lib/panel-manager.ts','utf8');
  let generation = 0, now = 100, calls = 0, resolve;
  let remote = new Promise(r=>resolve=r);
  const api = compile(s.slice(s.indexOf('type Flight ='),s.indexOf('export async function getPanelInbounds(')), {
    globalThis:{}, Date:{now:()=>now}, inventoryGeneration:()=>generation,
    getAllPanels:async()=>[{id:'test',active:true,updatedAt:new Date(1)}],
    getAllPanelInboundsFresh:()=>{calls++;return remote},
  });
  const a=api.getAllPanelInbounds();await Promise.resolve();await Promise.resolve();
  now+=2000;
  const b=api.getAllPanelInbounds();await Promise.resolve();await Promise.resolve();
  assert.equal(calls,1);
  resolve({ok:true,panels:[],errors:[]});
  assert.equal((await a).ok,true);assert.equal((await b).ok,true);
  await api.getAllPanelInbounds();assert.equal(calls,1);
  generation++;
  remote=Promise.resolve({ok:true,panels:[],errors:[]});
  await api.getAllPanelInbounds();assert.equal(calls,2);
});

test('observation pages cover 101 owners and 2001 customers with one discovery and one final usage read; failures are isolated', async () => {
  const owners=Array.from({length:101},(_,i)=>({id:'owner-'+String(i).padStart(3,'0'),username:'fixture-'+i,active:true}));
  const users=Array.from({length:2001},(_,i)=>({id:'user-'+String(i).padStart(4,'0'),resellerId:owners[100].id,email:'fixture-'+i,
    subId:'sub-'+i,panelId:'panel',inboundIds:'[1]',trafficGB:10,createdAt:new Date(1)}));
  const map=new Map(), measured=new Set();
  let snapshots=0, recovered=0, audited=0, reconciled=0;
  const settings={
    upsert:async ({where,create,update})=>{
      const item=map.has(where.key)?{...map.get(where.key),...update}:create;
      map.set(where.key,item);if(where.key.startsWith('history:'))measured.add(where.key);return item;
    },
    findUnique:async ({where})=>map.get(where.key)||null,
    findUniqueOrThrow:async ({where})=>map.get(where.key),
    updateMany:async ({where,data})=>{const current=map.get(where.key);if(!current||current.value!==where.value)return {count:0};map.set(where.key,{...current,...data});return {count:1};},
  };
  const page=(rows,query)=>{const index=query.cursor?rows.findIndex(row=>row.id===query.cursor.id)+1:0;return rows.slice(index,index+query.take)};
  const db={
    setting:settings,
    reseller:{findMany:async query=>page(owners,query)},
    resellerUser:{
      count:async()=>users.length,
      findMany:async query=>query.where.id?users.filter(row=>query.where.id.in.includes(row.id)&&row.resellerId===query.where.resellerId):
        page(users.filter(row=>row.resellerId===query.where.resellerId),query),
    },
    operationJournal:{count:async()=>0,findMany:async()=>[]},
    $executeRaw:async (_sql,key,value,updatedAt,leaseKey,leaseValue,expires)=>{
      if(map.get(leaseKey)?.value!==leaseValue || expires<=Date.now())return 0;
      await settings.upsert({where:{key},create:{key,value,updatedAt},update:{value,updatedAt}});
      return 1;
    },
  };
  const snapshot={ok:true,panels:[{panelId:'panel',inbounds:[{id:1,clients:users.map(u=>({email:u.email,subId:u.subId,id:u.id})),
    clientStats:users.map(u=>({email:u.email,up:0,down:0,total:10*2**30,expiryTime:2000000000000,enable:true}))}]}]};
  const scope=compile(fs.readFileSync('src/lib/bridge-snapshot.ts','utf8'),{});
  const mocks={
    './db':{db},
    './membership-state':{readMembershipPage:async()=>new Map()},
    './observation-health':compile(fs.readFileSync('src/lib/observation-health.ts','utf8'),{console:{warn:()=>{}}}),
    'node:crypto':{randomUUID:()=> 'lease-test'},
    './customer-model':{nextUsageObservation:(_prev,_used,at)=>({observedAt:at})},
    './customer-management':{CUSTOMER_ACTIVE:['PENDING','RUNNING','PARTIAL','NEEDS_REPAIR'],customerHistory:async()=>null,customerHistoryKey:id=>'history:'+id,parseSetting:(value,fallback)=>{try{return JSON.parse(value)}catch{return fallback}}},
    './reseller-helpers':{canonicalUserUsage:()=>({usedBytes:0}),withResellerLock:async(_id,fn)=>fn()},
    './accounting-ops':{getRequiredUserPanelIds:async()=>({ok:true,panelIds:['panel']}),confirmQueuedUserUpdates:async()=>{},
      continuePendingDestructiveOperations:async id=>{recovered++;if(id===owners[1].id)throw Error('fixture failure')}},
    './panel-manager':{getPrimaryPanel:async()=>({id:'panel'}),getAllPanelInboundsFresh:async()=>{
      snapshots++;
      if (snapshots === 1) return {ok:true,panels:[]}; // discovery never supplies a usage reading
      assert.equal(recovered,101);
      return snapshot;
    }},
    './telegram':{sendThresholdAlerts:async()=>{}},
    './reseller-ownership':{isAdminManagedReseller:async()=>false},
    './user-create':{confirmQueuedCreations:async()=>({registered:0,confirmed:0})},
    './inbound-revocation':{grantAuditIndex:panels=>panels,needsGrantReconciliation:async(id,primary,index)=>{
      assert.equal(primary,'panel');assert.equal(index.length,0);audited++;
      return id===owners[2].id;
    },reconcileInboundRevocations:async id=>{assert.equal(id,owners[2].id);reconciled++;}},
    './retained-accounting':{retainDetachedAccounting:async panels=>panels},
    './bridge-snapshot':scope,
  };
  const {collectCustomerObservations}=compile(fs.readFileSync('src/lib/customer-observations.ts','utf8'),{require:name=>mocks[name],console:{warn:()=>{}}});
  const result=await collectCustomerObservations();
  assert.equal(snapshots,2);
  assert.equal(audited,100);
  assert.equal(reconciled,1);
  assert.equal(recovered,101);
  assert.equal(result.observed,2001);
  assert.equal(measured.size,2001);
  assert.equal(JSON.parse(map.get('customerObservationHealth').value).incident.issues[0].username,'fixture-1');
  assert.equal(result.failures,1);
  assert.equal(map.get('customerObservationLease').value,'0');
});

test('auto-renewal selection scopes duplicate emails and resolves legacy primary references', async () => {
  const helper=fs.readFileSync('src/lib/reseller-helpers.ts','utf8');
  const {parseInboundRefs,canonicalUsageByEmail}=compile(
    helper.slice(helper.indexOf('export function parseInboundRefs'),helper.indexOf('export function stringifyInboundRefs'))+
    helper.slice(helper.indexOf('export function canonicalUsageByEmail'),helper.indexOf('/**\n * اعتبارسنجی تخصیص')),
    {},
  );
  const {scopeBridgeBundles}=compile(fs.readFileSync('src/lib/bridge-snapshot.ts','utf8'),{});
  const candidates=[
    {id:'a',resellerId:'owner-a',email:'shared',subId:'sub-a',trafficGB:5,inboundIds:'[1]',panelId:''},
    {id:'b',resellerId:'owner-b',email:'shared',subId:'sub-b',trafficGB:5,inboundIds:'[1]',panelId:'second'},
    {id:'c',resellerId:'owner-c',email:'expired',subId:'sub-c',trafficGB:5,inboundIds:'[1]',panelId:'second'},
  ];
  const sample=(user,bytes,expiryTime)=>({client:{email:user.email,subId:user.subId,id:user.id,expiryTime},stat:{email:user.email,up:bytes,down:0,total:5*2**30,expiryTime,enable:true}});
  const a=sample(candidates[0],5*2**30,0),b=sample(candidates[1],1,0),c=sample(candidates[2],0,Date.now()-1);
  const panels=[
    {panelId:'primary',inbounds:[{clients:[a.client],clientStats:[a.stat]}]},
    {panelId:'second',inbounds:[{clients:[b.client,c.client],clientStats:[b.stat,c.stat]}]},
  ];
  const called=[];
  const mocks={
    './db':{db:{operationJournal:{findMany:async()=>[]},setting:{findMany:async()=>candidates.map(u=>({key:'renew:'+u.id,value:'plan'}))},resellerUser:{findMany:async()=>candidates}}},
    './accounting-ops':{renewUserByJournal:async (owner,email)=>called.push([owner,email])},
    './panel-manager':{getAllPanelInboundsFresh:async()=>({ok:true,panels}),getPrimaryPanel:async()=>({id:'primary'})},
    './reseller-helpers':{parseInboundRefs,canonicalUsageByEmail},
    './renewal-plan':{AUTO_RENEWAL_PREFIX:'renew:',readAutoRenewal:()=>({enabled:true}),readRenewalJournal:()=>null,renewalCap:()=>false},
    './operation-installation':{operationInstallation:()=> 'fixture-installation'},
    './bridge-snapshot':{scopeBridgeBundles},'./queued-update':{updateMetadata:()=>({})},
  };
  const {recoverCustomerRenewals}=compile(fs.readFileSync('src/lib/auto-renewal.ts','utf8'),{require:name=>mocks[name],console:{warn:()=>{}}});
  await recoverCustomerRenewals();
  assert.deepEqual(called.sort(),[['owner-a','shared'],['owner-c','expired']]);
});
