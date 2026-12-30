import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { adminManagedResellers } from "@/lib/reseller-ownership";
import { normalizedLabels } from '@/lib/customer-model';
import { indexScopedPanels, scopeBridgeBundles } from '@/lib/bridge-snapshot';
import { buildSubLinkFromPanel, getAllPanelInboundsForUi } from "@/lib/panel-manager";
import { canonicalUserUsage, parseInboundRefs } from "@/lib/reseller-helpers";
import { subscriptionFetchTimes } from "@/lib/subscription-fetch-time";

export async function GET(req: NextRequest) {
  if (!await requireAdmin()) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });
  const search = req.nextUrl.searchParams;
  const paged = search.has("page");
  const owner = search.get('owner'), label = search.get('label');
  const term = (search.get('q') || '').trim().toLowerCase();
  const [all, transferred, configs, meta] = await Promise.all([
    db.resellerUser.findMany({ include: { reseller: { select: { name: true, username: true, allowWhitelabel: true, domainVerified: true, customDomain: true, verifyToken: true } } }, orderBy: [{ createdAt: "desc" }, { id: 'asc' }] }),
    adminManagedResellers(),
    db.panelConfig.findMany({ orderBy: [{ sortOrder: 'asc' }, { updatedAt: 'asc' }], select: { id: true, subBase: true, subPath: true } }),
    paged ? db.setting.findMany({where:{key:{startsWith:'customerMeta:'}},select:{key:true,value:true}}) : [],
  ]);
  const primary = configs[0];
  const byPanel = new Map(configs.map(p=>[p.id,p]));
  const labels = new Map(meta.map(row=>{
    try { return [row.key, normalizedLabels(JSON.parse(row.value).labels)] as const; }
    catch { return [row.key, [] as string[]] as const; }
  }));
  const owners = new Map<string,string>(), options = new Set<string>();
  let managed = 0;
  const matches = all.filter(u=>{
    const admin = transferred.has(u.resellerId);
    const title = admin ? 'ادمین' : u.reseller.name || u.reseller.username;
    if (admin) managed++; else owners.set(u.resellerId,title);
    const group = labels.get('customerMeta:'+u.id) || [];
    group.forEach(name=>options.add(name));
    return !paged || ((!label || group.includes(label)) &&
      (!owner || (owner==='admin' ? admin : !admin && u.resellerId===owner)) &&
      [u.name,u.email,title,transferred.get(u.resellerId)?.sourceUsername || u.reseller.username,...group].join(' ').toLowerCase().includes(term));
  });
  const page = Math.min(Math.max(0, Math.ceil(matches.length/15)-1), Math.max(0,Math.floor(Number(search.get('page')) || 0)));
  const tracked = paged ? matches.slice(page*15,page*15+15) : matches;
  const snapshot = search.get("live") === "1" ? await getAllPanelInboundsForUi() : null;
  const fresh = new Set(snapshot?.freshPanelIds || []);
  const fetchTimes = subscriptionFetchTimes(snapshot?.panels || [], tracked);
  const groups = new Map<string, number>();
  for (const u of tracked) groups.set(u.email,1+(groups.get(u.email)||0));
  const refs = (user: typeof tracked[number]) => new Set(parseInboundRefs(user.inboundIds,user.panelId || primary?.id || '').map(r=>r.panelId || primary?.id || ''));
  const unique = new Map(tracked.filter(u=>groups.get(u.email)===1).map(u=>[u.email,{subId:u.subId || '',panelIds:refs(u)}]));
  const shared = indexScopedPanels(scopeBridgeBundles(snapshot?.panels || [], unique));
  const users = tracked.map(user => {
    const required = unique.get(user.email)?.panelIds ?? refs(user);
    const scoped = groups.get(user.email)===1 ? shared.get(user.email) : scopeBridgeBundles(snapshot?.panels || [],new Map([[user.email,{subId:user.subId || '',panelIds:required}]]));
    const panels = scoped.filter(p => required.has(p.panelId));
    const stats = panels.flatMap(p => p.inbounds.flatMap(i => i.clientStats.filter(s => s.email === user.email)));
    const complete = !!snapshot?.ok && required.size > 0 && [...required].every(id => fresh.has(id) &&
      panels.some(p => p.panelId === id && p.inbounds.some(i => i.clientStats.some(s => s.email === user.email))));
    const adminManaged = transferred.has(user.resellerId);
    return {
      id: user.id, email: user.email, name: user.name, trafficGB: user.trafficGB,
      ownerId: user.resellerId, ownerName: adminManaged ? "ادمین" : user.reseller.name || user.reseller.username,
      sourceUsername: transferred.get(user.resellerId)?.sourceUsername || user.reseller.username,
      adminManaged, subLink: buildSubLinkFromPanel(user.subId || "", user.reseller, byPanel.get(user.panelId || primary?.id || "")),
      usedGB: complete ? Math.round(canonicalUserUsage(panels, user.email).usedBytes / 1073741824 * 100) / 100 : null,
      expiryTime: complete ? Math.max(...stats.map(s => s.expiryTime || 0)) : null,
      enable: complete && stats.every(s=>typeof s.enable==='boolean') ? stats.every(s => s.enable) : null,
      lastSubFetch: complete && user.subId ? fetchTimes.get(user.subId) ?? null : null,
    };
  });
  const pagination = paged ? {page, total: matches.length, all: all.length, managed, owners: [...owners], labels: [...options].sort()} : {};
  return NextResponse.json({ users, ...pagination, live: snapshot !== null, pending: snapshot?.pending || false, stale: snapshot?.stale || false }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
}
