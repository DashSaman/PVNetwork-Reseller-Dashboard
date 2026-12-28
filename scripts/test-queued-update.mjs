import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hooks=registerHooks({resolve(s,c,next){return next(s.startsWith('./')&&c.parentURL?.includes('/src/lib/')&&!s.endsWith('.ts')?s+'.ts':s,c)}});
const {isSavedQueuedUpdate,nodesSynchronized,pendingReductionGB,QUOTA_SYNC_WAIT}=await import('../src/lib/queued-update.ts');
hooks.deregister();
const user={id:'u1',resellerId:'r1',email:'customer',trafficGB:50};
const meta={newTrafficGB:50,localCommitted:true,nativePending:true};
const journal={type:'UPDATE',status:'PARTIAL',userId:'u1',resellerId:'r1',email:'customer',reservedGB:0,metadata:JSON.stringify(meta)};
test('only a saved, fully paid ordinary update qualifies as background sync',()=>{
 assert.equal(isSavedQueuedUpdate(user,journal),true);
 for(const override of [{type:'CREATE'},{status:'RUNNING'},{userId:'u2'},{resellerId:'r2'},{email:'other'},{reservedGB:1},{metadata:'broken'},{metadata:'null'},{metadata:'[]'}])assert.equal(isSavedQueuedUpdate(user,{...journal,...override}),false);
 for(const change of [{newTrafficGB:40},{newTrafficGB:'50'},{localCommitted:false},{nativePending:false},{kind:'CUSTOMER_STATUS'},{bulkJobId:'batch'}])assert.equal(isSavedQueuedUpdate(user,{...journal,metadata:JSON.stringify({...meta,...change})}),false);
});
test('unknown, disabled, dirty and unreachable nodes cannot settle queued edits',()=>{
 const ready={id:1,enable:true,status:'online',configDirty:false};
 assert.equal(nodesSynchronized([ready]),true);
 for(const input of [null,{},[],[{}],[{...ready,status:'offline'}],[{...ready,enable:false}],[{...ready,configDirty:true}],[{...ready,configDirty:undefined}],[{...ready,children:{}}],[{...ready,children:[{...ready,id:2,status:'offline'}]}]])assert.equal(nodesSynchronized(input),false);
 assert.equal(nodesSynchronized([{...ready,children:[{...ready,id:2}]}]),true);
});

test('only an identity-bound, unreserved pending quota decrease can settle from readback',()=>{
 const tracked={...user,subId:'same',inboundIds:'[1,2]'};
 const row={...journal,accountingCommitted:false,lastError:QUOTA_SYNC_WAIT,metadata:JSON.stringify({newTrafficGB:40,localCommitted:false,nativePending:false})};
 assert.equal(pendingReductionGB(tracked,row),40);
 const proof={newTrafficGB:40,quotaOnly:true,oldTrafficGB:50,expectedSubId:'same',expectedRefs:'[1,2]'};
 assert.equal(pendingReductionGB(tracked,{...row,metadata:JSON.stringify(proof)}),40);
 for(const malformed of [null, '{}', 'broken', JSON.stringify({newTrafficGB:40,localCommitted:true,nativePending:false}),JSON.stringify({newTrafficGB:40,localCommitted:false,nativePending:false,quotaOnly:false}),JSON.stringify({newTrafficGB:40,localCommitted:false,nativePending:true})])
   assert.equal(pendingReductionGB(tracked,{...row,metadata:malformed}),undefined);
 for(const change of [{newTrafficGB:0},{newTrafficGB:51},{newTrafficGB:50},{newTrafficGB:-2},{expectedSubId:'foreign'},{expectedRefs:'[1]'},{oldTrafficGB:55},{localCommitted:true},{intent:'other'},{kind:'CUSTOMER_STATUS'},{bulkJobId:'other'}])
   assert.equal(pendingReductionGB(tracked,{...row,metadata:JSON.stringify({...proof,...change})}),undefined);
 for(const change of [{userId:'other'},{resellerId:'other'},{email:'other'},{reservedGB:1},{accountingCommitted:true},{lastError:'some other failure'},{type:'RESET'},{status:'SUCCESS'}])
   assert.equal(pendingReductionGB(tracked,{...row,...change}),undefined);
});
