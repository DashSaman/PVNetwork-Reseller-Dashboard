// Real HTTP handlers and isolated SQLite; native calls go only to this loopback fixture.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {mkdirSync,writeFileSync,readFileSync,createWriteStream} from 'node:fs';
import path from 'node:path';
const root=process.cwd(),dir=path.join(root,'.local-dev','usage-pool-'+Date.now());mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,'test.db'),'');
// Intercept Telegram before Next wraps fetch. No message can reach a real bot.
const deliveryFile=path.join(dir,'deliveries.jsonl');
writeFileSync(deliveryFile,'');
writeFileSync(path.join(dir,'telegram.cjs'),`
const original=global.fetch;
global.fetch=async (input,init)=>{
 const url=new URL(typeof input==='string'?input:input.url||input.href);
 if(url.hostname!=='api.telegram.org')return original(input,init);
 const body=JSON.parse(init?.body||await input.text());
 require('node:fs').appendFileSync(process.env.TEST_DELIVERY_FILE,JSON.stringify({chat:body.chat_id,text:body.text})+'\\n');
 return Response.json({ok:true});
};`);
const deliveries=()=>readFileSync(deliveryFile,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
process.env.DATABASE_URL='file:../.local-dev/'+path.basename(dir)+'/test.db';process.env.APP_SECRET='isolated-usage-pool-secret';process.env.CI='1';process.env.__NEXT_AGENT_UPGRADE='security';
const {PrismaClient}=await import('@prisma/client');const {encryptSecret,hashPassword,signAccountSession}=await import('../src/lib/crypto.ts');
const GB=1024**3,clients=new Map(),writes=[],mode={};let db,server,app;
async function child(args){await new Promise((resolve,reject)=>{const p=spawn(process.execPath,args,{cwd:root,env:process.env,stdio:'inherit',windowsHide:true});p.on('error',reject);p.on('exit',code=>code===0?resolve():reject(Error('child '+code)))})}
async function stopApp(){const current=app;if(!current)return;app=null;if(current.exitCode!==null)return;const exited=new Promise(resolve=>current.once('exit',resolve));if(process.platform==='win32')await new Promise(resolve=>{const p=spawn('taskkill.exe',['/PID',String(current.pid),'/T','/F'],{windowsHide:true});p.on('exit',resolve)});else current.kill('SIGTERM');await exited}
try{
 await child(['node_modules/prisma/build/index.js','db','push','--skip-generate']);db=new PrismaClient();
 server=http.createServer(async(req,res)=>{let raw='';for await(const b of req)raw+=b;const body=JSON.parse(raw||'{}'),second=req.url.startsWith('/b/'),prefix=second?'b:':'',url=second?req.url.slice(2):req.url,email=decodeURIComponent(url.split('/').at(-1));let success=true,msg='',obj;const c=clients.get(prefix+email),visible=[...clients.entries()].filter(([key])=>second?key.startsWith('b:'):!key.startsWith('b:')).map(([,c])=>c);
  if(req.method==='POST')writes.push({url:req.url,body});
  if(url==='/panel/api/inbounds/list'){if(mode.catalogGate){const gate=mode.catalogGate;mode.catalogGate=null;gate.started();await gate.wait;}obj=[1,2,3].map(id=>({id,enable:true,tag:'loc-'+id,remark:'loc-'+id,port:4400+id,protocol:'vless',settings:JSON.stringify({clients:visible.filter(c=>c.ids.has(id)).map(({ids,used,...c})=>c)}),clientStats:visible.filter(c=>c.ids.has(id)).map(c=>({email:c.email,up:c.used,down:0,total:c.totalGB,expiryTime:c.expiryTime,enable:c.enable})),streamSettings:'{}'}));}
  else if(url==='/panel/api/inbounds/options')obj=[1,2,3].map(id=>({id,enable:true,tag:'loc-'+id,port:4400+id,protocol:'vless'}));
  else if(url==='/panel/api/nodes/list')obj=[];
  else if(url==='/panel/api/server/status')obj={xray:{state:'running'}};
  else if(url.startsWith('/panel/api/clients/get/')){if(c)obj={client:{...c,uuid:c.id,ids:undefined,used:undefined},inboundIds:[...c.ids],usedTraffic:c.used};else{success=false;msg='Obtain (record not found)'}}
  else if(url.startsWith('/panel/api/clients/traffic/')){if(c)obj={up:c.used,down:0,total:c.totalGB};else{success=false;msg='Obtain (record not found)'}}
  else if(url.endsWith('/detach')){const target=clients.get(prefix+decodeURIComponent(url.split('/').at(-2)));if(mode.failDetach){success=false;msg='fixture node unavailable'}else if(target){body.inboundIds.forEach(id=>target.ids.delete(id));if(mode.lostDetach){mode.lostDetach=false;success=false;msg='lost acknowledgement'}}else{success=false;msg='Obtain (record not found)'}}
  else if(url.endsWith('/attach')){const target=clients.get(prefix+decodeURIComponent(url.split('/').at(-2)));if(target)body.inboundIds.forEach(id=>target.ids.add(id));else{success=false;msg='Obtain (record not found)'}}
  else if(url.startsWith('/panel/api/clients/update/')){if(c){if(!(mode.holdEnable&&c.email==='sibling'&&body.enable===true))Object.assign(c,body);}else{success=false;msg='Obtain (record not found)'}}
  else if(url.startsWith('/panel/api/clients/del/')){if(second&&mode.failDeleteB){success=false;msg='fixture delete unavailable'}else clients.delete(prefix+email);}
  else if(url==='/panel/api/clients/onlines')obj=[];
  else if(url==='/panel/api/clients/bulkDisable'){assert.deepEqual(Object.keys(body),['emails']);if(!(second&&mode.failSecondary))for(const e of body.emails)if(!mode.holdSibling||e!=='sibling')clients.get(prefix+e).enable=false;obj={};}
  else{success=false;msg='unsupported fixture endpoint'}
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({success,msg,obj}));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const panel=await db.panelConfig.create({data:{name:'mock',baseUrl:'http://127.0.0.1:'+server.address().port,username:'fixture',password:encryptSecret('fixture'),apiToken:encryptSecret('fixture')}});
 const admin=await db.adminUser.create({data:{username:'admin',password:hashPassword('fixture')}}),owner=await db.reseller.create({data:{username:'reseller',password:hashPassword('fixture'),active:true,multiLocation:true,trafficPoolGB:100}}),foreign=await db.reseller.create({data:{username:'foreign',password:hashPassword('fixture'),active:true,multiLocation:true,trafficPoolGB:100}});
 for(const id of [1,2,3])await db.resellerInbound.create({data:{resellerId:owner.id,panelId:panel.id,inboundId:id,inboundTag:'loc-'+id,protocol:'vless',port:4400+id}});
 async function seed(who,email,ids,used=3){const c={id:'uuid-'+email,email,subId:'sub-'+email,totalGB:10*GB,expiryTime:Date.now()+30*86400000,enable:true,limitIp:2,used:used*GB,ids:new Set(ids)};clients.set(email,c);await db.resellerUser.create({data:{resellerId:who.id,email,subId:c.subId,trafficGB:10,panelId:panel.id,inboundIds:JSON.stringify(ids.map(inboundId=>({panelId:panel.id,inboundId})))}});return c}
 const sibling=await seed(owner,'sibling',[1],0);
 const customer=await seed(owner,'original',[1,2]),other=await seed(foreign,'other',[1]),originalId=customer.id,originalExpiry=customer.expiryTime,originalForeign=JSON.stringify({...other,ids:[...other.ids]});
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));const base='http://127.0.0.1:'+port;
 async function startApp(){const log=createWriteStream(path.join(dir,'next.log'),{flags:'a'});app=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','--webpack','--hostname','127.0.0.1','--port',String(port)],{cwd:root,env:{...process.env,NODE_OPTIONS:'--require='+JSON.stringify(path.join(dir,'telegram.cjs')),TEST_DELIVERY_FILE:deliveryFile,NEXT_TELEMETRY_DISABLED:'1',PORT:String(port),HOSTNAME:'127.0.0.1'},windowsHide:true});app.stdout.pipe(log);app.stderr.pipe(log);
 for(let i=0;i<150;i++){if(app.exitCode!==null)throw Error('Next exited; inspect '+dir);try{if((await fetch(base,{signal:AbortSignal.timeout(3000)})).ok)break}catch{}await new Promise(r=>setTimeout(r,500));if(i===149)throw Error('startup timeout')}}await startApp();
 async function api(who,route,method='GET',body){const cookie='rp_session='+signAccountSession(who===admin?'ADMIN':'RESELLER',who,'dashboard',Date.now()+3600000);const r=await fetch(base+route,{method,headers:{Cookie:cookie,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json().catch(()=>({}))}}
 const grants=ids=>({inbounds:ids.map(inboundId=>({panelId:panel.id,inboundId}))}),pathOwner='/api/admin/resellers/'+owner.id;

 const setMode=body=>api(admin,pathOwner,'PUT',body);
 const addReseller=(username,trafficPoolGB,usageBilling)=>api(admin,'/api/admin/resellers','POST',
   {username,password:'isolated-test-only',trafficPoolGB,usageBilling,...grants([1])});
 const auto=await addReseller('meterdefault',1000);
 assert.equal(auto.status,200,JSON.stringify(auto.data));
 const autoOwner=await db.reseller.findUniqueOrThrow({where:{id:auto.data.id}});
 const autoQuota=(await api(autoOwner,'/api/reseller/bootstrap')).data.permissions;
 assert.equal(autoQuota.usageBilling,true);
 assert.equal(autoQuota.remainingGB,1000);
 assert.equal(autoQuota.usageBlocked,false);
 console.log('PASS new finite reseller has an immediately usable consumption pool without a mode parameter');
 for (const [label,credit,mode] of [['oldmode',1000,false],['nobudget',0,true]]) {
   const added=await addReseller(label,credit,mode);
   assert.equal(added.status,200);
   assert.equal(await db.setting.count({where:{key:'usageBilling:'+added.data.id}}),0);
 }
 assert.equal((await addReseller('wrongflag',1000,'off')).status,400);
 assert.equal(await db.reseller.count({where:{username:'wrongflag'}}),0);
 console.log('PASS allocation override, unlimited account and invalid mode isolation');

 const readMeter=async()=>JSON.parse((await db.setting.findUniqueOrThrow({where:{key:'usageBilling:'+owner.id}})).value);
 async function until(fn){ for(let i=0;i<80;i++){if(await fn())return;await new Promise(r=>setTimeout(r,500))}throw Error('metering timed out');}
 assert.equal((await api(owner,pathOwner,'PUT',{usageBilling:true})).status,401);
 assert.equal((await setMode({usageBilling:true,trafficPoolGB:0})).status,400);
 const saved=await setMode({usageBilling:true,trafficPoolGB:1000});
 assert.equal(saved.status,200,JSON.stringify(saved.data));
 await until(async()=> (await readMeter()).sampledAt>0);
 const start=await readMeter();
 assert.equal(start.bytes,3*GB);assert.equal(start.stopped,false);
 let cap;await until(async()=>{ cap=await api(owner,'/api/reseller/bootstrap'); return cap.data.permissions.remainingGB===997; });

 assert.equal(cap.data.permissions.remainingGB,997);
 assert.equal(cap.data.permissions.usageBilling,true);
 assert.equal(cap.data.permissions.usageBlocked,false);
 const ordinary=await api(foreign,'/api/reseller/users/other','PUT',{trafficGB:1500});
 assert.equal(ordinary.status,403);assert.equal(other.totalGB,10*GB);
 console.log('PASS allocation limit remains active for the other owner');
 console.log('PASS admin-only mode and identity-scoped duplicate counters');
 const over=await api(owner,'/api/reseller/users/original','PUT',{trafficGB:1500});

 assert.equal(over.status,200);
 assert.equal((await api(owner,'/api/reseller/bootstrap')).data.permissions.remainingGB,997);
 console.log('PASS 1500 GiB sold with 1000 GiB credit, only 3 GiB consumed');
 assert.equal((await api(owner,'/api/reseller/users/sibling','PUT',{trafficGB:1000})).status,200);
 const manual=await seed(owner,'manual',[1],0),expired=await seed(owner,'expired',[1],0);
 const spent=await seed(owner,'spent',[1],0),optout=await seed(owner,'optout',[1],0);
 assert.equal((await api(owner,'/api/reseller/users/manual','PUT',{enable:false})).status,200);
 assert.equal(manual.enable,false);
 const route='/api/admin/credit-telegram',warnings='/api/credit-alerts';
 const token='123456:'+'x'.repeat(35);
 assert.equal((await api(owner,route,'PUT',{enabled:true,token,chatId:'11001'})).status,401);
 assert.equal((await api(owner,route)).status,401);
 assert.equal((await api(admin,route,'PUT',{enabled:true,token,chatId:'11001'})).status,200);
 assert.equal(JSON.stringify((await api(admin,route)).data).includes(token),false);
 assert.equal((await api(owner,'/api/reseller/telegram','PUT',{enabled:true,botToken:token,chatId:'22002'})).status,200);
 assert.equal((await api(owner,warnings)).data.warnings.length,0);
 const recipients=()=>deliveries().filter(x=>x.text.includes('شارژ')).map(x=>x.chat).sort();
 customer.used=650*GB+1;sibling.used=250*GB-1;
 await until(async()=>recipients().length===2);
 assert.deepEqual(recipients(),['11001','22002']);
 for(const who of [admin,owner])assert.deepEqual((await api(who,warnings)).data.warnings.map(x=>x.level),[10]);
 assert.deepEqual((await api(foreign,warnings)).data.warnings,[]);
 const sampled=(await readMeter()).sampledAt;
 await until(async()=> (await readMeter()).sampledAt>sampled);
 assert.equal(recipients().length,2);
 customer.used=700*GB+1;
 await until(async()=>recipients().length===4);
 assert.deepEqual(recipients(),['11001','11001','22002','22002']);
 for(const who of [admin,owner])assert.deepEqual((await api(who,warnings)).data.warnings.map(x=>x.level),[5]);
 assert.deepEqual((await api(foreign,warnings)).data.warnings,[]);
 console.log('PASS 10% and 5% scoped dashboard warnings, isolated Telegram recipients, no duplicate round or token disclosure');
 customer.used=750*GB;sibling.used=250*GB-1;
 await until(async()=> (await readMeter()).bytes===1000*GB-1);
 assert.equal(customer.enable,true);assert.equal(sibling.enable,true);
 console.log('PASS both subscriptions stay enabled one byte below the shared threshold');
 mode.holdSibling=true;
 sibling.used=250*GB;
 await until(async()=> (await readMeter()).stopped && !customer.enable);
 assert.equal(sibling.enable,true);
 assert.notEqual((await readMeter()).confirmed,true);
 mode.holdSibling=false;
 await until(async()=> (await readMeter()).stopped && !customer.enable && !sibling.enable);
 assert.equal(other.enable,true);
 assert.equal(customer.used,750*GB);assert.equal(sibling.used,250*GB);
 await until(async()=> (await readMeter()).confirmed);
 console.log('PASS missed native disable retries and requires readback before confirmation');
 const saleBlocked=await api(owner,'/api/reseller/users','POST',{name:'aftercap',trafficGB:3,expiryDays:2,...grants([1])});
 assert.ok([403,409].includes(saleBlocked.status));assert.equal(clients.has('aftercap'),false);
 const noReset=await api(owner,'/api/reseller/users/original/renew','POST',{trafficGB:15,days:30,requestId:'meter-blocked-renewal'});
 assert.equal(noReset.status,409);assert.equal(customer.used,750*GB);
 const noEdit=await api(owner,'/api/reseller/users/sibling','PUT',{trafficGB:2200});
 assert.equal(noEdit.status,409);
 console.log('PASS creation, renewal and quota increase blocked with no remaining consumption credit');
 const denied=await api(owner,'/api/reseller/users/original','PUT',{enable:true});
 assert.ok(denied.status>=400);assert.equal(customer.enable,false);
 assert.equal((await api(owner,'/api/reseller/bootstrap')).data.permissions.remainingGB,0);
 console.log('PASS cutoff at 1000, no manual bypass, other tenant untouched');
 assert.equal((await api(owner,'/api/reseller/users/optout','PUT',{enable:false})).status,200);
 expired.expiryTime=Date.now()-1;
 spent.used=10*GB;
 assert.equal((await setMode({trafficPoolGB:1005})).status,200);
 await until(async()=> (await readMeter()).bytes===1010*GB);
 assert.equal((await readMeter()).stopped,true);
 assert.equal(customer.enable,false);assert.equal(sibling.enable,false);
 console.log('PASS insufficient top-up does not reopen service');
 mode.holdEnable=true;
 assert.equal((await setMode({trafficPoolGB:1100})).status,200);
 await until(async()=>customer.enable && (await readMeter()).restoring);
 assert.equal(sibling.enable,false);
 mode.holdEnable=false;
 await until(async()=>sibling.enable && !(await readMeter()).restoring);
 assert.equal((await api(owner,'/api/reseller/bootstrap')).data.permissions.remainingGB,90);
 await until(async()=>recipients().length===6);
 assert.deepEqual((await api(admin,warnings)).data.warnings.map(x=>x.level),[10]);
 assert.equal((await setMode({trafficPoolGB:1500})).status,200);
 assert.deepEqual((await api(owner,warnings)).data.warnings,[]);
 assert.equal(await db.setting.count({where:{key:'creditDelivery:'+owner.id}}),0);
 assert.equal((await setMode({trafficPoolGB:1100})).status,200);
 await until(async()=>recipients().length===8);
 assert.deepEqual(recipients(),['11001','11001','11001','11001','22002','22002','22002','22002']);
 console.log('PASS sufficient recharge clears the alert and rearms a new threshold crossing');
 assert.equal(customer.id,originalId);assert.equal(customer.expiryTime,originalExpiry);
 assert.equal(customer.used,750*GB);assert.equal(sibling.used,250*GB);
 assert.equal(customer.totalGB,1500*GB);assert.equal(sibling.totalGB,1000*GB);
 assert.equal(customer.enable,true);assert.equal(other.enable,true);
 for(const c of [manual,optout,expired,spent])assert.equal(c.enable,false,c.email);
 console.log('PASS only credit holds resume after verified retry, with quota, expiry, usage and other owner preserved');
 console.log('PASS manual pauses before and during suspension, expired and depleted accounts stay off');
} catch(e){console.error(e);process.exitCode=1;}
finally { await stopApp(); if(server){server.closeAllConnections();server.close()} if(db)await db.$disconnect();}
