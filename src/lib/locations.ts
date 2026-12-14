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
