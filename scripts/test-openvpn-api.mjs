// Run from a disposable Next standalone tree with an empty schema and loopback only.
// This fixture refuses an existing server/database and never invokes the real provider.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';

assert.ok(process.env.PV_EMPTY_TEMPLATE && existsSync('server.js') && !process.env.DATABASE_URL);
const dir=mkdtempSync(join(tmpdir(),'ov-smoke-'));
const path=join(dir,'blank.db');
copyFileSync(process.env.PV_EMPTY_TEMPLATE,path);
process.env.DATABASE_URL='file:'+path;process.env.APP_SECRET=randomUUID();
const {hashPassword,signAccountSession,encryptSecret}=await import(process.env.PV_TEST_CRYPTO || '../src/lib/crypto.ts');
const db=new PrismaClient();
const secret=randomUUID();
const mock=join(dir,'synthetic-provider');
writeFileSync(mock,`#!${process.execPath}
const fs=require('node:fs'), q=JSON.parse(fs.readFileSync(0,'utf8'));
const fake=${JSON.stringify(dir)};
if(q.key!==${JSON.stringify(secret)} || q.origin!=='https://vpn.invalid')process.exit(1);
const output=q.jobs.map(j=>{
 if(j.op==='nodes')return {nodes:[{id:1,name:'Test A'},{id:2,name:'Test B'}]};
 const file=fake+'/'+j.name;
 if(j.op==='create' && !fs.existsSync(file))fs.writeFileSync(file,JSON.stringify({id:require('node:crypto').randomUUID(),used:0,enabled:true,status:'active'}));
 if(j.op==='create' && fs.existsSync(fake+'/lost')){fs.unlinkSync(fake+'/lost');return {error:'unreachable'}}
 if(!fs.existsSync(file))return {error:'http_404'};
 const a=JSON.parse(fs.readFileSync(file));
 if(j.id&&j.id!==a.id)throw Error('Identity changed');
 if(j.op==='status'){a.enabled=j.enabled;a.status=j.enabled?'active':'disabled';fs.writeFileSync(file,JSON.stringify(a));}
 if(j.op==='file')a.profile=Buffer.from('client\\nremote vpn.invalid 443\\n').toString('base64');
 return a;
});
console.log(JSON.stringify(output));
`,{mode:0o700});chmodSync(mock,0o700);
const preload=join(dir,'fixture.cjs');
writeFileSync(preload,`const cp=require('node:child_process');const exec=cp.execFile;cp.execFile=(file,...args)=>exec(file.endsWith('/pv-openvpn')?${JSON.stringify(mock)}:file,...args);require('node:module').syncBuiltinESMExports();`);
const xui=createServer((req,res)=>{
 const list=req.url.endsWith('/inbounds/list');
 res.setHeader('Content-Type','application/json');
 res.end(JSON.stringify({success:true,obj:list?[{id:1,protocol:'vless',enable:true,port:4001,tag:'Test',settings:JSON.stringify({clients:[{email:'x-test',id:'test-id',subId:'test-uuid',enable:true,totalGB:10737418240}]}),clientStats:[{email:'x-test',up:1073741824,down:0,total:10737418240,enable:true,expiryTime:0}]}]:[]}));
});
let app;
try{
 assert.equal(await db.reseller.count(),0);assert.equal(await db.setting.count(),0);assert.equal(await db.adminUser.count(),0);
 await new Promise(ok=>xui.listen(0,'127.0.0.1',ok));
 const panel=await db.panelConfig.create({data:{name:'synthetic',baseUrl:'http://127.0.0.1:'+xui.address().port,username:'test',password:encryptSecret('test'),apiToken:encryptSecret('test')}});
 const password=hashPassword(randomUUID());
 const admin=await db.adminUser.create({data:{username:'admin',password}});
 const make=username=>db.reseller.create({data:{username,password,active:true,trafficPoolGB:10}});
 const a=await make('one'),b=await make('two');
 await db.resellerUser.create({data:{resellerId:a.id,email:'x-test',name:'sample',panelId:panel.id,inboundIds:JSON.stringify([{panelId:panel.id,inboundId:1}]),subId:'test-uuid',trafficGB:10}});
 const portProbe=createServer();await new Promise(ok=>portProbe.listen(0,'127.0.0.1',ok));
 const port=portProbe.address().port;await new Promise(ok=>portProbe.close(ok));
 const origin='http://127.0.0.1:'+port;
 app=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_OPTIONS:'--require='+preload,PORT:String(port),HOSTNAME:'127.0.0.1',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','ignore','inherit']});
 const until=async fn=>{for(let i=0;i<90;i++){if(await fn())return;await wait(500)}throw Error('Timed out: '+fn.toString())};
 await until(()=>fetch(origin).then(r=>r.ok).catch(()=>false));
 const cookie=who=>'rp_session='+signAccountSession(who===admin?'ADMIN':'RESELLER',who,'dashboard',Date.now()+3600000);
 const api=async(who,url,body,expected=200)=>{
  const res=await fetch(origin+'/api/'+url,{method:body?'POST':'GET',headers:{Cookie:cookie(who),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const raw=await res.text();if(Array.isArray(expected))expected.push(res.status);else assert.equal(res.status,expected,raw.slice(0,150));assert.ok(!raw.includes(secret));
  if(res.headers.get('content-disposition')){assert.match(res.headers.get('cache-control'),/no-store/);return raw;}
  return JSON.parse(raw);
 };
 const ad='admin/openvpn',ov='reseller/openvpn';
 await api(a,ad,undefined,401);
 await api(admin,ad,{op:'connect',origin:'https://vpn.invalid',key:secret});
 assert.ok(!(await db.setting.findUnique({where:{key:'ov.connection.v1'}})).value.includes(secret));
 const create={op:'create',request:randomUUID(),alias:'demo',node:1,gb:5,days:5};
 await api(a,ov,create,403);
 for(const who of [a,b])await api(admin,ad,{op:'grant',owner:who.id,nodes:[1]});
 await api(b,ov,{...create,node:2},403);
 await api(b,ov,{...create,gb:11},409);
 const responses=[];
 const both=await Promise.all([api(b,ov,create,responses),api(b,ov,create,responses)]);
 assert.deepEqual(responses.sort(),[200,201]);
 assert.ok(both.every(r=>r.account.status==='active'));
 assert.equal((await api(b,ov)).remaining,5);
 await api(b,ov,{...create,gb:7},409);
 await api(a,ov,{op:'file',request:create.request},403);
 assert.match(await api(b,ov,{op:'file',request:create.request}),/client/);
 await api(b,ov,{op:'status',request:create.request,enabled:false});
 await api(b,ov,{op:'file',request:create.request},409);
 await api(b,ov,{op:'status',request:create.request,enabled:true});
 console.log('PASS authorization, encrypted setup, scope, quota, idempotency, profile, manual pause/resume');
 const meter='usageBilling:'+a.id;
 await db.setting.create({data:{key:meter,value:JSON.stringify({bytes:1073741824,sampledAt:Date.now(),stopped:false})}});
 writeFileSync(join(dir,'lost'),'simulate lost reply');
 const pending=await api(a,ov,{...create,gb:20},202);
 assert.equal(pending.account.status,'pending');
 const recovered=[];
 const created=await api(a,ov,{...create,gb:20},recovered);
 assert.ok([200,201].includes(recovered[0]));
 assert.equal((await api(a,ov)).users.length,1);
 assert.equal(created.account.limit,20*2**30);
 const local=JSON.parse((await db.setting.findUnique({where:{key:'ov.account:'+a.id+':'+create.request}})).value);
 const f=join(dir,local.remote);
 const change=used=>writeFileSync(f,JSON.stringify({...JSON.parse(readFileSync(f)),used:used*2**30}));
 change(3);
 const reading=async()=>JSON.parse((await db.setting.findUnique({where:{key:meter}})).value);
 await until(async()=> (await reading()).bytes===4*2**30);
 assert.equal((await api(a,ov)).remaining,6);
 await until(async()=> (await reading()).sampledAt>Date.now()-3000);
 assert.equal((await reading()).bytes,4*2**30);
 console.log('PASS 1 GB X-UI + 3 GB OV counted once');
 if(process.env.PLAYWRIGHT_MODULE){
  const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
  const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  try{
   const setupContext=await browser.newContext({viewport:{width:390,height:844}});
   await setupContext.addCookies([{name:'rp_session',url:origin,value:cookie(admin).split('=')[1]}]);
   const settings=await setupContext.newPage();settings.setDefaultTimeout(9000);await settings.goto(origin);
   await settings.locator('.pv-trigger').click();
   await settings.locator('.pv-drawer nav').getByRole('button',{name:'نماینده‌ها',exact:true}).click();
   await settings.getByRole('button',{name:'OpenVPN',exact:true}).click();
   const modal=settings.getByRole('dialog');
   await modal.locator('select').selectOption(b.id);
   assert.ok(await modal.getByRole('checkbox').first().isChecked());
   assert.equal(await modal.locator('input[type=password]').inputValue(),'');
   assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await setupContext.close();
   console.log('PASS mobile administrator access list and redacted key');
   for(const width of [320,1440]){
    const context=await browser.newContext({viewport:{width,height:820}});
    await context.addCookies([{name:'rp_session',url:origin,value:cookie(b).split('=')[1]}]);
    const page=await context.newPage();page.setDefaultTimeout(10000);await page.goto(origin);
    await page.getByRole('button',{name:'OpenVPN',exact:true}).click();
    const dialog=page.getByRole('dialog');await dialog.getByText('demo',{exact:true}).waitFor();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const [download]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('button',{name:'.ovpn',exact:true}).click()]);
    assert.equal(download.suggestedFilename(),'demo.ovpn');
    await context.close();
   }
  }finally{await browser.close()}
  console.log('PASS mobile 320 and desktop 1440 profile downloads');
 }
 await api(admin,ad,{op:'grant',owner:b.id,nodes:[]});
 await api(b,ov,{op:'file',request:create.request},403);
 await until(async()=>!(await api(b,ov)).users[0].enabled);
 assert.equal((await api(b,ov)).remaining,5);
 console.log('PASS access revocation and no extra debit');
 change(10);
 await until(async()=> (await reading()).stopped && !(await api(a,ov)).users[0].enabled);
 assert.equal((await api(a,ov)).remaining,0);
 await db.reseller.update({where:{id:a.id},data:{trafficPoolGB:30}});
 await until(async()=> !(await reading()).stopped && (await api(a,ov)).users[0].enabled);
 assert.equal((await api(a,ov)).remaining,19);
 assert.equal((await api(b,ov)).users[0].enabled,false);
 console.log('PASS shared exhaustion, funded restore and unaffected other owner');
 change(0);
 await until(async()=> (await api(a,ov)).users[0].status==='review');
 assert.ok((await reading()).bytes>=11*2**30);
 console.log('PASS a remote counter reset does not refund previous usage');
 writeFileSync(join(dir,'.operation-installation'),'0'.repeat(48));
 await api(admin,ad,{op:'connect',origin:'https://vpn.invalid',key:''},409);
 await api(admin,ad,{op:'connect',origin:'https://vpn.invalid',key:secret});
 console.log('PASS restored installation needs a fresh secret');
} finally {
 if(app)app.kill('SIGTERM');
 xui.closeAllConnections();xui.close();await db.$disconnect();
}
