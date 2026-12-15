# نصب روی هاست cPanel، در مسیر `sharifianshop.com/nazar`

برای همان هاست اشتراکی که سایت وردپرسی روی آن است، با بخش «Setup Node.js App». حدود ۱۵ دقیقه کار است و ترمینال لازم ندارد.

- **فایل:** `sharifian-nps-cpanel.zip`. همه‌چیز آماده است: کد به جاوااسکریپت تبدیل شده، فایل‌های مرورگر ساخته شده‌اند و کتابخانه‌ها همراهش هستند.
- **روی هاست لازم نیست:** نه «Run NPM Install»، نه Vite، نه build.
- **Node.js 20.20.2 کافی است.** روی Node 20 دیتابیس SQLite به‌شکل WebAssembly اجرا می‌شود و به سیستم‌عامل هاست وابسته نیست (D166). روی Node 22 به بالا، نسخه‌ی سریع‌تر خودکار انتخاب می‌شود.
- **وردپرس و سئو:**
  - برنامه در پوشه‌ای بیرون از `public_html` نصب می‌شود و فقط آدرس‌های زیر `/nazar` را جواب می‌دهد.
  - همه‌ی صفحه‌هایش `noindex, nofollow` دارند (هم در HTML و هم در هدر `X-Robots-Tag`)، پس در نتایج گوگل نمی‌آیند و روی سئوی سایت اثری ندارند.
  - کوکی ورود پنل فقط برای `/nazar` است، و هدر HSTS را هم برای کل دامنه نمی‌فرستد (D165).

## ۱. آپلود و باز کردن

۱. **File Manager** را باز کنید و به پوشه‌ی خانه بروید (`/home/نام‌کاربری`)، **نه** داخل `public_html`.
۲. **Upload** را بزنید و `sharifian-nps-cpanel.zip` را بفرستید.
۳. روی فایل راست‌کلیک کنید و **Extract** را بزنید. پوشه‌ی `nps` ساخته می‌شود.

## ۲. تنظیمات (فقط یک فایل)

`nps/settings.env` را باز کنید (راست‌کلیک ← **Edit**) و ذخیره کنید:

| خط | مقدار |
|---|---|
| `ADMIN_PASSWORD=` | رمز ورود به پنل ادمین؛ دست‌کم ۱۲ نویسه |
| `PUBLIC_BASE_URL=` | از قبل `https://sharifianshop.com/nazar` است؛ اگر اسم دیگری برای مسیر می‌خواهید، فقط آخرش را عوض کنید |

تاریخ‌های کمپین (۲۴ آذر تا پایان ۱ دی) و سقف ثبت از قبل تنظیم شده‌اند. بقیه‌ی تنظیمات خودکار است:
- **حالت production** همیشه روشن است.
- **دیتابیس** در `nps/data` ساخته می‌شود.
- **کلید امضای ورودها** یک بار ساخته و در `nps/data/session-secret.txt` نگه داشته می‌شود.

## ۳. ساخت اپلیکیشن Node.js

**Setup Node.js App** ← **CREATE APPLICATION**، با این مقدارها:

| فیلد | مقدار |
|---|---|
| **Node.js version** | `20.20.2` (یا هر نسخه‌ی بالاتری که بعداً اضافه شد) |
| **Application mode** | `Production` |
| **Application root** | `nps` |
| **Application URL** | از منو `sharifianshop.com` و در جعبه‌ی کنارش `nazar` |
| **Application startup file** | `app.js` |
| **Environment variables** | چیزی لازم نیست |

**CREATE** را بزنید. «Run NPM Install» را **نزنید**.

## ۴. جدا کردن `/nazar` از قانون‌های وردپرس

cPanel پوشه‌ی `public_html/nazar` را با یک فایل `.htaccess` می‌سازد. قانون‌های بازنویسی آدرس وردپرس در `public_html/.htaccess` ممکن است درخواست‌های `/nazar/...` را به وردپرس بفرستند. نتیجه‌اش صفحه‌ی «یافت نشد» وردپرس است.

۱. در File Manager از **Settings** گزینه‌ی **Show Hidden Files (dotfiles)** را روشن کنید.
۲. `public_html/nazar/.htaccess` را **Edit** کنید.
۳. **در پایین فایل**، بعد از خطوط CloudLinux، این یک خط را اضافه کنید و ذخیره کنید:

```apache
RewriteEngine Off
```

خطوطی را که cPanel آنجا نوشته (بین `CLOUDLINUX PASSENGER CONFIGURATION BEGIN` و `END`) دست نزنید. فایل `.htaccess` خود وردپرس در `public_html` هم دست نمی‌خورد.

بعد در «Setup Node.js App» دکمه‌ی **RESTART** را بزنید.

## ۵. بررسی

- **سلامت:** `https://sharifianshop.com/nazar/healthz` باید `{"ok":true}` نشان دهد.
- **فرم:** `https://sharifianshop.com/nazar` باید صفحه‌ی خوش‌آمد با لوگو و دکمه‌ی «شروع» را نشان دهد. فونت هم باید وزیرمتن باشد.
- **پنل:** `https://sharifianshop.com/nazar/admin` با رمزی که در `settings.env` گذاشتید.
- **لینک‌ها:** در پنل ← «لینک کانال‌ها» باید آدرس‌ها با `https://sharifianshop.com/nazar/?src=…` شروع شوند. لینک پیامک همین است.

## اگر کار نکرد

- **صفحه‌ی «یافت نشد» وردپرس روی `/nazar`:** قدم ۴ انجام نشده یا ذخیره نشده است. اگر بعد از قدم ۴ هم ماند، در `public_html/.htaccess` وردپرس، **بالای** `# BEGIN WordPress` این دو خط را بگذارید:

  ```apache
  RewriteEngine On
  RewriteRule ^nazar(/.*)?$ - [L]
  ```

- **صفحه‌ی «Web application could not be started»، خطای 503، یا صفحه‌ی خالی:**
  - فایل `nps/stderr.log` را باز کنید؛ اگر نبود، متن همان صفحه را بخوانید. برنامه مشکل را به فارسی می‌گوید.
  - رایج‌ترین دلیل‌ها: `ADMIN_PASSWORD` خالی یا کوتاه است، یا `PUBLIC_BASE_URL` با Application URL یکی نیست.
- **صفحه بدون ظاهر (بی‌استایل) یا بدون فونت:** `PUBLIC_BASE_URL` باید دقیقاً با مسیر Application URL یکی باشد (`/nazar`). بعد از اصلاح، RESTART بزنید.
- **بعد از هر تغییر در `settings.env`:** RESTART بزنید.
- **وارد پنل می‌شوید ولی دوباره صفحه‌ی ورود می‌آید:** آدرس را با `https://` باز کنید.
- **افزونه‌ی کش وردپرس (LiteSpeed Cache یا WP Rocket):** کاری لازم نیست. صفحه‌های نظرسنجی `Cache-Control: no-store` دارند و کش نمی‌شوند.
- **پیام «SQLite driver: wasm instead of better-sqlite3» در لاگ:** طبیعی است و یعنی روی Node 20 نسخه‌ی WebAssembly به کار افتاده.

## نگه‌داری

- **داده:**
  - پوشه‌ی `nps/data` دیتابیس، بکاپ‌های روزانه و کلید امضاست. **هرگز پاکش نکنید.**
  - در روزهای کمپین، هر شب از پنل («دانلود بکاپ») یک نسخه بگیرید.
- **به‌روزرسانی:** نسخه‌ی تازه با نام `sharifian-nps-cpanel-update.zip` می‌آید.
  - آن را در پوشه‌ی خانه Extract کنید و بازنویسی را بپذیرید. این بسته `settings.env` و `data` را ندارد، پس به آن‌ها دست نمی‌زند.
  - بعد RESTART بزنید.
- **کندی اولین بازدید:** هاست ممکن است برنامه را وقتی بازدید ندارد بخواباند. اولین بازدید بعد از آن چند ثانیه طول می‌کشد.
