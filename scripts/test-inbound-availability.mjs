import test from 'node:test';
import assert from 'node:assert/strict';
import {inboundAvailable,inboundRuntimeAvailability,matchesLocalInbound} from '../src/lib/inbound-availability.ts';

const now=1793817000000;
const node={id:1,enable:true,status:'online',xrayState:'running',configDirty:false,lastHeartbeat:now/1000};
const health={observedAt:now,localRunning:true,nodes:[node]};
const local={id:1,enable:true,nodeId:null},remote={id:2,enable:true,nodeId:1};

test('only explicitly enabled inbounds with fresh runtime evidence are selectable',()=>{
 assert.equal(inboundAvailable(local,health,now),true);assert.equal(inboundAvailable(remote,health,now),true);
 for(const enable of [false,undefined,null,'true'])assert.equal(inboundAvailable({...local,enable},health,now),false);
 for(const h of [undefined,{...health,observedAt:now-10001},{...health,observedAt:now+30001},{...health,observedAt:NaN}])assert.equal(inboundAvailable(local,h,now),false);
 for(const nodeId of [undefined,0,-1,1.5,'1'])assert.equal(inboundAvailable({...remote,nodeId},health,now),false);
});
test('local runtime failure does not hide a healthy independent remote node',()=>{
 assert.equal(inboundAvailable(local,{...health,localRunning:false},now),false);
 assert.equal(inboundAvailable(remote,{...health,localRunning:false},now),true);
 assert.equal(inboundAvailable(local,{...health,nodes:null},now),true);
 assert.equal(inboundAvailable(remote,{...health,nodes:null},now),false);
});
test('offline, disabled, unsynchronized and stopped nodes fail closed',()=>{
 for(const patch of [{enable:false},{status:'offline'},{status:'unknown'},{xrayState:'stopped'},{xrayState:undefined},{configDirty:true},{configDirty:undefined}])assert.equal(inboundAvailable(remote,{...health,nodes:[{...node,...patch}]},now),false,JSON.stringify(patch));
});
test('heartbeat freshness is bounded and supports the native second and millisecond forms',()=>{
 assert.equal(inboundAvailable(remote,{...health,nodes:[{...node,lastHeartbeat:now}]},now),true);
 assert.equal(inboundAvailable(remote,{...health,nodes:[{...node,lastHeartbeat:(now-120000)/1000}]},now),true);
 for(const lastHeartbeat of [0,undefined,'online',NaN,(now-120001)/1000,(now+30001)/1000])assert.equal(inboundAvailable(remote,{...health,nodes:[{...node,lastHeartbeat}]},now),false,String(lastHeartbeat));
});
test('unknown or ambiguous direct node IDs cannot inherit a child node health',()=>{
 assert.equal(inboundAvailable(remote,{...health,nodes:[]},now),false);
 assert.equal(inboundAvailable(remote,{...health,nodes:[node,node]},now),false);
 for(const child of [{...node,transitive:true},{...node,parentGuid:'parent-guid'}]){
  assert.equal(inboundAvailable(remote,{...health,nodes:[child]},now),false);
  assert.equal(inboundAvailable(remote,{...health,nodes:[node,child]},now),true);
 }
});
test('a direct native node may name this controller as its parent',()=>{
 const scoped={...health,controllerGuid:'this-controller',nodes:[{...node,parentGuid:'this-controller'}]};
 assert.equal(inboundAvailable(remote,scoped,now),true);
 assert.equal(inboundAvailable(remote,{...scoped,controllerGuid:'other-controller'},now),false);
 assert.equal(inboundAvailable(remote,{...scoped,controllerGuid:undefined},now),false);
 assert.equal(inboundAvailable(remote,{...scoped,nodes:[{...node,parentGuid:'this-controller',transitive:true}]},now),false);
});

test('Benz on a running node with a fresh dirty config can be considered for verified queued creation only',()=>{
 const benz={id:147,enable:true,nodeId:6,tag:'in-25445-tcp',port:25445,protocol:'vless'};
 const dirty={...node,id:6,configDirty:true,parentGuid:'controller'};
 const observed={...health,controllerGuid:'controller',nodes:[dirty]};
 assert.equal(inboundRuntimeAvailability(benz,observed,now),'syncing');
 assert.equal(inboundAvailable(benz,observed,now),false);
 for(const patch of [{status:'offline'},{enable:false},{xrayState:'stopped'},{lastHeartbeat:now/1000-121},{configDirty:undefined},{parentGuid:'other'},{transitive:true}]){
  assert.equal(inboundRuntimeAvailability(benz,{...observed,nodes:[{...dirty,...patch}]},now),'unavailable');
 }
 assert.equal(inboundRuntimeAvailability(benz,{...observed,nodes:[dirty,dirty]},now),'unavailable');
 const localBenz={...benz,id:9,nodeId:null};
 assert.equal(matchesLocalInbound(benz,[localBenz]),true);
 assert.equal(matchesLocalInbound({...benz,tag:"n6-in-25445-tcp"},[localBenz]),true);
 for(const patch of [{enable:false},{nodeId:4},{tag:'other'},{port:25446},{protocol:'trojan'}]){
  assert.equal(matchesLocalInbound(benz,[{...localBenz,...patch}]),false);
 }
 assert.equal(matchesLocalInbound(benz,[]),false);
 assert.equal(matchesLocalInbound(benz,[localBenz,{...localBenz,id:88}]),false);
})
