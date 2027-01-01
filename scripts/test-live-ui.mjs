import { selectSection } from './workspace-navigation.mjs';
// Isolated regression fixture: never use the production DB or a real VPN panel.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=path.join(root,'.local-dev',`live-test-${Date.now()}`);mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,'test.db'),'');
process.env.DATABASE_URL=`file:../.local-dev/${path.basename(dir)}/test.db`;process.env.APP_SECRET='isolated-live-test-key';
const {PrismaClient}=await import('@prisma/client');
const {hashPassword,encryptSecret,signAccountSession}=await import('../src/lib/crypto.ts');
const GB=1073741824,expiry=2000000000000;let db,app,mock,checks=0,reads=0,delay=2600,fail=false;
const check=(name,fn)=>{fn();checks++;console.log('PASS',name);};
async function run(cmd,args){await new Promise((resolve,reject)=>{const c=spawn(cmd,args,{cwd:root,env:process.env,windowsHide:true,stdio:'inherit'});c.on('error',reject);c.on('exit',n=>n===0?resolve():reject(Error('child exit '+n)));});}
try{
 await run(process.execPath,['node_modules/prisma/build/index.js','db','push','--skip-generate']);db=new PrismaClient();
 mock=http.createServer(async(req,res)=>{
  if(req.url==='/control') { let raw='';for await(const x of req)raw+=x;const body=JSON.parse(raw);delay=body.delay??delay;res.end('{}');return; }
  if(req.url==='/panel/api/inbounds/list'){
   reads++;res.writeHead(200,{'Content-Type':'application/json'});res.write('{"success":');
   await new Promise(r=>setTimeout(r,delay));
   res.end(JSON.stringify(!fail)+',"obj":'+JSON.stringify(fail?null:[{id:1,enable:true,nodeId:null,port:443,protocol:'vless',tag:'mock',up:GB,down:2*GB,
    settings:JSON.stringify({clients:[{email:'u1',id:'uuid-u1',subId:'sub-u1',totalGB:10*GB,expiryTime:expiry,enable:false},{email:'u2',id:'uuid-u2',subId:'sub-u2',totalGB:0,expiryTime:0,enable:true}]}),
    clientStats:[{email:'u1',up:GB,down:2*GB,total:10*GB,expiryTime:expiry,enable:false},{email:'u2',up:0,down:0,total:0,expiryTime:0,enable:true}]}])+',"msg":"mock unavailable"}');return;
  }
  res.writeHead(200,{'Content-Type':'application/json'});
  if (req.url==='/panel/api/server/status') {res.end(JSON.stringify({success:true,obj:{xray:{state:'running'}}}));return;}
  if (req.url==='/panel/api/inbounds/options') {res.end(JSON.stringify({success:false,msg:'unsupported'}));return;}
  res.end(JSON.stringify({success:true,obj:[]}));
 });await new Promise(r=>mock.listen(0,'127.0.0.1',r));
 const panel=await db.panelConfig.create({data:{name:'Delayed panel',baseUrl:`http://127.0.0.1:${mock.address().port}`,username:'mock',password:encryptSecret('mock'),apiToken:encryptSecret('mock')}});
 const admin=await db.adminUser.create({data:{username:'admin',password:hashPassword('LocalDemo123!')}});
 const owner=await db.reseller.create({data:{username:'live_owner',password:hashPassword('LocalDemo123!'),trafficPoolGB:100}});
 await db.resellerInbound.create({data:{resellerId:owner.id,panelId:panel.id,inboundId:1,inboundTag:'mock',protocol:'vless',port:443}});
 for(const email of ['u1','u2'])await db.resellerUser.create({data:{resellerId:owner.id,email,trafficGB:10,subId:'sub-'+email,panelId:panel.id,inboundIds:JSON.stringify([{panelId:panel.id,inboundId:1}])}});
 const cookie=(role,u)=>'rp_session='+signAccountSession(role,u,'dashboard',Date.now()+3600000);const ac=cookie('ADMIN',admin),rc=cookie('RESELLER',owner);
 const portServer=net.createServer();await new Promise(r=>portServer.listen(0,'127.0.0.1',r));const port=portServer.address().port;await new Promise(r=>portServer.close(r));const base=`http://127.0.0.1:${port}`;
 const log=createWriteStream(path.join(dir,'next.log'));app=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','--webpack','--hostname','127.0.0.1','--port',String(port)],{cwd:root,env:{...process.env,NEXT_TELEMETRY_DISABLED:'1'},windowsHide:true});app.stdout.pipe(log);app.stderr.pipe(log);
 for(let n=0;n<120;n++){try{if((await fetch(base)).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));if(n===119)throw Error('dev startup failed');}
 async function api(url,cookie=ac){const t=performance.now();const r=await fetch(base+url,{headers:cookie?{Cookie:cookie}:{}});return{status:r.status,data:await r.json(),ms:performance.now()-t};}
 for(const route of ['/api/reseller/bootstrap','/api/reseller/live-users','/api/admin/panel-summary','/api/reseller/stats','/api/admin/inbounds'])await api(route,'');
 let r=await api('/api/reseller/bootstrap',rc);
 check('bootstrap must not fake zero usage or unlimited expiry or active state',()=>{assert.equal(r.data.users[0].usedGB,null);assert.equal(r.data.users[0].expiryTime,null);assert.equal(r.data.users[0].enable,null);});
 check('bootstrap never exposes upstream panel identity',()=>{assert.ok(!JSON.stringify(r.data).includes('Delayed panel'));assert.deepEqual(r.data.inbounds,[]);assert.equal(reads,0);});
 const samples = await db.resellerUser.findMany({where:{resellerId:owner.id}});
 await new Promise(r=>setTimeout(r,15));
 const observedAt=Date.now();
 for (const user of samples) await db.setting.create({data:{key:'customerHistory:'+user.id,value:JSON.stringify({observedAt,lifetimeGB:user.email==='u1'?3:2,days:[],gaps:0,startedAt:observedAt})}});
 const cold=await Promise.all([api('/api/admin/panel-summary'),api('/api/reseller/live-users',rc),api('/api/reseller/stats',rc),api('/api/admin/inbounds')]);
 check('cold admin and representative reads return promptly while remote body is delayed',()=>{for(const x of cold){assert.ok(x.ms<2200,`read took ${x.ms}ms`);assert.equal(x.data.pending,true);}});
 check('delayed native read keeps dated usage separate from fresh counters',()=>{
   const ledger=cold[0].data.trafficLedger;
   assert.equal(ledger.totals.actualUsedGB,null);
   assert.deepEqual(ledger.recorded,{observedAt,users:2,soldGB:20,actualUsedGB:5,soldButUnusedGB:15});
 });
 check('simultaneous admin and representative use one remote snapshot request',()=>assert.equal(reads,1));
 await new Promise(r=>setTimeout(r,3000));
 r=await api('/api/reseller/live-users',rc);const live=r.data.users.find(u=>u.email==='u1');
 check('delayed snapshot eventually reports true nonzero usage, expiration and disabled state',()=>{assert.equal(live.usedGB,3);assert.equal(live.expiryTime,expiry);assert.equal(live.enable,false);assert.equal(live.liveFresh,true);assert.equal(live.subId,'sub-u1');assert.equal(r.data.pending,false);});
 const unlimited=r.data.users.find(u=>u.email==='u2');check('known zero usage and unlimited expiry stay legitimate zeros',()=>{assert.equal(unlimited.usedGB,0);assert.equal(unlimited.expiryTime,0);});
 r=await api('/api/admin/panel-summary');check('admin receives real traffic totals and chart after background completion',()=>{assert.equal(r.data.panel.totalUp,GB);assert.equal(r.data.panel.totalDown,2*GB);assert.equal(r.data.trafficByInbound.length,1);assert.equal(r.data.pending,false);});
 check('admin owned-user ledger reports allocation, actual usage and sold-unused once',()=>{const t=r.data.trafficLedger.totals;assert.equal(r.data.trafficLedger.recorded,undefined);assert.equal(t.allocatedToResellersGB,100);assert.equal(t.soldToUsersGB,20);assert.equal(t.unsoldGB,80);assert.equal(t.actualUsedGB,3);assert.equal(t.soldButUnusedGB,17);});
 const overview=await api('/api/admin/overview');check('local overview provides inventory without inventing live usage',()=>{assert.equal(overview.data.trafficLedger.totals.soldToUsersGB,20);assert.equal(overview.data.trafficLedger.totals.actualUsedGB,null);});
 const readCount=reads;await Promise.all([api('/api/admin/panel-summary'),api('/api/reseller/live-users',rc)]);check('warm UI reads reuse completed snapshot',()=>assert.equal(reads,readCount));
 delay=9000;
 let selector=await api('/api/reseller/inbounds?display=1',rc);
 check('slow selector responds promptly with pending rather than a false selectable result',()=>{assert.equal(selector.data.pending,true);assert.equal(selector.data.inbounds.length,0);assert.ok(selector.ms<2200)});
 for(let n=0;n<20&&selector.data.pending;n++){await new Promise(r=>setTimeout(r,700));selector=await api('/api/reseller/inbounds?display=1',rc)}
 check('selector completes a slow valid catalog with public names',()=>{assert.equal(selector.data.pending,false);assert.equal(selector.data.inbounds[0].panelName,'سرویس');assert.equal(selector.data.inbounds[0].inboundId,1)});
 delay=2600;
 const foreign=await db.reseller.create({data:{username:'private_other_owner',password:hashPassword('LocalDemo123!'),trafficPoolGB:5000}});
 await db.resellerUser.create({data:{resellerId:foreign.id,email:'foreign-only-client',trafficGB:100,panelId:panel.id,inboundIds:JSON.stringify([{panelId:panel.id,inboundId:1}])}});
 const scoped=await api('/api/reseller/stats',rc);check('reseller ledger is scoped to its owner and cannot leak another reseller',()=>{assert.equal(scoped.status,200);assert.equal(scoped.data.trafficLedger.id,owner.id);assert.equal(scoped.data.trafficLedger.soldGB,20);assert.equal(scoped.data.trafficLedger.soldButUnusedGB,17);assert.equal(scoped.data.trafficLedger.actualUsedGB,3);const body=JSON.stringify(scoped.data);for(const privateValue of [foreign.id,foreign.username,'foreign-only-client'])assert.ok(!body.includes(privateValue));});
 const {registerHooks}=await import('node:module');
 const hooks=registerHooks({resolve(s,c,next){return next(s.startsWith('./')&&c.parentURL?.includes('/src/lib/')&&!s.endsWith('.ts')?s+'.ts':s,c);}});
 const {getInbounds}=await import('../src/lib/panel.ts');hooks.deregister();
 const nativeStart=performance.now();const native=await getInbounds({baseUrl:panel.baseUrl,token:'mock'},{timeoutMs:150});check('explicit read timeout covers delayed response body',()=>{assert.equal(native.ok,false);assert.ok(performance.now()-nativeStart<1200);});
 delay=20400;const large=await getInbounds({baseUrl:panel.baseUrl,token:'mock'});check('authoritative large read can finish after the old 20s cutoff',()=>assert.equal(large.ok,true));
 // Config change invalidates display data; failed upstream must not manufacture user state.
 fail=true;delay=0;await db.panelConfig.update({where:{id:panel.id},data:{name:'Unavailable panel'}});
 r=await api('/api/reseller/live-users',rc);check('failed remote read leaves all live fields unknown',()=>{for(const u of r.data.users){assert.equal(u.usedGB,null);assert.equal(u.expiryTime,null);assert.equal(u.enable,null);}});
 check('upstream failure hides panel name and internal message',()=>{const data=JSON.stringify(r.data);assert.ok(!data.includes('Unavailable panel'));assert.ok(!data.includes('mock unavailable'));});
 if(process.env.PLAYWRIGHT_MODULE){
  const {pathToFileURL}=await import('node:url');const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
  const browser=await chromium.launch({headless:true,channel:'chrome'});
  try{
   const context=await browser.newContext({viewport:{width:1440,height:1000}});await context.addCookies([{name:'rp_session',value:ac.slice(11),url:base}]);
   const page=await context.newPage();await page.goto(base);await page.getByRole('button',{name:'به‌روزرسانی',exact:true}).waitFor();
   async function responsive(name){
    for(const theme of ['dark','light']){
     const isDark=await page.evaluate(()=>document.documentElement.classList.contains('dark'));
     if(isDark!==(theme==='dark'))await page.getByRole('button',{name:theme==='dark'?'حالت تاریک':'حالت روشن',exact:true}).click();
     for(const viewportWidth of [320,360,390,768,1440]){
      await page.setViewportSize({width:viewportWidth,height:844});
      const width=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
      check(name+' fits '+viewportWidth+'px in '+theme,()=>assert.ok(width.scroll<=width.client+1,name+' '+theme+' '+viewportWidth+' '+JSON.stringify(width)));
     }
    }
    await page.setViewportSize({width:390,height:844});
   }
   await page.route('**/api/admin/panel-summary',async route=>{
     const response=await route.fetch();const body=await response.json();
     const now=Date.now();
     const observationHealth={completedAt:now,observed:187,skipped:0,failures:1,overdue:false,
       incident:{at:now,issues:[{username:'sample_owner',stage:'write',reason:'busy',count:1}]}};
     await route.fulfill({response,json:{...body,observationHealth}});
   });
   await page.reload();
   const warning=page.locator('details[open]').filter({hasText:'sample_owner'});
   await warning.waitFor({timeout:14500});
   assert.match(await warning.innerText(),/ثبت سابقهٔ مصرف/);
   assert.match(await warning.innerText(),/دیتابیس مشغول/);
   check('admin dashboard names the owner, operation and safe reason without opening another tab',()=>assert.ok(true));
   await responsive('admin dashboard');
   await page.unroute('**/api/admin/panel-summary');
   await page.screenshot({path:path.join(dir,'admin-traffic-desktop.png'),fullPage:true});
   await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(dir,'admin-traffic-mobile.png'),fullPage:true});
   const width=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
   check('admin dashboard fits mobile viewport',()=>assert.ok(width.scroll<=width.client+1,JSON.stringify(width)));
   fail=false;await db.panelConfig.update({where:{id:panel.id},data:{name:'Recovered panel'}});
   await selectSection(page, 'نماینده‌ها');
   const badges=page.getByLabel('آمار حجم live_owner',{exact:true});
   await badges.getByText('۳ GB',{exact:true}).waitFor({timeout:20000});
   const badgeText=await badges.innerText();
   check('representative name has remaining, sold, used and sold-unused badges',()=>{assert.ok(badgeText.includes('باقی‌مانده:'));assert.ok(badgeText.includes('فروخته‌شده:'));assert.ok(badgeText.includes('استفاده‌شده:'));assert.ok(badgeText.includes('فروخته، مصرف‌نشده:'));assert.ok(badgeText.includes('۸۰ GB'));assert.ok(badgeText.includes('۲۰ GB'));assert.ok(badgeText.includes('۳ GB'));assert.ok(badgeText.includes('۱۷ GB'));});
   const colors=await badges.locator('[data-slot="badge"]').evaluateAll(nodes=>nodes.map(n=>n.className));
   check('four representative metrics use distinct green blue amber and purple colors',()=>{assert.equal(colors.length,4);assert.ok(colors[0].includes('emerald'));assert.ok(colors[1].includes('sky'));assert.ok(colors[2].includes('amber'));assert.ok(colors[3].includes('violet'));});
   await badges.locator('..').locator('summary').click();
   const mini=page.getByLabel('نمودار حجم live_owner',{exact:true});await mini.waitFor();
   const salesLabel=await mini.getByRole('img',{name:/جزئیات فروش:/}).getAttribute('aria-label');
   check('representative row chart partitions sales into used and unused',()=>{assert.ok(salesLabel.includes('۳ GB'));assert.ok(salesLabel.includes('۱۷ GB'));});
   await page.screenshot({path:path.join(dir,'representative-volume-badges-mobile.png'),fullPage:true});
   await selectSection(page, 'داشبورد');
   await context.clearCookies();await page.getByRole('button',{name:'به‌روزرسانی',exact:true}).click();
   await page.getByRole('button',{name:'ورود به پنل',exact:true}).waitFor({timeout:15000});
   check('expired session leaves stale dashboard and returns to login',()=>assert.ok(true));
   await page.screenshot({path:path.join(dir,'session-expired-login.png'),fullPage:true});
   await context.addCookies([{name:'rp_session',value:rc.slice(11),url:base}]);
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await page.getByRole('heading',{name:'کاربران من',exact:true}).waitFor({timeout:15000});
   check('changed cookie role mounts actual representative session',()=>assert.ok(true));
   assert.ok(!(await page.locator('body').innerText()).includes('Delayed panel'));
   check('representative page hides upstream identity',()=>assert.ok(true));
   await page.getByRole('row').filter({hasText:'u1'}).waitFor({timeout:20000});
   await responsive('reseller users');
   await page.route('**/api/reseller/inbounds?display=1',async route=>{
     const response=await route.fetch();const body=await response.json();
     const option={panelId:panel.id,panelName:'test',inboundId:1,remark:'Fixture-Paris',tag:'fixture',protocol:'vless',port:443};
     await route.fulfill({response,json:{...body,inbounds:[
       {...option,inboundId:2,remark:'Fixture-Verifying',unavailable:true,syncing:true},
       option,{...option,inboundId:3,remark:'Fixture-Berlin'},
     ],pending:false,permissions:{...body.permissions,allowIpLimit:true,multiLocation:false}}});
   });
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await page.waitForTimeout(1400);
   await page.getByRole('button',{name:'کاربر جدید',exact:true}).click();
   const form=page.getByRole('dialog');
   await form.getByText('Fixture-Paris',{exact:true}).waitFor();
   const location=name=>form.getByRole('button',{name});
   assert.equal(await location(/Fixture-Verifying/).isDisabled(),true);
   assert.equal(await location(/Fixture-Verifying/).getAttribute('aria-pressed'),'false');
   assert.equal(await location(/Fixture-Paris/).getAttribute('aria-pressed'),'true');
   assert.equal(await location(/Fixture-Berlin/).getAttribute('aria-pressed'),'false');
   await location(/Fixture-Berlin/).click();
   assert.equal(await location(/Fixture-Paris/).getAttribute('aria-pressed'),'false');
   await location(/Fixture-Paris/).click();
   assert.equal(await location(/Fixture-Berlin/).getAttribute('aria-pressed'),'false');
   check('single-location accounts select only one available location',()=>assert.ok(true));
   const rnd=form.getByRole('button',{name:'ساخت نام تصادفی شش‌رقمی'});
   await rnd.click();
   const nameBox=form.getByLabel('نام کاربر جدید');
   const generated=await nameBox.inputValue(); assert.match(generated,/^[1-9][0-9]{5}$/);
   await rnd.click();assert.notEqual(await nameBox.inputValue(),generated);
   await nameBox.fill('Example-Shop');
   const nums=form.locator('input[inputmode=numeric]');
   check('device and volume start at zero and manual name stays editable',()=>{assert.match(generated,/^[1-9][0-9]{5}$/)});
   assert.equal(await nums.nth(1).inputValue(),'0');assert.equal(await nums.nth(2).inputValue(),'0');
   const presets=form.getByRole('group',{name:'انتخاب سریع حجم'});
   for(const width of [320,360,390,1440]){
     await page.setViewportSize({width,height:844});await page.waitForTimeout(260);
     const rect=await form.evaluate(el=>({w:el.clientWidth,scroll:el.scrollWidth}));
     const rows=await presets.locator('button').evaluateAll(elements=>new Set(elements.map(el=>el.offsetTop)).size);
     check('customer dialog and single-row presets at '+width,()=>{assert.ok(rect.scroll<=rect.w+1,JSON.stringify(rect));assert.equal(rows,1)});
   }
   await page.setViewportSize({width:360,height:800});
   await presets.getByRole('button').first().click();assert.equal(await nums.nth(1).inputValue(),'5');
   await form.locator('summary').first().click();await form.getByLabel('نام بستهٔ آماده').waitFor();
   await form.locator('summary').first().click();
   await page.unroute('**/api/reseller/inbounds?display=1');
   await page.route('**/api/reseller/inbounds?display=1',async route=>{const response=await route.fetch();const body=await response.json();await route.fulfill({response,json:{...body,pending:true,inbounds:[]}})});
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await form.getByText(/انتخاب‌ها محفوظ است/).waitFor({timeout:15000});
   assert.equal(await form.getByRole('button',{name:/Fixture-Paris/}).isDisabled(),true);
   assert.equal(await location(/Fixture-Paris/).getAttribute('aria-pressed'),'true');
   assert.equal(await form.getByText(/بعضی لوکیشن‌های انتخابی دیگر/).count(),0);
   assert.equal(await nameBox.inputValue(),'Example-Shop');
   check('pending catalog never loses the chosen location or enables a stale write',()=>assert.ok(true));
   await page.unroute('**/api/reseller/inbounds?display=1');
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await form.getByRole('status').filter({hasText:/انتخاب‌ها محفوظ است/}).waitFor({state:'hidden',timeout:14500});
   await page.keyboard.press('Escape');
   await page.setViewportSize({width:390,height:844});
   let editPayload;
   await page.route('**/api/reseller/users/u1',async route=>{editPayload=route.request().postDataJSON();await route.fulfill({status:200,contentType:'application/json',body:'{"ok":true}'});});
   const userRow=page.getByRole('row').filter({hasText:'u1'});await userRow.locator('button[title="ویرایش"]:enabled').click({timeout:20000});
   const editDialog=page.getByRole('dialog');await editDialog.getByText('تعداد دستگاه (خالی = بدون تغییر)',{exact:true}).waitFor();
   let bootstrapDone=false,liveAfterSave=0;
   await page.route('**/api/reseller/bootstrap',async route=>{
     const response=await route.fetch();
     await new Promise(resolve=>setTimeout(resolve,850));
     bootstrapDone=true;
     await route.fulfill({response});
   });
   await page.route('**/api/reseller/live-users',async route=>{
     const response=await route.fetch();const body=await response.json();
     if(bootstrapDone)liveAfterSave++;
     await route.fulfill({response,json:{...body,pending:false,dataComplete:true,users:body.users.map(row=>row.email==='u1'?{...row,liveFresh:true,usedGB:0,totalGB:20,enable:true,expiryTime:Date.now()+864000000}:row)}});
   });
   const saved=page.waitForResponse(r=>r.url().endsWith('/api/reseller/users/u1')&&r.request().method()==='PUT');
   await editDialog.getByRole('button',{name:'ذخیره',exact:true}).click();await saved;
   check('unchanged browser edit omits device limit, expiry, status and memberships',()=>{for(const key of ['ipLimit','expiryDate','enable','inbounds'])assert.ok(!(key in editPayload),key+' unexpectedly sent');});
   await page.waitForResponse(r=>r.url().endsWith('/api/reseller/bootstrap'),{timeout:10000});
   await userRow.locator('button[title="غیرفعال‌سازی"]:enabled').waitFor({timeout:5800});
   assert.ok(liveAfterSave>0,'no live read after bootstrap finished');
   check('slow bootstrap cannot overwrite the post-edit status or leave the row stale',()=>assert.ok(true));
   await page.unroute('**/api/reseller/bootstrap');
   await page.unroute('**/api/reseller/live-users');
   await page.unroute('**/api/reseller/users/u1');
   await page.route('**/api/reseller/users/u1/reset-traffic',route=>route.fulfill({json:{ok:true}}));
   await page.route('**/api/reseller/live-users',async route=>{
     const response=await route.fetch();const body=await response.json();
     await route.fulfill({response,json:{...body,pending:false,stale:false,dataComplete:true,users:body.users.map(row=>row.email==='u1'?{...row,liveFresh:true,usedGB:0,totalGB:20,enable:false,expiryTime:0}:row)}});
   });
   await userRow.locator('button[title="ریست ترافیک"]:enabled').click();
   await userRow.locator('button[title="فعال‌سازی"]:enabled').waitFor({timeout:5800});
   await userRow.getByText('۰ / ۲۰ GB',{exact:true}).waitFor({timeout:3000});
   check('traffic reset reads actual zero usage and confirmed disabled status without manual reload',()=>assert.ok(true));
   await page.unroute('**/api/reseller/users/u1/reset-traffic');
   await page.unroute('**/api/reseller/live-users');

   await selectSection(page, 'آمار و مصرف');
   const ownChart=page.getByLabel('نمودار حجم و فروش من',{exact:true});await ownChart.getByText('۱۷ GB',{exact:true}).first().waitFor({timeout:20000});
   check('representative sees its own sold-unused chart without other account data',()=>assert.ok(true));
   {
    const sales=ownChart.locator('[role="img"]').first();
    const salesLabel=await sales.getAttribute('aria-label');
    const parts=await sales.locator('span').evaluateAll(elements=>elements.map(el=>({
     color:getComputedStyle(el).backgroundColor,width:el.style.width
    })));
    const progress=await ownChart.locator('.pv-gauge-progress').getAttribute('stroke-dasharray');
    check('reseller gauge shows 15% used, with amber 3 GB and purple 17 GB sales segments',()=>{
     assert.ok(salesLabel.includes('۱۷ GB') && salesLabel.includes('۳ GB'));
     assert.deepEqual(parts,[{color:'rgb(245, 158, 11)',width:'15%'},{color:'rgb(139, 92, 246)',width:'85%'}]);
     assert.equal(parseFloat(progress),0.15*75);
    });
   }
   await page.screenshot({path:path.join(dir,'reseller-quota-chart-mobile.png'),fullPage:true});
   const ownWidth=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));check('reseller volume chart fits mobile viewport',()=>assert.ok(ownWidth.scroll<=ownWidth.client+1));
   await responsive('reseller usage');
   await selectSection(page, 'تنظیمات حساب');
   await page.getByRole('heading',{name:'اتصال فروش به میرزا',exact:true}).waitFor();
   await responsive('reseller settings');
   await selectSection(page, 'پیگیری عملیات');
   await page.getByRole('heading',{name:'پیگیری عملیات کاربران',exact:true}).waitFor();
   await responsive('reseller operations');
   await page.setViewportSize({width:320,height:740});
   for (const [lang,label,tab] of [['en','English','My users'],['ar','العربية','المستخدمون لدي'],['tr','Türkçe','Kullanıcılarım'],['ru','Русский','Мои пользователи'],['fa','فارسی','کاربران من']]) {
    await page.getByRole('button',{name:'زبان / Language',exact:true}).click();
    await page.getByRole('dialog').getByRole('button',{name:label,exact:true}).click();
    await page.keyboard.press('Escape');
    await page.locator('.pv-trigger').click();
    await page.locator('.pv-drawer').getByRole('button',{name:tab,exact:true}).waitFor({timeout:5000});
    await page.keyboard.press('Escape');
    await page.locator('.pv-drawer').waitFor({state:'hidden'});
    const heading={en:'User operations',ar:'متابعة عمليات المستخدمين',tr:'Kullanıcı işlemleri',ru:'Операции с пользователями',fa:'پیگیری عملیات کاربران'}[lang];
    await page.getByRole('heading',{name:heading,exact:true}).waitFor({timeout:5000});
    const mainHeading=await page.getByRole('heading',{name:heading,exact:true}).innerText();
    check('320px translated operations content '+lang,()=>assert.equal(mainHeading.trim(),heading));
    const layout=await page.evaluate(()=>[document.documentElement.lang,document.documentElement.dir,document.documentElement.scrollWidth<=document.documentElement.clientWidth+1]);
    check('320px navigation '+lang,()=>assert.deepEqual(layout,[lang,['fa','ar'].includes(lang)?'rtl':'ltr',true]));
    const accountTab={en:'Account settings',ar:'إعدادات الحساب',tr:'Hesap ayarları',ru:'Настройки аккаунта',fa:'تنظیمات حساب'}[lang];
    const operationsTab={en:'Operations',ar:'متابعة العمليات',tr:'İşlemler',ru:'Операции',fa:'پیگیری عملیات'}[lang];
    await selectSection(page, tab);
    const create={en:'New user',ar:'مستخدم جديد',tr:'Yeni kullanıcı',ru:'Новый пользователь',fa:'کاربر جدید'}[lang];
    await page.getByRole('button',{name:create,exact:true}).waitFor({timeout:5000});
    for (const section of [tab,accountTab]) {
      if(section===accountTab) await selectSection(page, accountTab);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
      check('320px '+lang+' '+section,()=>assert.ok(overflow<=1,'overflow: '+overflow));
    }
    await selectSection(page, operationsTab);
    await page.getByRole('heading',{name:heading,exact:true}).waitFor({timeout:5000});
   }
   await context.close();
   async function deviceLogin(){
    const r=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({username:'live_owner',password:'LocalDemo123!'})});
    assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];
   }
   const firstLogin=await deviceLogin(), secondLogin=await deviceLogin();
   const devices=(await api('/api/auth/devices',secondLogin)).data.devices;
   check('both synthetic sessions are visible',()=>{assert.equal(devices.length,2);assert.equal(devices.filter(d=>d.current).length,1);});
   async function disconnectDevice(cookie,id){
    return (await fetch(base+'/api/auth/devices',{method:'DELETE',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:JSON.stringify({id})})).status;
   }
   const otherDevice=devices.find(d=>!d.current).id;
   assert.equal(await disconnectDevice(ac,otherDevice),409);
   assert.equal(await disconnectDevice(secondLogin,devices.find(d=>d.current).id),409);
   assert.equal(await disconnectDevice(secondLogin,otherDevice),200);
   const disconnected=await api('/api/auth/devices',firstLogin),remaining=await api('/api/auth/devices',secondLogin);
   check('owner can revoke only its other session',()=>{assert.equal(disconnected.status,401);assert.equal(remaining.data.devices.length,1);assert.ok(remaining.data.devices[0].current);});
  }finally{await browser.close();}
 }
 fail=false;await db.panelConfig.update({where:{id:panel.id},data:{name:'Delayed panel'}});delay=2600;
 delay=7000;
 writeFileSync(path.join(root,'.local-dev/live-ui.json'),JSON.stringify({base,cookie:ac,representativeCookie:rc,fixtureDir:dir,mockBase:panel.baseUrl}));
 console.log(`LIVE REGRESSION PASS ${checks}; fixture ${base}`);
 if(process.argv.includes('--keep')){console.log('UI_READY');await new Promise(r=>process.stdin.once('data',r));}
}catch(e){console.error(e);console.error('Fixture logs:',dir);process.exitCode=1;}
finally{if(app){if(process.platform==='win32')await run('taskkill.exe',['/PID',String(app.pid),'/T','/F']).catch(()=>{});else app.kill('SIGTERM');}if(mock)mock.close();if(db)await db.$disconnect();}
