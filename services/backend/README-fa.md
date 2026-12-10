# WayLane Backend

مالک پروژه: **KobaProduction**. ‏WayLane پنل مستقل مدیریت VPN برای زیرساخت Koba است. این پروژه از PasarGuard Panel مشتق شده و حقوق نویسندگان و الزامات مجوز AGPL-3.0 را حفظ می‌کند.

**وضعیت فعلی:** Backend مبتنی بر FastAPI، کنترل Agent/Node از طریق WSS، مدیریت اشتراک و پیکربندی هسته‌ها و یکپارچه‌سازی BlazeCore. داشبورد فعلی React/TypeScript در `services/frontend` همین مخزن قرار دارد؛ Vue 3 هنوز پیاده‌سازی نشده است.

**در حال توسعه:** ویرایشگرهای ساختاریافته، presetها، اتصال TLS و آزمون ترافیک پیش از Stable 0.1.26. سرویس تجاری خارجی به‌صورت پیش‌فرض بخشی از WayLane نیست؛ اتصال اختیاری به Core خارجی مستلزم پیکربندی و تأیید جداگانه است.

منابع و مجوزها: [UPSTREAM.md](UPSTREAM.md) و [LICENSING.md](LICENSING.md).
