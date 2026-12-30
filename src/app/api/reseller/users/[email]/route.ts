import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireReseller } from "@/lib/session";
import { getPanelConnection, getAllPanelInboundsFresh, buildSubLink } from "@/lib/panel-manager";
import { validateSelectableInboundSelection } from '@/lib/inbound-catalog';
import {
  getResellerWithAccess,
  validateInboundSelection,
  validatePoolAllocation,
  getAllocatedGB,
  getConsumedGB,
  withResellerLock,
  parseInboundRefs,
  stringifyInboundRefs,
  refKey,
  type InboundRef,
} from "@/lib/reseller-helpers";
import {
  updateClient,
  getClientProfile,
  attachClient,
  arePanelNodesSynchronized,
  areLinkedClientMembershipsSaved,
  detachClient,
  deleteClient,
  addClient,
  type PanelAuth,
} from "@/lib/panel";
import { randomUuid } from "@/lib/crypto";
import { deleteUserByJournal, readUserForEdit, updateUserByJournal, getQuotaState, getRequiredUserPanelIds, pendingUpdateQuota, pendingEditKind, confirmQueuedUserUpdates, hasActiveOperation, INBOUND_REVOCATION_PENDING_MESSAGE } from "@/lib/accounting-ops";
import { logActivity } from "@/lib/logger";
import { readBridgeClient } from '@/lib/bridge-client';
import { retainDetachedAccounting } from '@/lib/retained-accounting';
import { readMembershipState } from '@/lib/membership-state';

type Ctx = { params: Promise<{ email: string }> };

/** Explicit edit preparation must not inherit a pre-cancellation UI snapshot. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: 'دسترسی غیرمجاز' }, { status: 401 });
  try {
    const reseller = await getResellerWithAccess(session.uid);
    if (!reseller) return NextResponse.json({ error: 'حساب شما فعال نیست' }, { status: 403 });
    const { email: raw } = await ctx.params, email = decodeURIComponent(raw);
    const user = await db.resellerUser.findUnique({ where: { resellerId_email: { resellerId: reseller.id, email } } });
    if (!user) return NextResponse.json({ error: 'کاربر پیدا نشد' }, { status: 404 });
    const live = await readBridgeClient(reseller, email, false, true);
    if (!live.ok) return NextResponse.json({ error: live.error }, { status: 502 });
    const primary = user.panelId || (await db.panelConfig.findFirst({ orderBy: [{ sortOrder: 'asc' }, { updatedAt: 'asc' }] }))?.id || '';
    return NextResponse.json({ user: { email, trafficGB: user.trafficGB, usedGB: live.usedTraffic / 1073741824, totalGB: live.client.totalGB / 1073741824, expiryTime: live.client.expiryTime, enable: live.client.enable, inboundRefs: parseInboundRefs(user.inboundIds, primary), liveFresh: true } }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
  } catch (error) {
    console.error('prepare customer edit:', error);
    return NextResponse.json({ error: 'دریافت اطلاعات زنده برای ویرایش تأیید نشد' }, { status: 502 });
  }
}

/** ویرایش کاربر: نام، سهمیه (از پول)، انقضا، دستگاه، لوکیشن‌ها (حتی بین پنل‌ها) */
export async function PUT(req: NextRequest, ctx: Ctx) {

  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });
  const { email: rawEmail } = await ctx.params;
  const email = decodeURIComponent(rawEmail);

  try {
    const reseller = await getResellerWithAccess(session.uid);
    if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

    // Settle a previously observed edit before calculating the next delta.
    // The lookup is owner-scoped and performs only readback on the native panels.
    const editKind = await pendingEditKind(reseller.id, email);
    if (editKind === 'bulk') {
      return NextResponse.json({ error: "افزایش گروهی این کاربر در جریان است؛ ابتدا همان عملیات را ادامه دهید" }, { status: 409 });
    }
    if (editKind === 'verify') {
      await confirmQueuedUserUpdates(reseller.id, false, 9000, email);
    }
    const { tracked, editVersion } = await readUserForEdit(reseller.id, email);
    if (!tracked) return NextResponse.json({ error: "کاربر پیدا نشد" }, { status: 404 });

    if (await hasActiveOperation(reseller.id, email, ['REVOKE'])) {
      return NextResponse.json({ error: INBOUND_REVOCATION_PENDING_MESSAGE }, { status: 409 });
    }

    const primaryPanel = await db.panelConfig.findFirst({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }] });
    const primaryPanelId = primaryPanel?.id || "";
    const currentRefs = parseInboundRefs(tracked.inboundIds, tracked.panelId || primaryPanelId);

    const body = (await req.json()) as {
      name?: string;
      trafficGB?: number;
      expiryDate?: string;
      expiryDays?: number;
      extendExpiry?: { from: number; days: number };
      ipLimit?: number;
      enable?: boolean;
      inbounds?: InboundRef[];
      inboundIds?: number[];
      subId?: string;
    };
    if (!body || typeof body !== "object" || Array.isArray(body) || body.enable !== undefined && typeof body.enable !== "boolean") {
      return NextResponse.json({ error: "درخواست نامعتبر است؛ وضعیت کاربر باید مقدار درست/نادرست باشد" }, { status: 400 });
    }

    const extension = body.extendExpiry;
    if (extension !== undefined && (!extension || !Number.isSafeInteger(extension.from) || extension.from === 0 ||
        !Number.isSafeInteger(extension.days) || extension.days < 1 || extension.days > 36500 ||
        body.expiryDate !== undefined || body.expiryDays !== undefined)) {
      return NextResponse.json({ error: "تعداد روز اضافه باید عدد صحیح بین ۱ تا ۳۶۵۰۰ باشد" }, { status: 400 });
    }

    // A status-only request has no location, quota or subscription edits.
    if (typeof body.enable === 'boolean' && Object.keys(body).length === 1 && tracked.subId &&
        !await hasActiveOperation(reseller.id, email, ['UPDATE'])) {
      const enable = body.enable;
      const required = await getRequiredUserPanelIds(tracked);
      if (!required.ok) return NextResponse.json({ error: required.msg }, { status: 409 });
      const targets = await Promise.all(required.panelIds.map(async id => {
        const panel = await getPanelConnection(id);
        if (!panel.ok) return null;
        const observed = await getClientProfile(panel.conn, email);
        const client = observed.data?.client;
        const identity = client?.uuid || client?.id;
        return observed.ok && client?.subId === tracked.subId && client?.email === email && identity
          ? { conn: panel.conn, identity } : null;
      }));
      if (targets.some(t => !t)) return NextResponse.json({ error: 'هویت حساب روی همهٔ لوکیشن‌ها تأیید نشد' }, { status: 502 });
      const result = await updateUserByJournal(reseller.id, email, {
        trafficGB: tracked.trafficGB, enable, editVersion, inboundRefs: enable ? currentRefs : undefined,
        expectedInboundIds: tracked.inboundIds, statusOnly: { userId: tracked.id, subId: tracked.subId },
      }, async () => {
        const updates = await Promise.all(targets.map(t => updateClient(t!.conn, email, '', { id: t!.identity, enable })));
        return { errors: updates.flatMap(r => !r.ok && !r.pending ? [r.msg || 'تغییر وضعیت تأیید نشد'] : []),
          pending: updates.some(r => r.pending) };
      }, async () => {});
      if (!result.ok) return NextResponse.json({ error: result.msg, partial: result.partial === true }, { status: result.status });
      await logActivity({ actorType: 'RESELLER', actorName: reseller.username, action: enable ? 'فعال‌سازی کاربر' : 'غیرفعال‌سازی کاربر', detail: email, resellerId: reseller.id });
      const subLink = await buildSubLink(tracked.subId, reseller, tracked.panelId || primaryPanelId);
      return NextResponse.json({ ok: true, subLink, pending: result.pending === true, refundedGB: result.refundedGB }, { status: result.pending ? 202 : 200 });
    }

    // ---- اینباندهای زنده همه پنل‌ها ----
    const panelResult = await getAllPanelInboundsFresh();
    panelResult.panels = await retainDetachedAccounting(panelResult.panels, tracked);
    const membership = await readMembershipState(tracked);
    if (!panelResult.ok) return NextResponse.json({ error: panelResult.msg || "هیچ پنلی در دسترس نیست" }, { status: 502 });
    const inboundIndex = new Map<string, { protocol: string }>();
    const emailExistsInPanel = new Map<string, boolean>();
    for (const bundle of panelResult.panels) {
      let exists = false;
      for (const inb of bundle.inbounds) {
        inboundIndex.set(refKey({ panelId: bundle.panelId, inboundId: inb.id }), { protocol: inb.protocol });
        if (inb.clients.some((c) => c.email === email) || inb.clientStats.some((c) => c.email === email)) exists = true;
      }
      emailExistsInPanel.set(bundle.panelId, exists);
    }

    // مشخصات فعلی کاربر (از اولین پنلی که او را دارد)
    let current: { totalGB: number; expiryTime: number; enable: boolean; subId: string; protocol: string } | null = null;
    for (const panelId of new Set([...currentRefs.map(r => r.panelId), ...(membership?.panels || [])])) {
      const bundle = panelResult.panels.find((p) => p.panelId === panelId);
      if (!bundle) continue;
      for (const inb of bundle.inbounds) {
        const st = inb.clientStats.find((c) => c.email === email);
        if (st) {
          current = {
            totalGB: st.total || 0,
            expiryTime: st.expiryTime || 0,
            enable: st.enable ?? true,
            subId: tracked.subId || "",
            protocol: inb.protocol,
          };
          break;
        }
      }
      if (current) break;
    }
    if (!current) {
      const anyRef = currentRefs[0];
      const anyInbound = anyRef ? inboundIndex.get(refKey(anyRef)) : undefined;
      if (!anyInbound && !body.inbounds?.length && !body.inboundIds?.length) {
        return NextResponse.json({ error: "کاربر در پنل یافت نشد (احتمالاً حذف شده)" }, { status: 404 });
      }
      current = { totalGB: 0, expiryTime: 0, enable: true, subId: tracked.subId || "", protocol: anyInbound?.protocol || "vless" };
    }

    // سرویس مشترک UPDATE — resumable: retry همان ژورنال PARTIAL را ادامه می‌دهد

    // ---- سهمیه و پول ----
    const savedTrafficGB = await pendingUpdateQuota(reseller.id, email, tracked.trafficGB);
    const trafficGB = body.trafficGB !== undefined ? Math.max(0, Number(body.trafficGB) || 0) : savedTrafficGB;
    if (!Number.isSafeInteger(trafficGB) && trafficGB !== savedTrafficGB && trafficGB !== tracked.trafficGB) {
      return NextResponse.json({ error: "سهمیهٔ جدید از فرم گیگابایت باید عدد صحیح باشد" }, { status: 403 });
    }

    // اعتبارسنجی سهمیه در سرویس مشترک updateUserByJournal انجام می‌شود (شامل رزرو دلتا و رزرو خودِ عملیات resume)

    let expiryTime = current.expiryTime || 0;
    if (extension) {
      // The form sends its original expiry so a repeated save targets the same timestamp.
      const target = extension.from + Math.sign(extension.from) * extension.days * 86400000;
      if (!Number.isSafeInteger(target) || Math.abs(target) > 8640000000000000) {
        return NextResponse.json({ error: "تاریخ انقضای جدید خارج از محدوده است" }, { status: 400 });
      }
      if (expiryTime !== extension.from && expiryTime !== target) {
        return NextResponse.json({ error: "تاریخ انقضا تغییر کرده است. صفحه را بازخوانی کنید و دوباره روز اضافه را وارد کنید." }, { status: 409 });
      }
      expiryTime = target;
    } else if (body.expiryDate) expiryTime = new Date(body.expiryDate + "T23:59:59").getTime();
    else if (body.expiryDays && body.expiryDays > 0) expiryTime = Date.now() + body.expiryDays * 86400000;
    const expiryDays = expiryTime ? Math.ceil((expiryTime - Date.now()) / 86400000) : 0;
    if (body.ipLimit !== undefined && !reseller.allowIpLimit) return NextResponse.json({ error: "تغییر محدودیت دستگاه برای حساب شما مجاز نیست" }, { status: 403 });
    if (body.ipLimit !== undefined && (!Number.isSafeInteger(body.ipLimit) || body.ipLimit < 0 || body.ipLimit > 10000)) return NextResponse.json({ error: "محدودیت دستگاه باید عدد صحیح بین صفر تا ۱۰۰۰۰ باشد" }, { status: 400 });
    if (!Number.isSafeInteger(expiryTime) || body.expiryDays !== undefined && (!Number.isSafeInteger(body.expiryDays) || body.expiryDays < 0)) return NextResponse.json({ error: "تاریخ انقضا نامعتبر است" }, { status: 400 });
    const ipLimit = body.ipLimit;
    const enable = body.enable !== undefined ? !!body.enable : current.enable;

    // ---- اینباندهای جدید ----
    const newRefs: InboundRef[] = body.inbounds
      ? body.inbounds.map((r) => ({ panelId: r.panelId || primaryPanelId, inboundId: Number(r.inboundId) })).filter((r) => Number.isFinite(r.inboundId))
      : body.inboundIds
        ? body.inboundIds.map((inboundId) => ({ panelId: primaryPanelId, inboundId }))
        : currentRefs;
    const selection = !newRefs.length && membership ? { ok: true as const } : await validateInboundSelection(reseller, newRefs);
    if (!selection.ok) return NextResponse.json({ error: selection.msg }, { status: 403 });
    const curKeys = new Set(currentRefs.map(refKey));
    for (const ref of newRefs) {
      if (!inboundIndex.has(refKey(ref)) && !curKeys.has(refKey(ref))) {
        return NextResponse.json({ error: "اینباند انتخابی در پنل در دسترس نیست" }, { status: 400 });
      }
    }

    const newKeys = new Set(newRefs.map(refKey));
    const removed = currentRefs.filter((r) => !newKeys.has(refKey(r)));
    const explicitSelection = body.inbounds !== undefined || body.inboundIds !== undefined;
    // A previous edit may have stored the desired selection before the native
    // controller actually saved it. Use its identity-scoped profile for an
    // explicit selection, even if the request repeats the same local refs.
    const nativeMemberships = new Map<string, Set<number>>();
    const nativeIdentities = new Map<string, string>();
    if (explicitSelection) {
      const existingPanels = new Set([...currentRefs.map(r => r.panelId), ...(membership?.panels || [])]);
      for (const panelId of new Set(newRefs.map(r => r.panelId))) {
        if (!existingPanels.has(panelId) && !emailExistsInPanel.get(panelId)) continue;
        const conn = await getPanelConnection(panelId);
        if (!conn.ok) return NextResponse.json({ error: conn.msg }, { status: 502 });
        const profile = await getClientProfile(conn.conn, email);
        const client = profile.data?.client;
        const identity = client?.uuid || client?.id;
        if (!profile.ok || client?.email !== email || client.subId !== tracked.subId || !identity || !Array.isArray(profile.data?.inboundIds)) {
          return NextResponse.json({ error: 'عضویت و هویت فعلی حساب در پنل تأیید نشد' }, { status: 502 });
        }
        nativeMemberships.set(panelId, new Set(profile.data.inboundIds));
        nativeIdentities.set(panelId, identity);
        emailExistsInPanel.set(panelId, true);
      }
    }
    const added = newRefs.filter(r => !curKeys.has(refKey(r)) ||
      (nativeMemberships.has(r.panelId) && !nativeMemberships.get(r.panelId)!.has(r.inboundId)));
    const selectable = await validateSelectableInboundSelection(added, panelResult);
    if (!selectable.ok) return NextResponse.json({ error: selectable.msg }, { status: selectable.status });
    const continuingEdit = await hasActiveOperation(reseller.id, email, ['UPDATE']);
    const membershipOnly = explicitSelection &&
      body.trafficGB === undefined && savedTrafficGB === tracked.trafficGB && ipLimit === undefined &&
      !extension && !body.expiryDate && !body.expiryDays && body.enable === undefined && body.subId === undefined;

    const applyRemote = async (): Promise<{ errors: string[]; pending: boolean }> => {
    const errors: string[] = [];
    let pending = false;

    // گروه‌بندی به تفکیک پنل
    const removedByPanel = new Map<string, number[]>();
    for (const r of removed) {
      const arr = removedByPanel.get(r.panelId) || [];
      arr.push(r.inboundId);
      removedByPanel.set(r.panelId, arr);
    }
    const addedByPanel = new Map<string, number[]>();
    for (const r of added) {
      const arr = addedByPanel.get(r.panelId) || [];
      arr.push(r.inboundId);
      addedByPanel.set(r.panelId, arr);
    }

    // ۱) اتصال به اینباندهای جدید (اگر رکورد کاربر در آن پنل نیست، اول بساز)
    for (const [panelId, inboundIds] of addedByPanel) {
      const conn = await getPanelConnection(panelId);
      if (!conn.ok) { errors.push(`اتصال پنل: ${conn.msg}`); continue; }
      const proto = inboundIndex.get(refKey({ panelId, inboundId: inboundIds[0] }))?.protocol || current.protocol;
      const exists = emailExistsInPanel.get(panelId);
      if (!exists) {
        const created = await addClient(conn.conn as PanelAuth, inboundIds, proto, {
          id: randomUuid(),
          password: randomUuid(),
          email,
          limitIp: ipLimit,
          totalGB: trafficGB ? trafficGB * 1024 * 1024 * 1024 : 0,
          expiryTime,
          enable,
          subId: body.subId !== undefined ? body.subId : current.subId,
        });
        if (created.pending) pending = true;
        else if (!created.ok) errors.push(`افزودن به پنل: ${created.msg}`);
      } else {
        const r = await attachClient(conn.conn as PanelAuth, email, inboundIds, { email, subId: tracked.subId || undefined, id: nativeIdentities.get(panelId) });
        if (r.pending) pending = true;
        else if (!r.ok) errors.push(`افزودن لوکیشن‌ها: ${r.msg}`);
      }
      if (!errors.length) pending ||= !await arePanelNodesSynchronized(conn.conn, true, inboundIds);
    }

    // Preserve existing serving memberships until the new selection is ready.
    // The durable edit can be resumed without reattaching a saved target.
    if (errors.length || pending && removed.length) {
      if (!errors.length) errors.push('لوکیشن‌های جدید ثبت شدند؛ پس از آماده‌شدن آن‌ها، ویرایش را برای حذف لوکیشن‌های قبلی ادامه دهید.');
      return { errors, pending };
    }

    // ۲) جدا کردن از اینباندهای حذف‌شده
    for (const [panelId, inboundIds] of removedByPanel) {
      const conn = await getPanelConnection(panelId);
      if (!conn.ok) { errors.push(`اتصال پنل: ${conn.msg}`); continue; }
      const r = await detachClient(conn.conn as PanelAuth, email, inboundIds);
      if (!r.ok) errors.push(`جدا کردن لوکیشن‌ها: ${r.msg}`);
    }

    // ۳) به‌روزرسانی مشخصات روی همه پنل‌هایی که کاربر را دارند (قدیم + جدید)
    const panelsToUpdate = new Set<string>([
      ...currentRefs.map((r) => r.panelId),
      ...newRefs.map((r) => r.panelId),
      ...(membership?.panels || []),
    ]);
    for (const panelId of panelsToUpdate) {
      if (membershipOnly || !emailExistsInPanel.get(panelId)) continue;
      const conn = await getPanelConnection(panelId);
      if (!conn.ok) { errors.push(`اتصال پنل: ${conn.msg}`); continue; }
      const proto = inboundIndex.get(refKey({ panelId, inboundId: newRefs[0]?.inboundId ?? -1 }))?.protocol || current.protocol;
      const upd = await updateClient(conn.conn as PanelAuth, email, proto, {
        email,
        id: undefined,
        limitIp: ipLimit,
        totalGB: extension && body.trafficGB === undefined && savedTrafficGB === tracked.trafficGB ? undefined : trafficGB * 1073741824,
        expiryTime: extension || body.expiryDate || body.expiryDays ? expiryTime : undefined,
        enable: body.enable === undefined ? undefined : enable,
        subId: body.subId !== undefined ? body.subId : current.subId,
      });
      if (!upd.ok) {
        if (upd.pending) pending = true;
        else errors.push(`ویرایش: ${upd.msg}`);
      }
    }

    // Verify the exact requested selection before a successful or queued
    // local commit. Quota confirmation alone cannot prove membership.
    if (!errors.length && (explicitSelection || continuingEdit && !pending)) {
      for (const panelId of new Set([...newRefs, ...removed].map(ref => ref.panelId))) {
        const conn = await getPanelConnection(panelId);
        const ids = newRefs.filter(ref => ref.panelId === panelId).map(ref => ref.inboundId);
        const removedIds = removedByPanel.get(panelId) || [];
        if (!conn.ok) {
          errors.push('تأیید نهایی لوکیشن‌های ذخیره‌شده ممکن نشد');
          break;
        }
        const profile = await getClientProfile(conn.conn, email);
        const identity = profile.data?.client.uuid || profile.data?.client.id;
        if (!profile.ok || profile.data?.client.email !== email || profile.data.client.subId !== (body.subId ?? tracked.subId) ||
            !identity || nativeIdentities.has(panelId) && nativeIdentities.get(panelId) !== identity ||
            !Array.isArray(profile.data.inboundIds) || !ids.every(id => profile.data!.inboundIds.includes(id)) ||
            removedIds.some(id => profile.data!.inboundIds.includes(id))) {
          errors.push('تأیید نهایی لوکیشن‌های ذخیره‌شده ممکن نشد');
          break;
        }
        if (!pending && ids.length) {
          pending = !await arePanelNodesSynchronized(conn.conn, true, ids) ||
            !await areLinkedClientMembershipsSaved(conn.conn, email, profile.data.client.subId, identity, ids);
        }
      }
    }

    return { errors, pending };
    };
    const updateRes = await updateUserByJournal(
      reseller.id,
      email,
      { trafficGB, quotaOnly: Object.keys(body).length === 1 && body.trafficGB !== undefined, enable: body.enable, editVersion, inboundRefs: newRefs, expectedInboundIds: tracked.inboundIds,
        expectedAccount: { id: tracked.id, subId: tracked.subId }, newSubId: body.subId },
      applyRemote,
      async (tx) => {
        await tx.resellerUser.update({
          where: { id: tracked.id },
          data: {
            name: body.name !== undefined ? body.name.trim().slice(0, 60) || null : tracked.name,
            inboundIds: stringifyInboundRefs(newRefs),
            panelId: newRefs[0]?.panelId || tracked.panelId || "",
            trafficGB,
            subId: body.subId !== undefined ? body.subId : tracked.subId,
          },
        });
      }
    );
    if (!updateRes.ok) {
      return NextResponse.json({ error: updateRes.msg, partial: updateRes.partial === true }, { status: updateRes.status });
    }

    await logActivity({
      actorType: "RESELLER",
      actorName: reseller.username,
      action: "ویرایش کاربر",
      detail: `${email} | سهمیه: ${trafficGB || "نامحدود"}GB | وضعیت: ${enable ? "فعال" : "غیرفعال"}`,
      resellerId: reseller.id,
    });

    const subLink = await buildSubLink(body.subId !== undefined ? body.subId : current.subId, reseller, newRefs[0]?.panelId || primaryPanelId);
    return NextResponse.json({ ok: true, subLink, pending: updateRes.pending === true, refundedGB: updateRes.refundedGB }, { status: updateRes.pending ? 202 : 200 });
  } catch (e) {
    console.error("update user error:", e);
    return NextResponse.json({ error: "خطای داخلی در ویرایش کاربر" }, { status: 500 });
  }
}

/** حذف کاربر از همه پنل‌ها */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });
  const { email: rawEmail } = await ctx.params;
  const email = decodeURIComponent(rawEmail);

  try {
    const reseller = await getResellerWithAccess(session.uid);
    if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

    const tracked = await db.resellerUser.findUnique({
      where: { resellerId_email: { resellerId: reseller.id, email } },
    });
    if (!tracked) return NextResponse.json({ error: "کاربر پیدا نشد" }, { status: 404 });

    // حذف از طریق سرویس متمرکز ژورنال‌دار (مشترک با پل ربات) — reload داخل قفل
    const result = await deleteUserByJournal(reseller.id, email);
    if (!result.ok) {
      return NextResponse.json({ error: result.msg, partial: result.partial === true }, { status: result.status });
    }
    return NextResponse.json({ ok: true, debitedGB: result.debitedGB, refundedGB: result.refundedGB, forfeitedGB: result.forfeitedGB, pending: result.pending === true, message: result.message }, { status: result.pending ? 202 : 200 });
  } catch (e) {
    console.error("delete user error:", e);
    return NextResponse.json({ error: "خطای داخلی در حذف کاربر" }, { status: 500 });
  }
}
