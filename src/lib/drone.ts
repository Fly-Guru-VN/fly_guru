// Комиссия стороннего дронщика (квест drone-commission, решения David от
// 17.12.2026, миграция 0082).
//
// На Фукуоке клиента на тандеме или обучении снимает сторонний дронщик: клиент
// платит ему напрямую, а он в тот же день отдаёт школе комиссию с каждой
// съёмки. Это не услуга школы и не чек клиента:
//  • sessions.amount не трогаем, нячангская услуга «Съёмка с дрона»
//    (services.code = 'drone') тут ни при чём;
//  • все деньги школе: ни в котёл сменщиков, ни в дележ дня, ни в 1% СММ, ни
//    в базу Марины комиссия не идёт. lib/salary колонку drone_fee не читает
//    вовсе, и так должно остаться;
//  • в выручке, кассе дня и «на руках» она стоит отдельной строкой «Дрон»;
//  • день денег = день съёмки (sessions.date), а не денежная дата чека:
//    дронщик отдаёт комиссию в день съёмки, даже если клиент оплатил занятие
//    заранее.
//
// Сумму ставит система по ставке на дату съёмки и запоминает в сессии
// (drone_fee): смена ставки прошлые занятия не пересчитывает. drone_fee null =
// съёмки не было. Способ, которым дронщик отдал деньги, хранится рядом
// (drone_payment_method_id): касса дня сводится по способам оплаты.
//
// Модуль чистый (без сервера и env): его берут и действия, и формы.

import type { SchoolLocation } from "./locations";

// Где бывает съёмка: только Фукуок. То же условие держит CHECK в 0082.
export const DRONE_LOCATION: SchoolLocation = "phuquoc";

// Ставка комиссии ступенями по дате, как SHIFT_PAY_STEPS и CREW_RATE_STEPS в
// lib/salary. Ступени по возрастанию даты; первая действует с начала времён.
export const DRONE_FEE_STEPS: readonly { from: string; fee: number }[] = [
  { from: "0000-01-01", fee: 100_000 },
];

// Сколько школа получает за съёмку в этот день (YYYY-MM-DD по Вьетнаму).
export function droneFeeOn(day: string): number {
  let fee = DRONE_FEE_STEPS[0].fee;
  for (const step of DRONE_FEE_STEPS) if (day >= step.from) fee = step.fee;
  return fee;
}

// Ключ вида в кассе по способам оплаты (buildPaymentBreakdown): строка «Дрон»
// рядом с «Тандемы» и «Абонементы».
export const DRONE_CAT = "drone";
export const DRONE_LABEL = "Дрон";

// Способ оплаты, выбранный в форме по умолчанию: дронщик отдаёт по QR
// (или наличными, их выбирают в списке). «Перевод» в справочнике скрыт.
export const DRONE_DEFAULT_METHOD = "QR";

// Поля формы. Маркер droneField ставит форма, в которой блок дрона нарисован:
// неотмеченный чекбокс в форму не попадает вовсе, и без маркера «сняли
// галочку» не отличить от «эта форма про дрон не знает» (правка тура).
export const DRONE_FIELD = "droneField";
export const DRONE_CHECK = "drone";
export const DRONE_METHOD = "droneMethodId";

export interface DroneInput {
  checked: boolean;
  methodId: string | null;
}

// Что форма прислала про дрон; null = форма блок не рисовала, поле не трогаем.
export function readDrone(formData: FormData): DroneInput | null {
  if (!formData.has(DRONE_FIELD)) return null;
  return {
    checked: formData.get(DRONE_CHECK) === "1",
    methodId: String(formData.get(DRONE_METHOD) ?? "").trim() || null,
  };
}

export interface DroneColumns {
  drone_fee: number | null;
  drone_payment_method_id: string | null;
}

export const DRONE_ONLY_PHUQUOC = "Съёмка с дрона отмечается только на занятиях Фукуока.";
export const DRONE_METHOD_REQUIRED = "Укажите, как дронщик отдал комиссию.";

/**
 * Колонки дрона для записи. current — то, что уже стоит в сессии (при правке):
 * если галочка уже стояла, сумма остаётся прежней, даже когда ставка с тех пор
 * поменялась. Новая отметка берёт ставку на дату съёмки.
 */
export function droneColumns(
  input: DroneInput,
  ctx: { location: SchoolLocation; date: string; currentFee?: number | null },
): DroneColumns | { error: string } {
  if (!input.checked) return { drone_fee: null, drone_payment_method_id: null };
  if (ctx.location !== DRONE_LOCATION) return { error: DRONE_ONLY_PHUQUOC };
  if (!input.methodId) return { error: DRONE_METHOD_REQUIRED };
  const kept = Number(ctx.currentFee ?? 0);
  return {
    drone_fee: kept > 0 ? kept : droneFeeOn(ctx.date),
    drone_payment_method_id: input.methodId,
  };
}

export interface DroneRow {
  drone_fee?: number | null;
}

// Сумма комиссий и число съёмок по строкам сессий.
export function droneTotals(rows: DroneRow[]): { count: number; amount: number } {
  let count = 0;
  let amount = 0;
  for (const r of rows) {
    const fee = Number(r.drone_fee ?? 0);
    if (fee > 0) {
      count += 1;
      amount += fee;
    }
  }
  return { count, amount };
}

// Подпись «2 съёмки».
export function droneCountLabel(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "съёмка"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "съёмки"
        : "съёмок";
  return `${n} ${word}`;
}
