// Юридические документы сайта: Политика конфиденциальности и Правила катания
// (утверждены David и начальником 10.12.2026).
//
// Здесь единственное место, где живут версии документов и дата вступления в
// силу. Версии пишутся в каждую заявку с сайта вместе со временем согласия
// (0075): по ним видно, с каким именно текстом согласился гость. Поменяли
// текст документа = подняли версию здесь, в самом документе и дату.
//
// Тексты лежат в src/content/legal/*.md один в один с утверждёнными. Их
// формулировки и нумерацию не править: документы ссылаются на свои пункты
// («п. 11.4», «раздел 12 Политики»).

export const LEGAL_DOCS = {
  privacy: { version: "1.0" },
  terms: { version: "1.0" },
} as const;

export type LegalDoc = keyof typeof LEGAL_DOCS;

// Дата вступления в силу обоих документов = день production-деплоя страниц.
export const LEGAL_EFFECTIVE_DATE = "2026-12-10";

// Языки, на которых документ есть. Остальные пять языков сайта показывают
// английский текст: переводы позже, отдельной задачей.
export type LegalDocLocale = "ru" | "en";

export function legalDocLocale(siteLocale: string): LegalDocLocale {
  return siteLocale === "ru" ? "ru" : "en";
}

// Плейсхолдеры в утверждённых текстах. Дата подставляется отсюда, а
// «Настройки cookie» становятся кнопкой, которая снова открывает баннер
// (см. legalMarkdown).
const DATE_PLACEHOLDER: Record<LegalDocLocale, string> = {
  ru: "[дата публикации]",
  en: "[publication date]",
};

export const COOKIE_SETTINGS_PLACEHOLDERS = [
  "[«Настройки cookie»]",
  '["Cookie settings"]',
] as const;

export function formatEffectiveDate(locale: LegalDocLocale): string {
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${LEGAL_EFFECTIVE_DATE}T00:00:00Z`));
}

// Текст документа с подставленной датой. Чтение файла отдельно (страница),
// чтобы эту функцию можно было проверить тестом без файловой системы.
export function fillLegalPlaceholders(text: string, locale: LegalDocLocale): string {
  return text.split(DATE_PLACEHOLDER[locale]).join(formatEffectiveDate(locale));
}

// Что сервер пишет в заявку, когда гость отметил обе галочки. Время берём
// здесь, на сервере: браузер может прислать что угодно.
export function bookingConsentRecord(now: Date = new Date()) {
  return {
    consent_at: now.toISOString(),
    privacy_version: LEGAL_DOCS.privacy.version,
    terms_version: LEGAL_DOCS.terms.version,
  };
}
