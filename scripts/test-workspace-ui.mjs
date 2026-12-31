// Run against an isolated loopback Next build with an empty SQLite database.
// All API responses are synthetic. No API request reaches the server.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const origin = process.argv[2];
assert.match(origin ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const output = process.env.PV_UI_SHOTS;
if (output) mkdirSync(output, { recursive: true });

const time = Date.now();
const days = 86400000;
const names = ["North", "Nimbus", "Oxygen", "Nova", "Atlas"];
const inbounds = names.map((tag, i) => ({
  tag, inboundTag: tag, remark: tag, panelName: "Edge", panelId: "demo", inboundId: i + 1, protocol: "vless", port: 4000 + i,
  clientsCount: i + 3, unavailable: i === 4, syncing: false,
}));
const users = ["Parsa", "Laleh", "Arvin", "Darya", "Soren", "Tara", "Radin", "Ramin"].map((name, i) => ({
  email: name + "-sample", id: "c" + i, subId: "test" + i, name, subLink: origin + "/s/test" + i,
  ownerName: "Demo", usedGB: [5, 23, 3.75, 12, 4, 9.16, 0, 7][i], trafficGB: 25, totalGB: 25,
  liveFresh: true, autoRenewalEnabled: i % 2 === 0, enable: i !== 2, expiryTime: time + (i + 1) * 3 * days,
  lastSubFetch: time - days, inboundRefs: inbounds.slice(0, 3), inboundTags: names.slice(0,3),
}));
const permissions = { usageBilling: true, multiLocation: true, allowIpLimit: true,
  trafficPoolGB: 250, allocatedGB: 200, consumedGB: 0, meteredGB: 63.91, remainingGB: 186.09 };
const saved = { brandName: "Demo Network", domainVerified: true, allowWhitelabel: true, provider: "arvan", customDomain: "demo.example.com" };
const rows = ["Demo","Cloud","Wave","Link"].map((name,i) => ({
  name, id: "r"+i, poolGB: 250, soldGB: 200, unsoldGB: 50, actualUsedGB: 63.91, soldButUnusedGB: 136.09,
  unlimitedUsers: 0, consumedHistoricalGB: 0, reservedGB: 0, forfeitedGB: 0, usageKnownUsers: 8, users: 8,
}));
const trafficLedger = {available: true, resellers: rows, totals: {allocatedToResellersGB: 1000, soldToUsersGB: 800, unsoldGB: 200,
  actualUsedGB: 255.64, soldButUnusedGB: 544.36, consumedHistoricalGB: 0, reservedGB: 0, forfeitedGB: 0, soldUnlimitedUsers: 0}};
const traffic = names.map((tag,i) => ({tag, panelName:"Edge", clients: i+3, upGB: i+2, downGB: i*4+10, usedGB: i*5+12}));
const observations = users.map((u,i) => ({ id:u.id, email:u.email, labels: i===2 ? ["Studio"] : [], lastOnline:time-2*days }));
const totals = {users: 32, resellers: 4, activeResellers: 3, logs: 25};
const logs = [{id:"demo",actorName:"Demo",actorType:"RESELLER",action:"ساخت کاربر",createdAt:time,detail:"Demo"}];
const routes = {
  "/admin/2fa": {totpEnabled:false}, "/reseller/2fa": {totpEnabled:false},
  "/admin/support-contact": {username:""}, "/admin/credit-telegram": {chatId:"",configured:false},
  "/admin/event-webhook": {enabled:false,deliveries:[]},
  "/public/brand": {brand:"PvNetWork"}, "/credit-alerts":{warnings:[]}, "/auth/devices":{devices:[]},
  "/admin/overview": {stats: totals, trafficLedger, recentLogs:logs, charts:{
    resellersBreakdown: rows.map(r => ({name:r.name, users:r.users})),
    usersSeries:[1,3,2,6,4,8,7,3,6,9,7,10,8,12].map((count,i)=>({count,date:new Date(time-(13-i)*days).toISOString()}))}},
  "/admin/panel-summary": {state:"ONLINE", pending:false, configured:true, trafficByInbound: traffic, trafficLedger,
    panel:{connected:true,panelsCount:2,inbounds:5,clients:25,totalUp:135*2**30,totalDown:1227*2**30},
    observationHealth:{observed:32,skipped:0,failures:0,completedAt:time},systemHealth:{freeBytes:20*2**30,lastBackup:time,low:false,delivery:[]}},
  "/admin/resellers":{resellers:rows.map((r,i)=>({...permissions,...r,username:r.name,usersCount:r.users,active:i!==2,inbounds,allowWhitelabel:true}))},
  "/admin/users": {users,owners:[["r0","Demo"]],labels:[],page:0,total:8,all:8,managed:0},
  "/admin/customer-observations":{users:observations}, "/admin/inbounds":{inbounds}, "/admin/logs":{logs},
  "/admin/backups":{files:[],scheduled:true}, "/admin/backups/restore":{allowed:false,reason:"Demo"},
  "/admin/panel-config":{panels:[]}, "/admin/brand":{brand:"PvNetWork"}, "/admin/operations":{operations:[]},
  "/reseller/bootstrap":{users,permissions,inbounds,brand:saved}, "/reseller/inbounds":{inbounds,permissions},
  "/reseller/live-users":{users,pending:false,stale:false,panelConnected:true,dataComplete:true,currentUsageGB:63.91},
  "/reseller/plans":{plans:[]}, "/reseller/online":{online:users.slice(0,2).map(u=>u.email),onlineCount:2},
  "/reseller/customer-tools":{users:observations}, "/reseller/customer-tools/status":{batch:null},
  "/reseller/subscription-groups":{groups:[{id:"g1",name:"Studio",emails:[users[2].email]}]},
  "/reseller/stats":{stats:{...permissions,usersCount:8,activeUsers:7,expiredUsers:0,inboundsCount:5},trafficLedger:rows[0],
    charts:{trafficByInbound:traffic.slice(0,2),locationCoverage:{unattributedGB:34.91,unattributedUsers:4},
      usersPerInbound:traffic.map(({tag,clients})=>({tag,users:clients})),topUsers:users,statusBreakdown:[{name:"فعال",value:7},{name:"غیرفعال",value:1}]}},
  "/reseller/server-status":{ok:true,up:1500000,down:700000,cpu:17,memUsed:2**30,memTotal:4*2**30,tcpCount:45,xrayRunning:true},
  "/reseller/whitelabel":{whitelabel:saved}, "/reseller/operations":{operations:[]},
  "/reseller/support-members":{members:[]}, "/reseller/support-contact":{username:""},
  "/reseller/mirza":{mirza:{enabled:false,chatId:"",hasToken:false}}, "/reseller/mirza/api-token":{hasToken:false},
  "/reseller/telegram":{telegram:{enabled:false,chatId:"",hasToken:false}},
  "/support/customers":{users:users.map(u=>({...u,enabled:u.enable,expiry:u.expiryTime})),more:false},
};
const errors = [], unknown = new Set();

let checks = 0;
const unlabeled = new Set();
async function scenario(browser,role,width,locale,dark) {
  const context = await browser.newContext({viewport:{width,height:width<600?844:930},reducedMotion:"reduce",serviceWorkers:"block",colorScheme:dark?"dark":"light"});
  try {
    await context.addInitScript(lang => localStorage.setItem("pv-display-v1:guest",lang+(lang==="fa"?":persian":":gregory")),locale);
    await context.route("**/*",route=>{
      const req=route.request(), url = new URL(req.url());
      if (url.origin !== origin || req.method() !== "GET") {
        errors.push([role,req.method(),url.pathname]); return route.abort();
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const key=url.pathname.slice(4);
      if (key==="/auth/me") return route.fulfill({json:{user:role?{role,uid:"demo",username:"Demo"}:null}});
      if (!routes[key]) unknown.add(key);
      return route.fulfill({json:routes[key] || {}});
    });
    const page=await context.newPage();
    page.setDefaultTimeout(7500);
    page.on("pageerror",error=>{console.error(error.message,[...unknown]);errors.push([role,error.message]);});
    const capture=async (name,save=true)=>{
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(140);
      assert.equal(await page.locator("html.dark").count(),Number(dark),name+" theme");
      const failures=await page.evaluate(()=>{
        const items=[document.documentElement,...document.querySelectorAll('[role=dialog],.pv-records [data-slot=table-container],.pv-content, .pv-filters,.pv-utility,.pv-action-row')];
        return items.filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2 && (innerWidth<=740 || !e.matches('[data-slot=table-container]')))
          .map(e=>[e.className,e.clientWidth,e.scrollWidth]);
      });
      if(failures.length) errors.push([name,width,locale,failures]);
      if(locale==="fa" && !dark) {
        const unnamed=await page.locator("button:visible, a:visible, [role=switch]:visible").evaluateAll(els=>
          els.filter(el=>![
            el.innerText,el.title,el.getAttribute("aria-label"),
            el.getAttribute("aria-labelledby")?.split(" ").map(id=>document.getElementById(id)?.innerText).join(" "),
            el.querySelector("img")?.alt,el.querySelector("svg title")?.textContent,
            ...(Array.from(el.labels||[]).map(label=>label.innerText)),
          ].some(item=>item?.trim())).map(el=>el.outerHTML.slice(0,125)));
        for(const entry of unnamed) unlabeled.add(name+" "+entry);
      }
      if(output && save) await page.screenshot({path:path.join(output,[name,width,locale,dark?"dark":"light"].join("-")+".png"),animations:"disabled"});
      checks++;
    };
    await page.goto(origin,{waitUntil:"networkidle"});
    await page.locator("html[lang="+locale+"]").waitFor();
    if(!role){
      await page.locator("#username").waitFor();
      await page.locator(".pv-orbit svg").waitFor();
      assert.equal(await page.locator(".pv-orbit").evaluate(el=>el.getAnimations({subtree:true}).length),0);
      await capture("login");
      await page.locator(".pv-login-fields button[type=button]").click();
      assert.equal(await page.locator("#password").getAttribute("type"),"text");
      await page.locator(".pv-utility button").last().click();
      assert.equal(await page.locator("html.dark").count(),Number(!dark));
      await page.locator(".pv-utility button").last().click();
      assert.equal(await page.locator("html.dark").count(),Number(dark));
      {
        await page.locator(".pv-utility button").first().click();
        await page.locator("button[lang=en]").click();
        await page.locator("html[dir=ltr][lang=en]").waitFor();
        await page.keyboard.press("Escape");
        await capture("english",false);
        if(locale!=="en"){
          await page.locator(".pv-utility button").first().click();
          await page.locator("button[lang="+locale+"]").click();
          await page.locator("html[lang="+locale+"]").waitFor();
          await page.keyboard.press("Escape");
        }
        for (const [name,url] of [["guide","/guide/reseller-operations"],["mirza","/guide/mirza-bot"],["apps","/apps"]]){
          const response=await page.goto(origin+url,{waitUntil:"networkidle"});
          assert.equal(response.status(),200);
          await page.locator("main h1").waitFor();
          await capture(name);
          for (const value of [!dark,dark]){
            await page.locator("[data-theme-toggle]").click();
            assert.equal(await page.locator("html.dark").count(),Number(value),name+" toggle");
          }
        }
      }
      return;
    }
    await page.locator(".pv-workspace").waitFor();
    const mobile=width<=1120, isAdmin=role==="ADMIN";
    if (role==="SUPPORT"){ await page.locator("article").first().waitFor(); await capture("support");return; }
    await page.locator(isAdmin?".pv-trends .recharts-surface":".pv-subscribers tbody tr").first().waitFor();
    await capture(role);
    if(isAdmin) {
      const trend = page.locator(".pv-growth");
      const buttons = trend.locator("button");
      await buttons.first().click();
      assert.equal(await trend.locator("ul li").count(),7);
      await trend.locator(".pv-previous").waitFor();
      await buttons.nth(3).click();
      await trend.locator(".recharts-bar-rectangle").first().waitFor();
      assert.equal(await trend.locator(".recharts-bar-rectangle").count(),7);
      await buttons.nth(1).click();
      await buttons.nth(2).click();
      assert.equal(await trend.locator("ul li").count(),14);
      assert.equal(await trend.locator(".pv-previous").count(),0);
      const slice = page.locator(".pv-slices button").first();
      await slice.focus();
      await page.keyboard.press("Enter");
      assert.equal(await slice.getAttribute("aria-pressed"),"true");
      await page.keyboard.press("Escape");
      assert.equal(await slice.getAttribute("aria-pressed"),"false");
    }
    assert.equal(await page.locator(".pv-utility a").getAttribute("href"),"/guide/reseller-operations");
    if (!isAdmin){
      const sortHeaders=page.locator(".pv-subscribers thead button:visible");
      assert.equal(await sortHeaders.count(),4);
      await sortHeaders.first().click();
      assert.equal(await page.locator(".pv-subscribers th").first().getAttribute("aria-sort"),"ascending");
      assert.match(await page.locator(".pv-subscribers tbody tr").first().innerText(),/Arvin/);
      await sortHeaders.first().click();
      assert.equal(await page.locator(".pv-subscribers th").first().getAttribute("aria-sort"),"descending");
      const search=page.locator(".pv-search input");
      await search.fill("Parsa");
      assert.equal(await page.locator(".pv-subscribers tbody tr").count(),1);
      await search.fill("");
      await page.locator(".pv-actions button").last().click();
      await page.locator("[role=dialog]").waitFor();
      assert.equal(await page.locator('[role=dialog] button[aria-pressed=true]:not([data-slot])').count(),4);
      const choices=page.locator(".pv-quick-volumes button");
      assert.equal(await choices.count(),8);
      assert.equal(await choices.evaluateAll(buttons => new Set(buttons.map(b=>b.offsetTop)).size),1);
      assert.ok(await choices.evaluateAll(buttons => buttons.every(b=>b.scrollWidth <= b.clientWidth+1)));
      await capture("create");
      await choices.last().click();
      assert.equal(await page.locator("#create-quota").inputValue(),"100");
      assert.equal(await choices.last().getAttribute("aria-pressed"),"true");
      assert.equal(await page.locator("#create-devices").inputValue(),"0");
      await page.keyboard.press("Escape");
      await page.locator("[role=dialog]").waitFor({state:"hidden"});
      await page.locator(".pv-subscribers tbody tr").first().locator("td").last().locator("button[aria-label]").nth(-2).click();
      await page.locator("[role=dialog]").waitFor();
      await page.locator("#edit-name").waitFor();
      await capture("edit");
      await page.locator(".pv-quick-volumes button").first().click();
      assert.equal(await page.locator("#edit-quota").inputValue(),"10");
      await page.keyboard.press("Escape");
      await page.locator("[role=dialog]").waitFor({state:"hidden"});
    }
    const ids=isAdmin?["resellers","users","settings","logs","operations","backups","locations"]:["stats","operations","brand","account","support"];
    for(const [index,id] of ids.entries()){
      if(mobile)await page.locator(".pv-trigger").click();
      const nav=page.locator(mobile?".pv-drawer nav":".pv-rail nav");
      await nav.locator("button").nth(index+1).click();
      await page.locator('[data-view="'+id+'"]').waitFor();
      if(mobile)await page.locator(".pv-drawer").waitFor({state:"hidden"});
      if(id==="resellers"||id==="users")await page.locator("tbody tr").first().waitFor();
      if(id==="locations"){
        const cards=page.locator(".orbit-cards article");
        await cards.first().waitFor();
        assert.equal(await cards.count(),names.length);
        const search=page.locator(".orbit-controls input");
        await search.fill(" north ");
        assert.equal(await cards.count(),1);
        assert.equal(await cards.locator("strong").first().innerText(),"North");
        await search.fill("missing");
        assert.equal(await cards.count(),0);
        await search.fill("");
        await page.locator(".orbit-controls select").selectOption("clients");
        assert.equal(await cards.locator("strong").first().innerText(),"Atlas");
        await page.locator(".orbit-controls select").selectOption("name");
        assert.equal(await cards.locator("strong").nth(1).innerText(),"Nimbus");
        await page.locator(".orbit-controls button").click();
        await page.evaluate(()=>window.scrollTo(0,0));
      }
      if(id==="stats"){
        await page.locator(".pv-speed .recharts-surface").first().waitFor();
        await page.locator(".pv-breakdown .pv-wheel").waitFor();
        const locations=page.locator("[data-location-usage]");
        await locations.locator("[data-location-shared]").waitFor();
        await locations.locator(".pv-ranks li").first().waitFor();
        assert.equal(await locations.locator(".pv-ranks li").count(),2);
        await locations.locator("summary").click();
        assert.equal(await locations.locator("details li").count(),5);
        assert.doesNotMatch(await locations.locator("details").innerText(),/GB/);
        assert.equal(await locations.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
        await locations.locator("summary").click();
        const freeze=page.locator(".pv-freeze");
        await freeze.click();
        assert.equal(await page.locator(".pv-speed").getAttribute("data-paused"),"true");
        await freeze.click();
        assert.equal(await page.locator(".pv-speed").getAttribute("data-paused"),"false");
        await page.evaluate(()=>window.scrollTo(0,0));
      }
      await capture(role+"-"+id);
      if (id==="resellers") {
        await page.locator(".pv-partners summary").first().click();
        await capture("details",false);
      }
    }
  } finally { await context.close(); }
}
async function verifyWorkspace() {
const browser=await chromium.launch({channel:process.env.PV_BROWSER || "chrome",headless:true});
try {
  for(const [width,locale] of [[1440,"fa"],[390,"fa"],[320,"fa"],[320,"en"],[1024,"ar"],[1280,"tr"],[375,"ru"]]) for (const dark of [false,true]){
    for(const role of [null,"ADMIN","RESELLER","SUPPORT"]) {
      console.log(width,locale,role??"login");await scenario(browser,role,width,locale,dark);
    }
  }
  assert.deepEqual([...unlabeled],[],"Controls without a name");
  assert.deepEqual([...unknown],[],"An API mock is missing");
  assert.deepEqual(errors,[]);
  console.log("PASS",checks,"workspace views. All API traffic mocked, no write or external requests.");
} finally { await browser.close(); }
}

async function verifyMotion(noWebGL=false) {
  const instance=await chromium.launch({
    channel:process.env.PV_BROWSER || "chrome", headless:true,
    args:noWebGL?["--disable-webgl"]:["--enable-unsafe-swiftshader","--use-angle=swiftshader"],
  });
  const errors=[];
  try {
    for(const [role,width] of (noWebGL?[[null,1440]]:[[null,1440],["ADMIN",390],["ADMIN",320]])){
      const context=await instance.newContext({viewport:{width,height:width<600?844:930},serviceWorkers:"block",colorScheme:"dark",reducedMotion:"no-preference"});
      let loads=0;
      const retry=width===320 && !noWebGL;
      await context.route("**/*",route=>{
        const req=route.request(), url = new URL(req.url());
        if (url.origin!==origin || req.method()!=="GET") {errors.push([req.method(),url.pathname]);return route.abort();}
        if (url.pathname==="/pv-stack.glb") {
          loads++;
          if(retry && loads===1)return route.fulfill({status:404,body:"missing model"});
        }
        if (!url.pathname.startsWith("/api/")) return route.continue();
        const key=url.pathname.slice(4);
        if(key==="/auth/me")return route.fulfill({json:{user:role?{role,uid:"demo",username:"Demo"}:null}});
        if(!routes[key])errors.push(["unknown",key]);
        return route.fulfill({json:routes[key] || {}});
      });
      const page=await context.newPage();
      page.setDefaultTimeout(12500);
      page.on("pageerror",error=>{console.error(error.message);errors.push(error.message);});
      await page.goto(origin,{waitUntil:"networkidle"});
      const trigger=page.locator(role?".pv-stack-dashboard":".pv-stack-login");
      await trigger.waitFor();
      assert.equal(loads,0,"The initial view must not fetch the model");
      await trigger.click();
      await page.locator(".pv-viewer").waitFor();
      if(retry) {
        await page.getByText("نمای ثابت روی این دستگاه",{exact:true}).waitFor();
        assert.equal(loads,1);
        await page.keyboard.press("Escape");
        await page.locator(".pv-viewer").waitFor({state:"hidden"});
        await trigger.click();
      }
      if(noWebGL){
        await page.locator(".pv-stack-still").waitFor();
        await page.getByText("نمای ثابت روی این دستگاه",{exact:true}).waitFor();
        assert.equal(await page.locator(".pv-stage-3d canvas").count(),0);
        assert.equal(loads,0);
      }else{
        const stage=page.locator(".pv-stage-3d");
        await stage.locator("canvas").waitFor();
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(1000);
        assert.equal(loads,retry?2:1);
        assert.ok(await page.locator(".pv-viewer").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        if(output)await page.screenshot({path:path.join(output,"3d-"+width+"-fa-dark.png")});
        const canvas=stage.locator("canvas");
        await stage.focus();
        const rect=await canvas.boundingBox();
        const snap=()=>page.screenshot({clip:{x:rect.x+8,y:rect.y+8,width:rect.width-16,height:rect.height-16}});
        const frame=await snap();
        // Compare rendered colors. GPU antialiasing can vary across frames.
        const difference=async image=>page.evaluate(async ([left,right])=>{
          const pixels=async encoded=>{
            const img=new Image();
            img.src="data:image/png;base64,"+encoded;
            await img.decode();
            const ctx=new OffscreenCanvas(img.width,img.height).getContext("2d");
            ctx.drawImage(img,0,0);
            return ctx.getImageData(0,0,img.width,img.height).data;
          };
          const [a,b]=await Promise.all([pixels(left),pixels(right)]);
          let delta=0;
          for(let i=0;i<a.length;i++) delta+=Math.abs(a[i]-b[i]);
          return delta/a.length;
        },[frame.toString("base64"),image.toString("base64")]);
        await stage.press("ArrowRight");
        await page.waitForTimeout(300);
        const changed=await difference(await snap());
        assert.ok(changed>1,"Keyboard rotation");
        await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
        await page.mouse.down();
        await page.mouse.move(rect.x+rect.width*.8,rect.y+rect.height*.65,{steps:6});
        await page.mouse.up();
        const controls=page.locator(".pv-stage-3d + div button");
        await controls.first().click();
        await controls.last().click();
        await controls.nth(1).click();
        await page.waitForTimeout(450);
        await stage.focus();
        const reset=await snap();
        const residual=await difference(reset);
        console.log("Pixel delta after rotation and reset",width,changed,residual);
        assert.ok(residual<.6 && residual<changed*.1,"Reset should restore the model");
      }
      await page.keyboard.press("Escape");
      await page.locator(".pv-viewer").waitFor({state:"hidden"});
      console.log("PASS model",width,noWebGL?"static":"interactive");
      if(!role && !noWebGL) {
        for(const target of ["/guide/reseller-operations","/guide/mirza-bot"]){
          await page.goto(origin+target,{waitUntil:"networkidle"});
          const missing=await page.locator('a[href^="#"]').evaluateAll(links=>links.map(a=>decodeURIComponent(a.hash.slice(1))).filter(key=>key&&!document.getElementById(key)));
          assert.deepEqual(missing,[]);
          await page.evaluate(()=>window.scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*.5));
          await page.waitForTimeout(1000);
          console.log("Guide",target,await page.evaluate(()=>[scrollY,document.documentElement.scrollHeight,document.querySelector("main").offsetHeight,getComputedStyle(document.querySelector(".pv-reading-progress")).transform]));
          await page.waitForFunction(()=>{const el=document.querySelector(".pv-reading-progress"); if(!el)return false;const size=new DOMMatrix(getComputedStyle(el).transform).a;return size>.1&&size<.95;});
          console.log("PASS scroll and anchors",target);
        }
        await page.goto(origin,{waitUntil:"networkidle"});
        await page.locator("[data-theme-toggle]").click();
        await page.reload({waitUntil:"networkidle"});
        assert.equal(await page.locator("html.dark").count(),0,"Theme must survive a reload");
        console.log("PASS theme persistence");
      }
      await context.close();
    }
    assert.deepEqual(errors,[]);
  } finally {await instance.close();}
}

if (!process.argv.includes("--motion-only")) await verifyWorkspace();
if (!process.argv.includes("--views-only")) {
  await verifyMotion(true);
  await verifyMotion();
}
