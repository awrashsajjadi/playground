# راهنمای استقرار — نظرسنجی شریفیان

برای مسئول فنی. با Docker حدود ۳۰ دقیقه کار است. جزئیات بیشتر در `README.fa.md` (بخش ۳ و ۸ تا ۱۰) آمده است.

> **هاست اشتراکی cPanel (بدون Docker و ترمینال)؟** این راهنما را رها کنید و [`DEPLOY-CPANEL.fa.md`](DEPLOY-CPANEL.fa.md) را با بسته‌ی `sharifian-nps-cpanel.zip` دنبال کنید.

**خلاصه:** یک برنامه‌ی Node.js با دیتابیس SQLite است، در یک کانتینر Docker. Caddy جلوی آن HTTPS را خودکار می‌گیرد. هیچ سرویس بیرونی لازم ندارد: نه دیتابیس جدا، نه CDN، نه حساب ابری.

## پیش‌نیازها

- یک VPS لینوکسی (Ubuntu 22.04 یا 24.04، یا Debian 12). ۱ هسته، ۱ گیگ RAM و ۲ گیگ دیسک آزاد کافی است.
- Docker Engine با افزونه‌ی Compose (`docker compose version` باید جواب بدهد).
- یک زیردامنه، مثلاً `nazar.sharifianshop.com`، با رکورد **A** به IP سرور. این را زودتر بسازید، چون جا افتادن DNS ممکن است طول بکشد.
- پورت‌های ۸۰ و ۴۴۳ باز و آزاد. اگر سایت دیگری روی این پورت‌هاست، بخش «اگر nginx یا سایت دیگری روی ۸۰ و ۴۴۳ است» را ببینید.

## استقرار

۱. فایل زیپ را روی سرور باز کنید:

```bash
sudo unzip sharifian-nps-*.zip -d /opt
```

```bash
cd /opt/sharifian-nps
```

۲. فایل تنظیمات را بسازید:

```bash
cp .env.example .env
```

```bash
openssl rand -hex 32
```

۳. `.env` را باز کنید (مثلاً با `nano .env`) و این‌ها را پر کنید:

| متغیر | مقدار |
|---|---|
| `ADMIN_PASSWORD` | رمز پنل ادمین؛ دست‌کم ۱۲ نویسه. فقط به مالک بدهید |
| `SESSION_SECRET` | خروجی دستور `openssl rand -hex 32` |
| `PUBLIC_BASE_URL` | آدرس کامل سایت، مثلاً `https://nazar.sharifianshop.com` (بدون `/` آخر) |
| `DOMAIN` | فقط نام دامنه، مثلاً `nazar.sharifianshop.com`. این خط را اضافه کنید یا از حالت توضیح دربیاورید |
| `SURVEY_OPENS_AT` و `SURVEY_CLOSES_AT` | از قبل تنظیم شده‌اند: ۲۴ آذر تا پایان ۱ دی ۱۴۰۵. فقط اگر مالک خواست عوض کنید |
| `RATE_LIMIT_PER_HOUR` | از قبل ۳۰ است؛ دست نزنید (D158) |
| `DETRACTOR_WEBHOOK_URL` | خالی بماند (هشدار بله لازم نیست) |

۴. ساخت و اجرا:

```bash
docker compose up -d --build
```

۵. بررسی:

```bash
docker compose ps
```

هر دو سرویس `app` و `caddy` باید `Up` باشند و `app` بعد از چند ثانیه `healthy` شود.

```bash
curl -fsS https://nazar.sharifianshop.com/healthz
```

باید `{"ok":true}` برگرداند. بعد در مرورگر:
- `https://<دامنه>/`: صفحه‌ی خوش‌آمد فرم.
- `https://<دامنه>/admin`: ورود به پنل با `ADMIN_PASSWORD`.

۶. تحویل به مالک: آدرس سایت و آدرس پنل، به‌علاوه‌ی رمز پنل از راهی امن (نه در گروه عمومی). بقیه‌ی کارها را مالک از داخل پنل انجام می‌دهد: ورود لیست مشتری‌ها، تست با لینک آزمایشی، گرفتن لینک پیامک.

## اگر سرور داخل ایران است

- **Docker Hub** آی‌پی‌های ایران را می‌بندد. یک میرور در `/etc/docker/daemon.json` بگذارید و بعد `sudo systemctl restart docker` بزنید:

  ```json
  { "registry-mirrors": ["https://docker.arvancloud.ir"] }
  ```

- **npm** اگر کند یا بسته بود، هنگام ساخت یک میرور بدهید، بعد دوباره `docker compose up -d` بزنید:

  ```bash
  docker compose build --build-arg NPM_REGISTRY=https://mirror.example/npm/
  ```

- **گواهی HTTPS:** Caddy باید به سرورهای Let's Encrypt برسد. اگر نرسید (`docker compose logs caddy`)، گواهی موجود دامنه را در `Caddyfile` با دستور `tls` بدهید، یا از روش nginx زیر استفاده کنید.

## اگر nginx یا سایت دیگری روی ۸۰ و ۴۴۳ است

Caddy را اجرا نکنید و برنامه را پشت همان nginx بگذارید.

۱. کنار `docker-compose.yml` یک فایل `docker-compose.override.yml` بسازید:

```yaml
services:
  app:
    ports:
      - "127.0.0.1:3000:3000"
```

۲. فقط سرویس برنامه را بالا بیاورید:

```bash
docker compose up -d --build app
```

۳. در nginx (با گواهی HTTPS خودتان) این بلوک را اضافه کنید:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

دو نکته:
- **HTTPS لازم است:** کوکی ورود پنل `Secure` است.
- **`TRUST_PROXY=1` در compose تنظیم شده** (یک پراکسی جلوی برنامه). اگر nginx هم پشت یک پراکسی دیگر است، عدد را به تعداد هاپ‌ها ببرید. وگرنه محدودیت ضد اسپم همه را یک IP می‌بیند.

## کارهای روزمره

- **لاگ:** `docker compose logs -f app`
- **داده:** دیتابیس و بکاپ‌های روزانه‌ی خودکار در پوشه‌ی `./data` است.
  - این پوشه و فایل `.env` را هرگز پاک نکنید.
  - یک نسخه از `data/backups/` را بیرون از سرور هم نگه دارید. از پنل هم دکمه‌ی «دانلود بکاپ» هست.
- **به‌روزرسانی با زیپ تازه:** فایل‌های برنامه را با نسخه‌ی تازه جایگزین کنید، ولی `.env` و پوشه‌ی `data` را نگه دارید. بعد:

  ```bash
  docker compose up -d --build
  ```

  دیتابیس هنگام شروع، خودش به نسخه‌ی تازه منتقل می‌شود.
- **ری‌استارت:** `docker compose restart app`. با `restart: unless-stopped` بعد از ریبوت سرور هم خودش بالا می‌آید.
- **فایروال:** فقط پورت‌های ۲۲، ۸۰ و ۴۴۳ لازم است. پورت ۳۰۰۰ نباید از بیرون باز باشد.

## بدون Docker (فقط اگر Docker ممکن نیست)

Node.js نسخه‌ی ۲۲٫۱۸ یا جدیدتر لازم است. از داخل پوشه‌ی پروژه:

```bash
npm ci
```

```bash
npm run build
```

بعد همان متغیرهای `.env` را تنظیم کنید و `DATABASE_PATH=./data/nps.db` بگذارید. برنامه را با `npm start` پشت nginx (بخش بالا) اجرا کنید. برای روشن ماندن هم یک سرویس systemd بسازید.

## در این زیپ

| مسیر | چیست |
|---|---|
| `src/`، `public/`، `config/` | کد برنامه، فرم، پنل ادمین و داشبورد؛ متن سؤال‌ها در `config/survey.fa.json` |
| `Dockerfile`، `docker-compose.yml`، `Caddyfile`، `.env.example` | همه‌ی آنچه برای استقرار لازم است |
| `scripts/` | ساخت فایل‌های مرورگر، بکاپ دستی (`scripts/backup.sh`)، داده‌ی نمایشی |
| `tests/` | تست‌ها: `npm test` و `npm run test:e2e` |
| `README.fa.md`، `DECISIONS.md`، `PROMPT.md` | راهنمای کامل، دلیل تصمیم‌های فنی، و سند نیازمندی‌ها |
| `docs/` | گزارش فازها و اسکرین‌شات‌ها؛ برای استقرار لازم نیست |
| `liara.json` | فقط برای لیارا؛ در VPS استفاده نمی‌شود |
