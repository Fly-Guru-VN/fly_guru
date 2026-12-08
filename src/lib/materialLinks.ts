// Куда ведёт ссылка канала из «Материалов» и к какой точке школы он относится
// (08.12.2026).
//
// Ссылка канала одна: flyguru.pro/i/<метка>. Куда она ведёт, решает настройка
// канала (materials.target, 0073), а не сам адрес. Поэтому страницу можно
// сменить потом, и уже напечатанный QR поведёт на новое место.
//
// Модуль общий для сервера (короткие ссылки, действия) и формы канала в
// браузере, поэтому импортирует только такой же чистый lib/channels.

import { isPhuQuocSrc, PHUQUOC_TAG_PREFIX as PHUQUOC_PREFIX } from "./channels";

// Страницы сайта, на которые можно вести канал. Путь без префикса языка: язык
// добавляет адрес, по которому пришёл гость.
export const LINK_PAGES = [
  { key: "home", path: "/", label: "Главная" },
  { key: "training", path: "/training", label: "Обучение" },
  { key: "tandem", path: "/tandem", label: "Тандем" },
  { key: "club", path: "/club", label: "Клуб" },
  { key: "prices", path: "/prices", label: "Цены" },
  { key: "reviews", path: "/reviews", label: "Отзывы" },
  { key: "contacts", path: "/contacts", label: "Контакты" },
  { key: "shop", path: "/shop", label: "Магазин" },
  { key: "journal", path: "/journal", label: "Журнал" },
] as const;

export type LinkPageKey = (typeof LINK_PAGES)[number]["key"];

// Форма записи хранится как «book:<код услуги>»: какая услуга выбрана
// заранее. Код, а не id: код у услуги вечный (0010), его видно глазами.
export const BOOK_TARGET = "book";
const BOOK_PREFIX = `${BOOK_TARGET}:`;
const SERVICE_CODE_RE = /^[a-z0-9_-]{1,40}$/;

// Что подставлять на форме, если услугу не указали: за базовым обучением
// приходит подавляющее большинство.
export const DEFAULT_BOOK_SERVICE = "basic-adult";

export type LinkTarget =
  | { kind: "page"; page: LinkPageKey; path: string }
  | { kind: "book"; serviceCode: string };

// Разобрать сохранённое значение. null: не задано или испорчено.
export function parseLinkTarget(raw: string | null | undefined): LinkTarget | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (value.startsWith(BOOK_PREFIX)) {
    const code = value.slice(BOOK_PREFIX.length);
    return SERVICE_CODE_RE.test(code) ? { kind: "book", serviceCode: code } : null;
  }
  const page = LINK_PAGES.find((p) => p.key === value);
  return page ? { kind: "page", page: page.key, path: page.path } : null;
}

export function bookTarget(serviceCode: string): string {
  return `${BOOK_PREFIX}${serviceCode}`;
}

// Куда на самом деле открыть короткую ссылку.
//
// У каналов, заведённых до 0073, страница не выбрана, и их ссылки ведут себя
// как раньше: /i/<метка> на главную, /b/<метка> на форму записи. Уже
// раскиданные по профилям и напечатанные ссылки поэтому не меняются. Как
// только каналу выбрали страницу, туда ведут обе его ссылки.
export function resolveLinkTarget(
  raw: string | null | undefined,
  via: "i" | "b",
): LinkTarget {
  const target = parseLinkTarget(raw);
  if (target) return target;
  return via === "b"
    ? { kind: "book", serviceCode: DEFAULT_BOOK_SERVICE }
    : { kind: "page", page: "home", path: "/" };
}

// Подпись для админки: «Тандем», «Форма записи · Полёт в тандеме (взрослый)».
export function linkTargetLabel(
  raw: string | null | undefined,
  serviceName: (code: string) => string | null,
): string | null {
  const target = parseLinkTarget(raw);
  if (!target) return null;
  if (target.kind === "book") {
    return `Форма записи · ${serviceName(target.serviceCode) ?? target.serviceCode}`;
  }
  return LINK_PAGES.find((p) => p.key === target.page)?.label ?? null;
}

// ── Точка школы ──────────────────────────────────────────────────────────────
// Отдельно точку не храним: она зашита в метку префиксом phuquoc (см.
// isPhuQuocSrc в lib/channels). По этому же префиксу CRM ставит бейдж заявке,
// так что точка канала и точка заявки разойтись не могут.

export type SchoolLocation = "nhatrang" | "phuquoc";

export const LOCATION_LABELS: Record<SchoolLocation, string> = {
  nhatrang: "Нячанг",
  phuquoc: "Фукуок",
};

// Метка целиком: латиница, цифры, дефис и подчёркивание, 2-30 символов.
const MATERIAL_TAG_RE = /^[a-z0-9_-]{2,30}$/;

export function locationOfTag(tag: string): SchoolLocation {
  return isPhuQuocSrc(tag) ? "phuquoc" : "nhatrang";
}

// То, что видно в поле метки: у Фукуока без «phuquoc-», его форма рисует сама.
export function tagSuffix(tag: string): string {
  const t = tag.trim().toLowerCase();
  if (!t.startsWith(PHUQUOC_PREFIX)) return t;
  return t.slice(PHUQUOC_PREFIX.length).replace(/^[-_]/, "");
}

// Собрать метку из того, что ввели, и выбранной точки.
export function composeMaterialTag(
  location: SchoolLocation,
  raw: string,
): { tag: string } | { error: string } {
  const typed = raw.trim().toLowerCase();
  const tag =
    location === "phuquoc" && !typed.startsWith(PHUQUOC_PREFIX)
      ? `${PHUQUOC_PREFIX}-${typed}`
      : typed;
  if (location === "nhatrang" && tag.startsWith(PHUQUOC_PREFIX)) {
    return { error: "Метки на phuquoc занимает Фукуок. Для Нячанга придумайте другую." };
  }
  if (!MATERIAL_TAG_RE.test(tag) || (location === "phuquoc" && !tagSuffix(tag))) {
    return {
      error:
        location === "phuquoc"
          ? "Метка: латиница, цифры, дефис; вместе с phuquoc- до 30 символов."
          : "Метка: 2-30 символов, латиница, цифры, дефис.",
    };
  }
  return { tag };
}
