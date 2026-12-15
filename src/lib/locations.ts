// Точки школы: Нячанг и остров Фукуок (квест crm-two-locations, 14.12.2026).
//
// CRM одна на обе точки: у заявок, занятий, смен, денег и оборудования есть
// поле location (миграция 0077), у сотрудника тоже (пустое = видит обе).
// Значения здесь и CHECK в базе обязаны совпадать: добавить третью точку
// значит поправить и этот список, и ограничения 0077.
//
// Модуль чистый (без сервера и env): его берут и действия, и формы в браузере.

import { isPhuQuocSrc } from "./channels";

export const SCHOOL_LOCATIONS = ["nhatrang", "phuquoc"] as const;

export type SchoolLocation = (typeof SCHOOL_LOCATIONS)[number];

export const LOCATION_LABELS: Record<SchoolLocation, string> = {
  nhatrang: "Нячанг",
  phuquoc: "Фукуок",
};

export function isSchoolLocation(value: unknown): value is SchoolLocation {
  return (SCHOOL_LOCATIONS as readonly unknown[]).includes(value);
}

// Точка по метке канала (materials.src, bookings.src). Метки Фукуока
// начинаются с phuquoc (см. isPhuQuocSrc), всё остальное, включая заявку без
// метки, относится к Нячангу. Так определяется точка новой заявки с сайта,
// пока в форме записи нет выбора точки.
export function locationOfTag(tag: string | null | undefined): SchoolLocation {
  return isPhuQuocSrc(tag) ? "phuquoc" : "nhatrang";
}

// Точка новой записи (занятие, смена, расход, продажа, заявка). Сотрудник с
// точкой пишет только в неё: поле формы ему не показываем, а присланное мимо
// формы не читаем. Сотрудник без точки (админ, dev, СММ) выбирает её в форме;
// не выбрал или прислал чужое значение = null, и действие отвечает
// LOCATION_REQUIRED. Молча Нячанг не ставим: так запись Фукуока незаметно
// уехала бы в чужие деньги.
export function recordLocation(
  staffLocation: SchoolLocation | null,
  formValue: unknown,
): SchoolLocation | null {
  if (staffLocation) return staffLocation;
  return isSchoolLocation(formValue) ? formValue : null;
}

// Добавить точку в список без повторов, в порядке SCHOOL_LOCATIONS (точки
// клиента по его записям). Не точка, а мусор, список не меняет.
export function withLocation(list: SchoolLocation[], loc: unknown): SchoolLocation[] {
  if (!isSchoolLocation(loc) || list.includes(loc)) return list;
  return SCHOOL_LOCATIONS.filter((l) => l === loc || list.includes(l));
}

// Точка строки из базы при расчёте денег (0077). Колонка обязательная, так
// что «нет точки» бывает только у строки, собранной руками (тесты, старые
// выборки без колонки), и такая строка считается нячангской: до второй точки
// вся история школы была Нячангом.
export function rowLocation(row: { location?: unknown }): SchoolLocation {
  return isSchoolLocation(row.location) ? row.location : "nhatrang";
}

// Строки одной точки; null = обе точки, список как есть.
export function atLocation<T extends { location?: unknown }>(
  rows: T[],
  location: SchoolLocation | null,
): T[] {
  return location ? rows.filter((r) => rowLocation(r) === location) : rows;
}

// Площадка берёт долю только в Нячанге: Marina Beach 35%. Фукуоку площадка
// не получает ничего (решение David от 14.12.2026).
export const VENUE_SHARE_LOCATION: SchoolLocation = "nhatrang";

// Берёт ли площадка долю с денег этой точки; null (обе точки) = да.
export function hasVenueShare(location: SchoolLocation | null): boolean {
  return !location || location === VENUE_SHARE_LOCATION;
}

export const LOCATION_REQUIRED = "Выберите точку: Нячанг или Фукуок.";

// Что передать в поле «Точка» формы новой записи (LocationField). Сотруднику с
// точкой поле не нужно. СММщику заранее выбран Нячанг: он почти всегда там,
// а переключить можно (решение David от 14.12.2026). Админу заранее не
// выбрано ничего.
//
// fixedTo: админ смотрит одну точку (переключатель в шапке, lib/viewLocation),
// и новая запись идёт в неё без выбора. Экран, открытый из заявки, передаёт
// сюда точку самой заявки: запись ложится туда, где клиент записался.
export function locationFieldProps(
  user: { role: string; location: SchoolLocation | null },
  fixedTo: SchoolLocation | null = null,
): {
  staffLocation: SchoolLocation | null;
  defaultValue: SchoolLocation | null;
  fixed: SchoolLocation | null;
} {
  if (user.location) return { staffLocation: user.location, defaultValue: null, fixed: null };
  if (fixedTo) return { staffLocation: null, defaultValue: fixedTo, fixed: fixedTo };
  return {
    staffLocation: null,
    defaultValue: user.role === "smm" ? "nhatrang" : null,
    fixed: null,
  };
}

export type LocationFieldValue = ReturnType<typeof locationFieldProps>;
