"use client";
import {useEffect, useSyncExternalStore} from 'react';
import {Languages} from 'lucide-react';
import {Dialog, DialogContent, DialogTitle, DialogTrigger} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
const languages=['fa','en','ar','tr','ru'] as const;
const names=['فارسی','English','العربية','Türkçe','Русский'];
const locales=['fa-IR','en-US','ar-EG','tr-TR','ru-RU'];
const rows=[
["با حساب ادمین یا حساب نماینده وارد شوید","Use your admin or reseller account","سجّل الدخول بحساب المسؤول أو الموزع","Yönetici veya bayi hesabınızla giriş yapın","Войдите как администратор или дилер"],
["کد ورود دومرحله‌ای","Verification code","رمز التحقق","Doğrulama kodu","Код подтверждения"],
["کد ۶ رقمی اپ Authenticator را وارد کنید","Enter the 6-digit code from your authenticator app","أدخل الرمز المكوّن من ٦ أرقام من تطبيق المصادقة","Kimlik doğrulama uygulamasındaki 6 haneli kodu girin","Введите 6-значный код из приложения"],
["کد ورود دومرحله‌ای اشتباه است","Incorrect verification code","رمز التحقق غير صحيح","Doğrulama kodu hatalı","Неверный код подтверждения"],
["داشبورد","Dashboard","لوحة المعلومات","Genel bakış","Обзор"],
["نماینده‌ها","Resellers","الموزعون","Bayiler","Дилеры"],
["کاربران","Users","المستخدمون","Kullanıcılar","Пользователи"],
["تنظیمات و پنل‌ها","Settings & panels","الإعدادات واللوحات","Ayarlar ve paneller","Настройки и панели"],
["گزارش‌ها","Logs","السجلات","Kayıtlar","Журнал"],
["پیگیری عملیات","Operations","متابعة العمليات","İşlemler","Операции"],
["بکاپ","Backups","النسخ الاحتياطية","Yedekler","Резервные копии"],
["کاربران من","My users","المستخدمون لدي","Kullanıcılarım","Мои пользователи"],
["آمار و مصرف","Usage & statistics","الاستهلاك والإحصاءات","Kullanım ve istatistikler","Расход и статистика"],
["برند و دامنه","Brand & domain","العلامة والنطاق","Marka ve alan adı","Бренд и домен"],
["تنظیمات حساب","Account settings","إعدادات الحساب","Hesap ayarları","Настройки аккаунта"],
["پشتیبانی","Support","الدعم","Destek","Поддержка"],
["راهنما","Guide","الدليل","Rehber","Справка"],
["خروج","Sign out","تسجيل الخروج","Çıkış","Выйти"],
["پنل نمایندگی","Reseller panel","لوحة الموزع","Bayi paneli","Панель дилера"],
["سامانه نمایندگی","Reseller dashboard","نظام الموزعين","Bayi sistemi","Кабинет дилера"],
["مدیریت کل سامانه","Administration","إدارة النظام","Yönetim","Администрирование"],
["ورود به سامانه","Sign in","تسجيل الدخول","Oturum aç","Вход"],
["ورود به پنل","Sign in","تسجيل الدخول","Giriş yap","Войти"],
["تأیید کد و ورود","Verify and sign in","تأكيد الرمز والدخول","Doğrula ve giriş yap","Подтвердить и войти"],
["نام کاربری","Username","اسم المستخدم","Kullanıcı adı","Имя пользователя"],
["رمز عبور","Password","كلمة المرور","Parola","Пароль"],
["نام کاربری یا رمز عبور اشتباه است","Incorrect username or password","اسم المستخدم أو كلمة المرور غير صحيحة","Kullanıcı adı veya parola hatalı","Неверное имя или пароль"],
["کد ۶ رقمی","6-digit code","رمز من ٦ أرقام","6 haneli kod","Код из 6 цифр"],
["نام/یادداشت","Name / note","الاسم أو الملاحظة","Ad / not","Имя / заметка"],
["نماینده","Reseller","الموزع","Bayi","Дилер"],
["کاربر","User","المستخدم","Kullanıcı","Пользователь"],
["ساخت کاربر جدید","Create user","إنشاء مستخدم","Kullanıcı oluştur","Создать пользователя"],
["ساخت کاربر","Create user","إنشاء مستخدم","Kullanıcı oluştur","Создать пользователя"],
["کاربر جدید","New user","مستخدم جديد","Yeni kullanıcı","Новый пользователь"],
["همهٔ کاربران","All users","كل المستخدمين","Tüm kullanıcılar","Все пользователи"],
["جستجوی کاربران","Search users","البحث عن مستخدم","Kullanıcı ara","Найти пользователя"],
["جستجوی نام یا کاربر...","Search by name or username…","بحث بالاسم أو المستخدم…","Ad veya kullanıcı ara…","Поиск по имени или логину…"],
["همهٔ مالک‌ها","All owners","كل المالكين","Tüm sahipler","Все владельцы"],
["همهٔ گروه‌ها","All groups","كل المجموعات","Tüm gruplar","Все группы"],
["گروه‌های اشتراک","Subscription groups","مجموعات الاشتراكات","Abonelik grupları","Группы подписок"],
["مدیریت","Management","الإدارة","Yönetim","Управление"],
["تحت مدیریت ادمین","Managed by admin","بإدارة المسؤول","Yöneticiye bağlı","У администратора"],
["پیگیری و گروه","Tracking & group","المتابعة والمجموعة","Takip ve grup","Статус и группа"],
["مصرف / سهمیه","Usage / quota","الاستهلاك والحصة","Kullanım / kota","Расход / квота"],
["انقضا","Expiry","انتهاء الصلاحية","Bitiş","Окончание"],
["تاریخ انقضا","Expiry date","تاريخ الانتهاء","Bitiş tarihi","Дата окончания"],
["روز اضافه به همین اشتراک","Days to add","أيام إضافية","Eklenecek gün","Добавить дней"],
["فعال بودن کاربر","User enabled","تفعيل المستخدم","Kullanıcı etkin","Пользователь активен"],
["وضعیت","Status","الحالة","Durum","Статус"],
["اشتراک","Subscription","الاشتراك","Abonelik","Подписка"],
["لینک ساب","Subscription link","رابط الاشتراك","Abonelik bağlantısı","Ссылка на подписку"],
["لوکیشن‌ها","Locations","المواقع","Konumlar","Локации"],
["عملیات","Actions","الإجراءات","İşlemler","Действия"],
["بسته‌های آماده","Saved plans","الباقات الجاهزة","Kayıtlı paketler","Готовые пакеты"],
["شروع اعتبار","Start date","بدء الصلاحية","Başlangıç","Начало срока"],
["از اولین اتصال","From first connection","من أول اتصال","İlk bağlantıdan","С первого подключения"],
["از زمان ساخت / تاریخ ثابت","Creation / fixed date","من الإنشاء أو تاريخ ثابت","Oluşturma / sabit tarih","Создание / заданная дата"],
["تعداد روز از اولین اتصال","Days from first connection","أيام من أول اتصال","İlk bağlantıdan itibaren gün","Дней после подключения"],
["تمدید خودکار","Auto-renewal","التجديد التلقائي","Otomatik yenileme","Автопродление"],
["تاریخچهٔ تمدید خودکار","Auto-renewal history","سجل التجديد التلقائي","Yenileme geçmişi","История автопродлений"],
["شروع بستهٔ جدید","Start new plan","بدء باقة جديدة","Yeni paket başlat","Начать новый пакет"],
["انصراف","Cancel","إلغاء","İptal","Отмена"],
["ذخیره","Save","حفظ","Kaydet","Сохранить"],
["ذخیره تغییرات","Save changes","حفظ التغييرات","Değişiklikleri kaydet","Сохранить изменения"],
["بستن","Close","إغلاق","Kapat","Закрыть"],
["ویرایش","Edit","تعديل","Düzenle","Изменить"],
["حذف","Delete","حذف","Sil","Удалить"],
["حذف کن","Delete","حذف","Sil","Удалить"],
["فعال","Active","نشط","Etkin","Активен"],
["غیرفعال","Disabled","معطل","Devre dışı","Отключён"],
["نامحدود","Unlimited","غير محدود","Sınırsız","Без ограничений"],
["قبلی","Previous","السابق","Önceki","Назад"],
["بعدی","Next","التالي","Sonraki","Далее"],
["به‌روزرسانی","Refresh","تحديث","Yenile","Обновить"],
["تلاش مجدد","Retry","إعادة المحاولة","Yeniden dene","Повторить"],
["در حال همگام‌سازی","Syncing","جارٍ المزامنة","Eşitleniyor","Синхронизация"],
["زمان","Time","الوقت","Zaman","Время"],
["جزئیات","Details","التفاصيل","Ayrıntılar","Подробности"],
["مصرف واقعی","Actual usage","الاستهلاك الفعلي","Gerçek kullanım","Фактический расход"],
["مصرف‌نشده","Unused","غير مستخدم","Kullanılmamış","Не использовано"],
["باقی‌مانده","Remaining","المتبقي","Kalan","Остаток"],
["سهمیه نماینده","Reseller quota","حصة الموزع","Bayi kotası","Квота дилера"],
["سهمیه کاربران","User quotas","حصص المستخدمين","Kullanıcı kotaları","Квоты пользователей"],
["مصرف تاریخی","Past usage","الاستهلاك السابق","Geçmiş kullanım","Прошлый расход"],
["رزرو","Reserved","محجوز","Ayrılmış","Зарезервировано"],
["نشست‌های ورود","Sign-in sessions","جلسات الدخول","Oturumlar","Сеансы"],
["خروج دستگاه دیگر","Sign out device","تسجيل خروج الجهاز","Oturumu kapat","Завершить сеанс"],
["همین دستگاه","This device","هذا الجهاز","Bu cihaz","Это устройство"],
["تقویم شمسی","Persian calendar","التقويم الفارسي","İran takvimi","Персидский календарь"],
["تقویم میلادی","Gregorian calendar","التقويم الميلادي","Miladi takvim","Григорианский календарь"]];
const dictionary = new Map(rows.map(row=>[row[0], row]));
let preference='fa:persian';
const listeners=new Set<()=>void>();
const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn);};};
export const useLanguage=()=>useSyncExternalStore(subscribe,()=>preference,()=> 'fa:persian');
function index(){return Math.max(0,languages.findIndex(l=>l===preference.split(':')[0]));}
export const displayLocale=()=>locales[index()];
export const displayCalendar=()=>preference.endsWith(':gregory')?'gregory':'persian';
export function translate(text:string){return dictionary.get(text)?.[index()] || text;}
export function T({text}:{text:string}) {useLanguage();return <>{translate(text)}</>;}
function apply(value:string) {
  if(!/^(fa|en|ar|tr|ru):(gregory|persian)$/.test(value))value='fa:persian';
  preference=value;
  const lang=languages[index()];
  document.documentElement.lang=lang;
  document.documentElement.dir=['fa','ar'].includes(lang)?'rtl':'ltr';
  listeners.forEach(fn=>fn());
}
export function LanguagePicker({owner='guest'}:{owner?:string}) {
  const value=useLanguage(), key='pv-display-v1:'+owner;
  useEffect(()=>{
    try {apply(localStorage.getItem(key) || localStorage.getItem('pv-display-v1:guest') || 'fa:persian');}
    catch {apply('fa:persian');}
  },[key]);
  function choose(next:string){apply(next);try{localStorage.setItem(key,next);}catch{/* Temporary preference only. */}}
  return <Dialog>
    <DialogTrigger asChild><Button variant="outline" size="icon" className="shrink-0 h-9 w-9" aria-label="زبان / Language"><Languages className="h-4 w-4"/></Button></DialogTrigger>
    <DialogContent className="w-[min(92vw,24rem)]">
      <DialogTitle>زبان / Language</DialogTitle>
      <div className="grid gap-2">
        {languages.map((lang,i)=><Button key={lang} lang={lang} aria-pressed={i===index()} variant={i===index()?'default':'outline'}
          onClick={()=>choose(lang+':'+(lang==='fa'?'persian':'gregory'))}>{names[i]}</Button>)}
        <select className="rounded border bg-background p-2" aria-label="تقویم / Calendar" value={displayCalendar()} onChange={e=>choose(value.split(':')[0]+':'+e.target.value)}>
          <option value="persian">{translate('تقویم شمسی')}</option><option value="gregory">{translate('تقویم میلادی')}</option>
        </select>
      </div>
    </DialogContent>
  </Dialog>;
}
