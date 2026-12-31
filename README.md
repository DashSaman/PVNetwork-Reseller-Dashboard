# PVNetwork · Reseller dashboard for 3x-ui and OpenVPN

[راهنمای فارسی](README.fa.md) · [OpenVPN setup](docs/openvpn-reseller.md) · [آموزش تصویری اتصال و فروش](docs/openvpn-reseller.fa.md)

Sell V2Ray and OpenVPN subscriptions from one self-hosted dashboard. Each reseller uses a single traffic pool. The administrator chooses the allowed 3x-ui inbounds and OpenVPN nodes separately. OpenVPN is off for every reseller until the administrator saves a grant.

## ⚡ Quick Start

On a fresh Ubuntu or Debian host, point a domain at the server, make sure ports 80 and 443 are available for Apache, and run this one line in a **root Bash shell**. If you normally use sudo, open a root shell with `sudo -i` first.

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/DashSaman/PVNetwork-Reseller-Dashboard/main/install.sh)
```

Enter the dashboard domain without `https://`, then choose the administrator username. The installer sets up Docker, Apache, TLS and SQLite in `/opt/pv-reseller`. Keep the initial credentials private and change the password after signing in. No Codex, ChatGPT account or OpenAI API key is required.

The installer does not install 3x-ui, Xray, or Caddy. It also does not install an OpenVPN server. Connect your existing external 3x-ui or OV-PvNetwork services after signing in. If you use Cloudflare, set its TLS mode to **Full (strict)** once the origin certificate is valid. On an existing dashboard host this script runs the update path. Check your backup and plan for a short dashboard restart.

## Give a reseller access

1. For V2Ray, open **Settings and panels**, add a 3x-ui panel, test it and save. Assign its inbounds from **Resellers**.
2. For OpenVPN, open **Resellers → OpenVPN** and verify the OV panel's HTTPS origin and integration key. Create or edit a reseller, tick the permitted **Allowed OpenVPN nodes** above the inbound list and save. For an OpenVPN-only reseller, leave the 3x-ui inbounds empty.
3. Under **My users**, the reseller can issue a V2Ray subscription or open **OpenVPN**, select a permitted location and download the customer's `.ovpn` profile. [See both screens and the shared billing example](docs/openvpn-reseller.md).

## Bulk extension and backups

The [2026-10-17 node synchronization incident record](docs/incidents/2026-10-17-stale-node-client-state.md) documents the confirmed stale-copy cause, deployed fix and successful isolated create/extend checks for all three resellers. Read it before reopening the same investigation.

Resellers can open **My Users → Increase volume and time for all users** (Persian: «افزایش گروهی حجم و زمان»). The admin can also open the bulk dialog for one reseller. The preview counts only that reseller's users. Additional quota is allocated from the existing traffic pool; usage, connection fields and disabled status are preserved. Durable journals let partial operations resume without charging successful users twice.

The main admin's **Backup** tab creates and downloads a ZIP containing the entire dashboard database and its recovery `APP_SECRET`: reseller/user records, allocations, usage accounting, permissions, branding, stored panel connections, encrypted credentials and journals. Backup creation makes no requests to external panels and does not export their native databases. Archives are private files under `/opt/pv-reseller/data/backups`.

The dedicated `pv-reseller-backup.timer` runs daily at **03:00 Asia/Tehran**. After a new archive is verified, managed archives older than **five days** are removed. Deployment backups and other services' files are excluded. Download an off-server copy for migration and keep it private because it contains recovery credentials.

Verify and restore on a fresh destination:

Docker deployments also provide **Backup → Restore backup** for fresh installations
only (no resellers/users/panel connections/settings/accounting operations). Upload
a trusted ZIP up to 64 MiB, review validated counts, then confirm with the current
destination admin password and 2FA if enabled. Only the dashboard restarts; DB and
original key are installed before Node starts. Sign in with the archived accounts.
Review old private node routes on the destination before enabling operational use.

The [2026-10-18 restore verification report](docs/admin-backup-restore-verification-2026-10-18.md) records isolated browser/container tests and production data/service preservation checks.

Follow the [complete migration and restore runbook (Persian)](docs/dashboard-migration-restore.fa.md) for destination port/network preflight, recovery-key installation, encrypted node peer routing, acceptance checks, cutover and rollback. The ZIP does not contain host configuration or native VPN databases.

```bash
python3 scripts/panel-backup.py verify /secure/pvnet-backup.zip
python3 scripts/panel-backup.py restore /secure/pvnet-backup.zip /secure/pvnet-restored
```

Restore refuses a nonempty destination and verifies paths, hashes and SQLite integrity before publishing files. It produces `data/custom.db`, `recovery.env` and a manifest. Stop the freshly installed destination dashboard before installing the restored DB and set its `APP_SECRET` from `recovery.env`; preserve the original key to decrypt stored connection credentials. Configure the new host's DNS/TLS separately. Existing external VPN panels continue to provide the live connection/expiration/traffic data.

Existing deployments can enable the timer after updating their dashboard image:

```bash
bash /opt/pv-reseller/app/scripts/install-backup-timer.sh
systemctl list-timers pv-reseller-backup.timer
journalctl -u pv-reseller-backup.service -n 20 --no-pager
```

### مدیریت کاربران و مرز دسترسی‌ها

نماینده در «کاربران من» می‌تواند تا ۵۰ کاربر خودش را انتخاب کند، برچسب بدهد و
با پیش‌نمایش، فعال/غیرفعال کند. نتیجهٔ هر کاربر ثبت می‌شود؛ پس از قطع ارتباط یا
بازکردن دوبارهٔ صفحه، «ادامهٔ تغییر وضعیت ناقص» همان عملیات را ادامه می‌دهد.
غیرفعال‌سازی حجم/مصرف/زمان را عوض نمی‌کند؛ فعال‌سازی، حساب منقضی یا بدون حجم را
تمدید نمی‌کند و دسترسی اینباندِ لغوشده را برنمی‌گرداند.

فرم ساخت تکی/گروهی گزینهٔ «از اولین اتصال» با تعداد روز مثبت دارد. آخرین اتصال،
گروه‌ها برای پشتیبانی در جدول قابل مشاهده‌اند. نمودار و دکمهٔ جداگانهٔ «مصرف و سابقه»
از ردیف کاربران حذف شده‌اند؛ مصرف فعلی همچنان در ستون مصرف نمایش داده می‌شود.
گروه‌ها محلی و متعلق به همان نماینده‌اند. ادمین در تب کاربران همهٔ آن‌ها را به‌صورت فقط‌خواندنی می‌بیند.
ادمین داشبورد فقط دسترسی به اینباندهای موجود را تخصیص می‌دهد؛ ویرایش پروتکل، پورت،
routing، هاست‌ها و نودها در پنل اصلی 3x-ui انجام می‌شود و به نماینده داده نشده است.

بررسی مستقل مصرف و هشدارهای موجود، در کانتینر همین داشبورد و بدون پورت تازه:

```bash
bash /opt/pv-reseller/app/scripts/install-customer-observations-timer.sh
systemctl status pv-reseller-observations.timer
journalctl -u pv-reseller-observations.service -n 30
```

زمان‌بندی هر ۳۰ دقیقه، با اجرای عقب‌افتاده پس از روشن‌شدن سرور است. اولین نمونه
فقط مبنا می‌سازد؛ سابقهٔ داخلی، اختلاف بین نمونه‌ها را در روز پایان بازه ثبت می‌کند و
۹۰ روز نگه می‌دارد. این سابقه نمودار جداگانه در جدول کاربران ندارد. ریست ثبت‌شده
در داشبورد دوباره مصرف نمی‌سازد؛ تغییر شمارندهٔ بیرون از داشبورد به‌عنوان شکاف
علامت می‌خورد. آستانهٔ مصرف/انقضا از «آستانهٔ هشدار»
قابل تنظیم است و ارسال فقط به بات از قبل فعال و تنظیم‌شده انجام می‌شود.

برچسب، سابقه، تنظیم هشدار و عملیات ناقص در بکاپ کامل Settings/OperationJournal
هستند. پس از بازیابی روی نصب تازه، تایمر بالا را نیز نصب کنید. روی نصب خالی،
بررسی خودکار هیچ Setting نمی‌سازد تا مجوز بازیابی از بین نرود. فایل نصب PWA فقط
آیکون/فونت و صفحهٔ عمومیِ عدم اتصال را کش می‌کند؛ اطلاعات کاربران و اشتراک‌ها کش
نمی‌شوند. بازنشانی دوره‌ای حجم و ویرایش زیرساخت جزو این قابلیت‌ها نیستند.

اگر ویرایش حجم در مرجع تأیید شود ولی یک لوکیشن در انتظار همگام‌سازی باشد، سهمیه
یک‌بار ثبت می‌شود و کنار کاربر «ادامهٔ ویرایش» دیده می‌شود. پاسخ `202/pending`
به معنی تکمیل همهٔ لوکیشن‌ها نیست. تکرار همان ویرایش مصرف را ریست یا دوباره شارژ
نمی‌کند؛ کاهش سهمیه تا تأیید نودها، سهمیهٔ قبلی را آزاد نمی‌کند. جزئیات در
[گزارش ویرایش در انتظار همگام‌سازی](docs/incidents/2026-11-04-queued-quota-update.md) است.

## 📸 Complete Visual Guide

### 1. Login | ورود

| | |
|---|---|
| ![Login](docs/screenshots/01-login.png) | **EN:** Secure login for admin and resellers. Supports 2FA (TOTP), rate limiting, and Persian RTL interface.<br>**FA:** ورود امن ادمین و نماینده‌ها با پشتیبانی از ورود دومرحله‌ای و رابط فارسی راست‌به‌چپ. |

### 2. Admin Dashboard | داشبورد ادمین

| | |
|---|---|
| ![Admin Overview](docs/screenshots/02-admin-overview.png) | **EN:** Main admin dashboard — reseller count, total users, traffic overview, 14-day user creation trend, traffic by location, and recent activity logs.<br>**FA:** داشبورد اصلی ادمین — تعداد نماینده‌ها، کاربران کل، نمای کلی ترافیک، روند ساخت کاربران و گزارش فعالیت‌ها. |

### 3. Reseller Management | مدیریت نماینده‌ها

| | |
|---|---|
| ![Resellers Tab](docs/screenshots/03-admin-resellers.png) | **EN:** Manage resellers — set traffic pools, allowed inbounds, permissions (multi-location, IP limit, white-label). Each reseller independently distributes their pool among users.<br>**FA:** مدیریت نماینده‌ها — تعیین پول ترافیک، اینباندهای مجاز و دسترسی‌ها. هر نماینده سهمیه‌اش را آزادانه بین کاربرانش تقسیم می‌کند. |

| | |
|---|---|
| ![Reseller Edit](docs/screenshots/04-admin-reseller-edit.png) | **EN:** Edit reseller — traffic pool assignment with quick-pick presets, inbound permissions, and access toggles.<br>**FA:** ویرایش نماینده — تخصیص پول ترافیک با دکمه‌های سریع، دسترسی اینباند و کلیدهای کنترل. |

### 4. Panel Configuration | تنظیمات پنل

| | |
|---|---|
| ![Panels](docs/screenshots/05-admin-panels.png) | **EN:** Connect multiple 3x-ui panels — test connection, manage API tokens, subscription URLs. The first panel is the primary.<br>**FA:** اتصال چند پنل 3x-ui — تست اتصال، مدیریت API Token و آدرس سابسکریپشن. اولین پنل = پنل اصلی. |

| | |
|---|---|
| ![Panels List](docs/screenshots/06-admin-panels-list.png) | **EN:** Connected panels list — each panel shows its URL, status, and inbound assignment count.<br>**FA:** لیست پنل‌های متصل — هر پنل با آدرس، وضعیت و تعداد اینباند اختصاص‌یافته. |

### 5. Reports | گزارش‌ها

| | |
|---|---|
| ![Reports](docs/screenshots/07-admin-reports.png) | **EN:** Activity logs — all admin and reseller operations are audited with timestamps.<br>**FA:** گزارش فعالیت‌ها — تمام عملیات ادمین و نماینده‌ها با زمان ثبت می‌شود. |

### 6. Reseller — My Users | نماینده — کاربران من

| | |
|---|---|
| ![Reseller Users](docs/screenshots/08-reseller-users.png) | **EN:** Reseller's main page — user list with canonical multi-panel traffic, quota remaining, online status. Create, edit, delete users. Fast bootstrap loading (one panel snapshot).<br>**FA:** صفحه اصلی نماینده — لیست کاربران با مصرف کانونی چندپنلی، باقیمانده پول و وضعیت آنلاین. ساخت، ویرایش و حذف کاربران. بارگذاری سریع (یک snapshot). |

| | |
|---|---|
| ![Create User](docs/screenshots/10-reseller-create-user.png) | **EN:** Create user — mobile-friendly numeric input (accepts Persian digits), quick-pick GB presets (5-100), multi-location selection, expiry presets. Supports `Idempotency-Key` header for safe retries.<br>**FA:** ساخت کاربر — ورودی عددی موبایل‌پسند (ارقام فارسی)، دکمه‌های سریع گیگ، انتخاب لوکیشن و انقضا. با پشتیبانی از `Idempotency-Key` برای retry امن. |

| | |
|---|---|
| ![Mobile Create](docs/screenshots/17-mobile-create-user-30-40gb.png) | **EN:** Mobile view — the create dialog works perfectly on phones. Persian digit input, 30/40 GB presets, and all controls are touch-friendly.<br>**FA:** نمای موبایل — دیالوگ ساخت کاربر روی گوشی کامل کار می‌کند. ارقام فارسی، پیشنهاد ۳۰/۴۰ گیگ و کنترل‌های لمسی. |

### 7. Reseller — Stats & Usage | نماینده — آمار و مصرف

| | |
|---|---|
| ![Stats](docs/screenshots/09-reseller-stats.png) | **EN:** Traffic statistics — usage by location, top users, traffic pool summary. Loaded lazily (only when this tab opens) for fast initial page load.<br>**FA:** آمار ترافیک — مصرف به تفکیک لوکیشن، کاربران برتر و خلاصه پول. بارگذاری تنبل (فقط با باز شدن تب) برای سرعت صفحه اول. |

### 8. Reseller — Links & QR | نماینده — لینک‌ها

| | |
|---|---|
| ![Links](docs/screenshots/11-reseller-links.png) | **EN:** User subscription links — copy, QR code, V2Ray config links for each location.<br>**FA:** لینک‌های اشتراک کاربر — کپی، QR کد و لینک‌های V2Ray برای هر لوکیشن. |

### 9. Reseller — Brand & Domain | نماینده — برند و دامنه

| | |
|---|---|
| [Brand setup / راهنمای برند و دامنه](docs/reseller-operations-features.fa.md#برند-و-دامنه-اختصاصی) | **EN:** Field-by-field ArvanCloud and ParsPack setup (Persian).<br>**FA:** راهنمای گام‌به‌گام ثبت دامنه، رکوردها و اتصال امن. |

### 10. Reseller — Account Settings | نماینده — تنظیمات حساب

| | |
|---|---|
| ![Account](docs/screenshots/12-reseller-account.png) | **EN:** Account settings — change password, enable 2FA (TOTP), Telegram notifications.<br>**FA:** تنظیمات حساب — تغییر رمز، ورود دومرحله‌ای، اعلان‌های تلگرام. |

### 11. Mirza Bot Connection | اتصال ربات میرزا

| | |
|---|---|
| ![Mirza Bot](docs/screenshots/18-reseller-mirza-bot.png) | **EN:** Connect your Mirza bot — enable the switch, copy the panel URL and credentials, enter the inbound ID from the self-test. Full visual guide at `/guide/mirza-bot`.<br>**FA:** ربات خود را وصل کنید — سوییچ را روشن کنید، آدرس و مشخصات را کپی کنید و شناسه اینباند را از تست اتصال بگیرید. راهنمای کامل در `/guide/mirza-bot`. |

| | |
|---|---|
| ![Bridge](docs/screenshots/19-mirza-card-bridge.png) | **EN:** Bridge connection details — the green box shows the panel URL, username, and password hint. The "Test Connection" button verifies inbound access.<br>**FA:** جزئیات اتصال پل — جعبه سبز شامل آدرس پنل، نام کاربری و راهنمای رمز. دکمه «تست اتصال ربات» دسترسی اینباند را بررسی می‌کند. |

### 12. Public Subscription Portal | پرتال عمومی اشتراک

| | |
|---|---|
| ![Portal](docs/screenshots/14-public-portal.png) | **EN:** End-user portal — subscription status, remaining traffic, expiry date, and all connection links. Accessible via `https://your-domain/sub/<subId>`.<br>**FA:** پرتال کاربر نهایی — وضعیت اشتراک، ترافیک باقیمانده، تاریخ انقضا و لینک‌های اتصال. با آدرس `https://your-domain/sub/<subId>`. |

| | |
|---|---|
| ![Apps](docs/screenshots/15-public-apps.png) | **EN:** App recommendations — suggested V2Ray/Clash clients for each platform.<br>**FA:** اپ‌های پیشنهادی — کلاینت‌های V2Ray/Clash برای هر پلتفرم. |

## 🔗 Mirza Bot Setup (Step by Step)

Full visual walkthrough: [docs/guide-mirza-bot.fa.md](docs/guide-mirza-bot.fa.md) — or open `/guide/mirza-bot` on your dashboard.

| Step | Action |
|---|---|
| 1 | Settings → "ربات میرزا پنل" → enable switch → Save |
| 2 | Copy Panel URL, Username, Password from the green box |
| 3 | In your Mirza bot: Panels → Add Panel → Type: `x-ui` |
| 4 | Paste URL, username, password |
| 5 | Click "تست اتصال ربات" — copy the inbound ID shown |
| 6 | Enter that ID in the bot's `inboundid` field |
| 7 | Set `linksubx` to your 3x-ui subscription URL |
| 8 | Save — sales now go through your panel |

## 🛡️ Security & Accounting

| Feature | Status |
|---|---|
| Limited reseller → unlimited user | ✅ Impossible |
| Traffic pool bypass (delete/reset/recreate) | ✅ Blocked (permanent debit) |
| Concurrent quota overspend | ✅ Atomic lock |
| Multi-panel partial failure | ✅ Operation journal + retry |
| Crash-safe accounting | ✅ Single transaction commit |
| CREATE idempotency | ✅ `Idempotency-Key` header |
| UPDATE delta reservation | ✅ Durably reserved |
| Canonical traffic (multi-panel) | ✅ Single source |
| subId collision | ✅ Unique index |
| Unsafe reseller deletion | ✅ 409 when users exist |
| Admin pool below obligations | ✅ 409 + explicit override |

## 🏗️ Architecture

```text
Browser / Cloudflare → Apache :443 → Docker (127.0.0.1:31080) → 3x-ui / OV-PvNetwork
                                                            ↘ SQLite (volume-mounted)
```

## 📦 Install Layout

```text
/opt/pv-reseller/
├── app/          # Git checkout
├── data/custom.db
├── backup/
├── .env
└── INITIAL_CREDENTIALS.txt
```

## 🔄 Update

```bash
bash /opt/pv-reseller/app/update.sh
```

Safe: backup → additive migration → candidate build → health check → swap. Auto-rollback on failure.

## 📋 Requirements

- Ubuntu/Debian, root access, 4 GiB free disk
- Domain with DNS pointing to your server
- Ports 80/443 available

---

<div align="center">

**PvNetWork** © 2026 — [npanel.softarg.ir](https://npanel.softarg.ir)

</div>
