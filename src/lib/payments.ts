import type { createClient } from "@/lib/supabase/server";
import { vnPeriod } from "@/lib/dates";
import { failIfReadError } from "@/lib/dbError";
import { atLocation, type SchoolLocation } from "@/lib/locations";
import { loadPaidSubscriptionMoney } from "@/lib/subscriptionExtensions";
import { loadAllSessions, MONEY_DATE } from "@/lib/sessions";
import { DRONE_CAT } from "@/lib/drone";
import type { StatsRange } from "@/lib/stats";

// Сколько денег пришло каждым способом оплаты (пачка №15, п.4; разбивка по
// видам занятий — пачка №23).
//
// Зачем: в конце дня надо свести наличку с тем, что лежит в кармане, а
// безнал — с выписками. До сих пор способ оплаты был виден только в карточке
// каждой отдельной сессии, и «сколько сегодня взяли наличными» считалось
// глазами по списку. Начальнику этого мало: ему нужен срез за период и в нём
// видно, ЧТО именно оплачивали каждым способом (обучение, тандемы, абонементы).
//
// Считаем и занятия, и абонементы: абонемент оплачивают такими же деньгами,
// и в кассе дня он лежит рядом. День для абонемента — по факту оплаты
// (paid_at), для сессии — по дате занятия: занятие, внесённое задним числом,
// деньгами дня не было, но и разносить одну сущность по двум правилам хуже,
// чем считать так же, как считает вся остальная статистика (lib/finance).
//
// Строка «не указан» — не косметика: именно так вскрылось, что 13 из 14 заявок
// закрывали кнопкой «Выполнена» мимо формы записи и способ оплаты в базу не
// попадал вовсе. Пока такие записи есть, их надо видеть.
//
// Оговорка, которую надо помнить: способ оплаты у сессии ОДИН. Если клиент
// часть дал наличными, часть по QR — в базе этого не разделить, и в такой
// строке вся сумма ляжет на один способ.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export interface PaymentLine {
  method: string; // название способа или «не указан»
  amount: number;
  count: number; // сколько оплат
  unknown: boolean; // способ не проставлен — подсветить
  byCategory: Map<string, number>; // вид занятия → сумма (абонементы — SUBS_CAT)
}

export interface DayPayments {
  lines: PaymentLine[]; // по убыванию суммы, «не указан» всегда последним
  total: number;
}

export interface PaymentBreakdown extends DayPayments {
  categories: string[]; // какие виды реально встретились (по убыванию суммы)
  totalByCategory: Map<string, number>;
  count: number; // всего оплат
}

const UNKNOWN = "не указан";

// Абонемент — не услуга из справочника, своей категории у него нет. Ключ
// совпадает с категорией услуг «subscription», которой подписаны абонементные
// позиции прайса: в таблице они встают в одну колонку.
export const SUBS_CAT = "subscription";

/** Одна оплата: сумма, способ (null — не проставлен) и вид занятия. */
export interface PaymentInput {
  amount: number;
  method: string | null;
  category: string | null; // null → «прочее»
}

// Чистая сборка без обращений к базе: страницы, которые уже вычитали сессии
// (например «Статистика» — там сессии тянутся постранично вместе со всем
// остальным), считают разбивку из того, что у них на руках, вторым запросом
// базу не дёргают.
export function buildPaymentBreakdown(payments: PaymentInput[]): PaymentBreakdown {
  const byMethod = new Map<string, PaymentLine>();
  const totalByCategory = new Map<string, number>();

  for (const p of payments) {
    if (p.amount <= 0) continue;
    const method = p.method ?? UNKNOWN;
    const category = p.category || "extra";
    const line = byMethod.get(method) ?? {
      method,
      amount: 0,
      count: 0,
      unknown: method === UNKNOWN,
      byCategory: new Map<string, number>(),
    };
    line.amount += p.amount;
    line.count += 1;
    line.byCategory.set(category, (line.byCategory.get(category) ?? 0) + p.amount);
    byMethod.set(method, line);
    totalByCategory.set(category, (totalByCategory.get(category) ?? 0) + p.amount);
  }

  const lines = [...byMethod.values()].sort((a, b) => {
    if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
    return b.amount - a.amount;
  });
  const categories = [...totalByCategory.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([c]) => c);

  return {
    lines,
    categories,
    totalByCategory,
    total: lines.reduce((s, l) => s + l.amount, 0),
    count: lines.reduce((s, l) => s + l.count, 0),
  };
}

// Комиссии дронщика за период (0082, lib/drone). День денег = день съёмки
// (sessions.date), а не денежная дата чека: дронщик отдаёт комиссию в день
// съёмки. Способ — тот, которым ОН отдал деньги, а не способ оплаты занятия.
export interface DroneFeeRow {
  date: string;
  location?: SchoolLocation;
  drone_fee: number | null;
  drone_method: { name: string } | null;
}

export const DRONE_FEE_COLUMNS =
  "id, date, location, drone_fee, drone_method:payment_methods!drone_payment_method_id(name)";

export async function loadDroneFees(
  supabase: Supabase,
  range: StatsRange,
  location: SchoolLocation | null = null,
): Promise<DroneFeeRow[]> {
  const res = await loadAllSessions<DroneFeeRow>(supabase, DRONE_FEE_COLUMNS, {
    fromDay: range.fromDay,
    toDay: range.toDay,
    droneOnly: true,
  });
  // Комиссия — деньги школы: не прочитали, значит и считать нечего (lib/dbError).
  failIfReadError(res.error, "не удалось прочитать комиссии дронщика");
  return atLocation(res.rows, location).filter((r) => Number(r.drone_fee ?? 0) > 0);
}

// Комиссии дронщика строками кассы: вид «Дрон», способ — как отдал дронщик.
export function dronePayments(rows: DroneFeeRow[]): PaymentInput[] {
  return rows
    .filter((r) => Number(r.drone_fee ?? 0) > 0)
    .map((r) => ({
      amount: Number(r.drone_fee),
      method: r.drone_method?.name ?? null,
      category: DRONE_CAT,
    }));
}

// Оплаты за произвольный период — тем же запросом, что и за день. Период здесь
// денежный (money_date, 0042): это касса, а в кассе чек лежит в том дне, когда
// пришли деньги, а не когда катались.
async function getPeriodPayments(
  supabase: Supabase,
  range: StatsRange,
  location: SchoolLocation | null = null,
): Promise<PaymentBreakdown> {
  type Row = { payment_methods: { name: string } | null };
  const [sessionsRes, subs, drone] = await Promise.all([
    supabase
      .from("sessions")
      .select("location, amount, payment_methods!payment_method_id(name), services(category)")
      .gte(MONEY_DATE, range.fromDay)
      .lt(MONEY_DATE, range.toDay)
      .gt("amount", 0),
    // Продления (0062) лежат в той же строке «Абонементы»: это те же деньги.
    loadPaidSubscriptionMoney<Row & { price: number | null; location?: SchoolLocation }>(
      supabase,
      "location, price, payment_methods(name)",
      range,
    ),
    loadDroneFees(supabase, range, location),
  ]);

  failIfReadError(sessionsRes.error, "не удалось прочитать оплаты занятий");
  const payments: PaymentInput[] = [];
  for (const r of atLocation(
    (sessionsRes.data ?? []) as unknown as (Row & {
      location?: SchoolLocation;
      amount: number | null;
      services: { category: string } | null;
    })[],
    location,
  )) {
    payments.push({
      amount: Number(r.amount ?? 0),
      method: r.payment_methods?.name ?? null,
      category: r.services?.category ?? null,
    });
  }
  for (const r of atLocation(subs, location)) {
    payments.push({
      amount: Number(r.price ?? 0),
      method: r.payment_methods?.name ?? null,
      category: SUBS_CAT,
    });
  }
  payments.push(...dronePayments(drone));

  return buildPaymentBreakdown(payments);
}

// Касса одного дня — карточка дня в календаре. Тот же расчёт, чтобы цифры
// дня и цифры периода не разъезжались.
// location: касса одной точки (переключатель админа); null = обеих.
export async function getDayPayments(
  supabase: Supabase,
  date: string,
  location: SchoolLocation | null = null,
): Promise<DayPayments> {
  return getPeriodPayments(supabase, vnPeriod(date, date), location);
}
