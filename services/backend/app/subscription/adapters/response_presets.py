"""Built-in translations and field-level overrides for subscription feeds."""

from dataclasses import dataclass
from functools import partial

from app.models.subscription_response_policy import Locale, Notice, ResponsePolicy, ResponseRule, Translation
from app.subscription.domain.notice_fields import resolve_notice_fields

_MESSAGES = {
    "invalid_link": (
        "This subscription link has been deactivated",
        "Ссылка подписки деактивирована",
        "پیوند اشتراک غیرفعال شده است",
        "此订阅链接已停用",
    ),
    "payment_required": ("Renew your subscription", "Продлите подписку", "اشتراک خود را تمدید کنید", "请续订"),
    "subscription_expired": ("Subscription expired", "Срок подписки истёк", "اشتراک منقضی شده است", "订阅已过期"),
    "traffic_limit": ("Traffic limit reached", "Трафик исчерпан", "حجم مصرفی به پایان رسیده است", "流量已用尽"),
    "device_limit": (
        "Device limit reached",
        "Достигнут лимит устройств",
        "به سقف تعداد دستگاه‌ها رسیده‌اید",
        "已达到设备数量上限",
    ),
    "hwid_required": (
        "Enable device ID (HWID)",
        "Включите передачу HWID",
        "شناسه دستگاه (HWID) را فعال کنید",
        "请启用设备标识符 (HWID)",
    ),
    "access_denied": ("Subscription disabled", "Подписка отключена", "اشتراک غیرفعال است", "订阅已停用"),
    "commercial_denied": (
        "Subscription access restricted",
        "Доступ к подписке ограничен",
        "دسترسی به اشتراک محدود شده است",
        "订阅访问受限",
    ),
    "unsupported_client": (
        "Unsupported format or app",
        "Формат или приложение не поддерживается",
        "قالب یا برنامه پشتیبانی نمی‌شود",
        "不支持此格式或应用",
    ),
    "client_blocked": ("App blocked", "Приложение заблокировано", "برنامه مسدود شده است", "应用已被阻止"),
    "rate_limited": (
        "Too many requests. Try later",
        "Слишком много запросов. Повторите позже",
        "تعداد درخواست‌ها زیاد است. بعداً تلاش کنید",
        "请求过多，请稍后重试",
    ),
    "service_unavailable": (
        "Service unavailable. Try later",
        "Сервис недоступен. Повторите позже",
        "سرویس در دسترس نیست. بعداً تلاش کنید",
        "服务不可用，请稍后重试",
    ),
    "webhook_timeout": (
        "Check timed out. Try later",
        "Проверка заняла слишком много времени. Повторите позже",
        "زمان بررسی تمام شد. بعداً تلاش کنید",
        "验证超时，请稍后重试",
    ),
}
_HEADINGS = ("Subscription unavailable", "Подписка недоступна", "اشتراک در دسترس نیست", "订阅不可用")
_ACTIONS = {
    "payment_required": ("Open billing", "Перейдите к оплате", "به بخش پرداخت بروید", "前往付款"),
    "subscription_expired": ("Renew your plan", "Продлите тариф", "طرح خود را تمدید کنید", "续订套餐"),
    "traffic_limit": ("Review your plan", "Проверьте условия тарифа", "طرح خود را بررسی کنید", "查看套餐"),
    "device_limit": ("Remove an old device", "Удалите старое устройство", "دستگاه قدیمی را حذف کنید", "移除旧设备"),
    "hwid_required": (
        "Check the app settings",
        "Проверьте настройки приложения",
        "تنظیمات برنامه را بررسی کنید",
        "检查应用设置",
    ),
    "invalid_link": ("Activate the new link", "Активируйте новую ссылку", "پیوند جدید را فعال کنید", "请激活新链接"),
    "unsupported_client": (
        "Try a supported app",
        "Установите поддерживаемый клиент",
        "برنامه پشتیبانی‌شده نصب کنید",
        "安装支持的客户端",
    ),
}
_SUPPORT = (
    "Contact support if this persists",
    "Если проблема сохранится, обратитесь в поддержку",
    "اگر مشکل ادامه داشت با پشتیبانی تماس بگیرید",
    "如问题仍然存在，请联系支持人员",
)
BUILTINS = {
    key: {
        lang: Translation(title=title, text=action, lines=[text, action] if key == "invalid_link" else [text])
        for lang, text, title, action in zip(
            ("en", "ru", "fa", "zh"), messages, _HEADINGS, _ACTIONS.get(key, _SUPPORT), strict=True
        )
    }
    for key, messages in _MESSAGES.items()
}

BUILTINS["legacy_link"] = {
    "ru": Translation(text=(
        "Вы используете старую ссылку. Скоро она перестанет работать. "
        "Обновите подписку. Если сообщение не исчезнет, замените ссылку вручную."
    )),
    "en": Translation(text=(
        "Your old link will expire soon. Refresh your subscription. "
        "If this message stays, replace the link manually."
    )),
    "fa": Translation(text=(
        "پیوند قدیمی شما به‌زودی منقضی می‌شود. اشتراک را به‌روز کنید. اگر پیام باقی ماند، پیوند را دستی تغییر دهید."
    )),
    "zh": Translation(text="您正在使用旧链接，即将失效。请更新订阅。如果此消息仍然显示，请手动更换链接。"),
}


@dataclass(frozen=True)
class Message:
    preset: str
    notice: Notice
    text: str
    sources: dict[str, str]


def resolve_message(policy: ResponsePolicy, reason: str, language: Locale, rule: ResponseRule | None) -> Message:
    key = (rule and rule.preset) or policy.defaults.get(reason, reason)
    preset = policy.presets.get(key)
    base = preset.base if preset else key
    fields, sources = resolve_notice_fields(language, partial(_locale_sources, policy, key, base, preset, rule))
    return Message(key, Notice(title=fields["title"], lines=fields["lines"]), fields["text"], sources)


def _locale_sources(policy: ResponsePolicy, key: str, base: str, preset, rule: ResponseRule | None, locale: Locale):
    legacy = policy.notices.get(key, {}).get(locale)
    translations = (
        ("response", rule and rule.translations.get(locale)),
        ("preset", preset and preset.translations.get(locale)),
        ("legacy", legacy and Translation(title=legacy.title, text=legacy.title[:200], lines=legacy.lines)),
        ("system", BUILTINS[base].get(locale)),
    )
    return ((source, translation.model_dump(exclude_none=True) if translation else None) for source, translation in translations)
