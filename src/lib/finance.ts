import type { createClient } from "@/lib/supabase/server";
import { paidByOf, type ExpensePaidBy } from "@/lib/expensePaidBy";
import type { StatsRange } from "@/lib/stats";
import { getSessionShare, getShiftPay, getSubsShares, getTourPay } from "@/lib/salary";
import { isTour } from "@/lib/tours";
import {
  employedSpan,
  loadDayShareBosses,
  loadShiftCrew,
  offCrmChecker,
  sickChecker,
  type StaffMember,
} from "@/lib/staff";
import { vnDay, vnPeriod, vnShiftDays } from "@/lib/dates";
import { loadAllSessions } from "@/lib/sessions";
import { droneTotals } from "@/lib/drone";
import { failIfReadError } from "@/lib/dbError";
import { loadPaidSubscriptionMoney } from "@/lib/subscriptionExtensions";
import {
  atLocation,
  rowLocation,
  VENUE_SHARE_LOCATION,
  type SchoolLocation,
} from "@/lib/locations";

// Финансовая модель школы за период — питает вкладку «Расходы».
//
// СЧИТАЕМ ПО ЖИВЫМ ДЕНЬГАМ (решение David от 14.08.2026). Раньше здесь была
// прибыль по начислению: доля инструктора, комиссия агента и 2% CRM
// вычитались в день занятия, хотя деньги ещё лежали в кассе. Рядом на
// дашборде стояла касса — и два числа про одни и те же деньги путали больше,
// чем помогали. Теперь ответ один: СКОЛЬКО ДЕНЕГ НА РУКАХ.
//
//   пришло − 35% Marina − выданные зарплаты − выданное агентам − траты
//
// «Пришло» = чеки занятий + абонементы + комиссии дронщика Фукуока (0082,
// lib/drone). Комиссия в базу процентов не входит: все её деньги школе.
//
// Вычитается ровно две вещи: доля площадки и то, что физически ушло.
//  • Marina Beach — 35% с выручки (сессии + оплаченные абонементы). Она
//    вычитается сразу и всегда: эти деньги нашими не были ни секунды.
//    Кроме туров: с экскурсий и сафари ей не идёт ничего (решение начальника
//    от 06.10.2026, lib/tours) — см. marinaBase.
//
// БАЗА ПРОЦЕНТОВ = ВЫРУЧКА МИНУС КОМИССИИ АГЕНТОВ (решение David от
// 16.08.2026). Комиссию агента школа отдаёт первой, а уже с остатка считаются
// все три доли: 35% Marina, 15% инструкторам и 2% CRM. Пример на базовом
// занятии по агентской ссылке: 2 000 000 − 100 000 скидки = гость платит
// 1 900 000, минус 200 000 агенту = 1 700 000; Marina 595 000, инструкторам
// 255 000, CRM 34 000. Раньше 35% и 2% считались с полного чека, а комиссию
// вычитала только доля инструктора (миграция 0021).
//  • Зарплаты и комиссии — только по факту выдачи, из salary_payouts и
//    agent_payouts (вкладка «Выплата зарплаты»). Никаких расходов-двойников:
//    выплата и есть расход школы.
//  • Ручные траты (таблица expenses: аренда, топливо, инвентарь) — по дате
//    траты. Зарплате там не место, для неё есть «Выплаты».
//
// НАЧИСЛЕНО — теперь справка, а не вычет. ЗП инструкторов, комиссии агентов и
// 2% CRM по-прежнему считаются (экраны показывают «ещё должны людям», а
// «Выплаты» — кому сколько), но на цифру денег НЕ влияют. Цена решения: цифра
// прыгает — неделя без выплат выглядит богатой, день расчёта провальным.
// Поэтому долг людям обязан стоять рядом с остатком на всех экранах.
//
// ДВЕ ДАТЫ У ОДНОГО ЗАНЯТИЯ (0042, решение David от 12.08.2026). Гость мог
// заплатить в прошлом месяце, а кататься в этом. Поэтому период считается по
// двум разным колонкам, и это не описка:
//  • ДЕНЬГИ ШКОЛЫ — по денежной дате (money_date): выручка, 35% Marina, 2% CRM
//    и, как следствие, остаток. Чек лежит в том месяце, когда деньги пришли.
//  • ВЫПЛАТЫ ЛЮДЯМ — по дате занятия: 15% инструкторам, выходы, котёл
//    абонементов, комиссии агентов. Это плата за работу, а работали в день
//    занятия; недели уже закрыты выплатами, пересчитывать их задним числом
//    нельзя.
// Из-за этого 15% в отдельно взятом месяце могут считаться не с той выручки,
// что показана выше, — ровно на сумму «оплачено в другом месяце».
//
// Важно: сессии и абонементы АДМИНА в ЗП не попадают — он босс, и с его
// занятий никому ничего не начисляется, кроме 35% Marina. Если считать 15% со
// всей выручки без разбора, вкладка покажет фантомный долг инструкторам.

type Supabase = Awaited<ReturnType<typeof createClient>>;

interface SessionMoneyRow {
  location?: SchoolLocation; // точка занятия (0077)
  amount: number | null;
  agent_commission: number | null;
  money_date?: string | null; // денежная дата (0042): по ней ставка 1% СММ
}

interface SessionMoneyRowWithService extends SessionMoneyRow {
  service: { category: string | null } | null;
}

/**
 * База доли Marina: база процентов без туров. С экскурсий и сафари площадке
 * не идёт ничего (lib/tours); 2% CRM и всё прочее считаются с полной базы.
 * subsBase — уже посчитанная netSubsBase.
 */
export function marinaBase(
  rows: SessionMoneyRowWithService[],
  subsBase: number,
): number {
  return netSessionsBase(rows.filter((r) => !isTour(r.service?.category))) + subsBase;
}

/** Строка оплаченного абонемента или продления для базы процентов. */
export interface SubsMoneyRow {
  location?: SchoolLocation; // точка продажи (0077)
  price: number | null;
  agent_base_cut: number | null;
  paid_at?: string | null; // день оплаты: по нему ставка 1% СММ
}

/** Колонки, которые нужны netSubsBase, — для loadPaidSubscriptionMoney. */
export const SUBS_MONEY_COLUMNS = "location, price, agent_base_cut, paid_at";

/**
 * База процентов по абонементам: цена минус вычет агента (0072), по каждой
 * продаже отдельно. Без агента вычет 0 — абонемент идёт в базу целиком, как
 * раньше. С агентом «Варианта 1»: 5,7 млн − 700 000 = 5 млн («Марине с 5»).
 */
export function netSubsBase(rows: SubsMoneyRow[]): number {
  return rows.reduce(
    (s, r) => s + Math.max(0, Number(r.price ?? 0) - Number(r.agent_base_cut ?? 0)),
    0,
  );
}

/**
 * База процентов по занятиям: чек минус комиссия агента, по КАЖДОЙ сессии
 * отдельно. Считаем по одной, а не разностью двух сумм: так минус на одном
 * занятии (комиссия больше чека — цену правили руками) не съедает чужие чеки.
 */
export function netSessionsBase(
  rows: { amount: number | null; agent_commission: number | null }[],
): number {
  return rows.reduce(
    (s, r) => s + Math.max(0, Number(r.amount ?? 0) - Number(r.agent_commission ?? 0)),
    0,
  );
}

interface SessionWorkRow {
  location?: SchoolLocation;
  amount: number | null;
  agent_commission: number | null;
  instructor_id: string | null;
  drone_fee?: number | null; // комиссия дронщика (0082), по дню съёмки
}

export const MARINA_RATE = 0.35; // Marina Beach — с выручки за вычетом агентов
// Доля за CRM: 1% СММщику с сессий + абонементов. До 12.12.2026 ставка была 2%
// пополам с разработчиком; его ЗП и 1% убраны (решение David), поэтому старые
// месяцы на «Сводке» и в «Расходах» тоже показывают только долю СММ.
//
// С 12.10.2026 ставка 0 (решение David от 17.12.2026): последнего СММщика
// уволили 11.10, отдельного СММщика в ближайшее время не будет. Ступенью по
// денежной дате, как ставки в lib/salary: выплаченный за прошлые месяцы 1%
// остаётся в истории. Доля и раньше считалась только за дни в штате
// (getCrmShare), так что выплаты эта ступень не меняет, она убирает «долг
// СММ» со «Статистики» и из «Расходов». Вернётся СММщик — новая ступень.
// Ступени по возрастанию даты; первая действует с начала времён.
export const CRM_RATE_STEPS: readonly { from: string; rate: number }[] = [
  { from: "0000-01-01", rate: 0.01 },
  { from: "2026-10-12", rate: 0 },
];

export function crmRateOn(day: string): number {
  let rate = CRM_RATE_STEPS[0].rate;
  for (const step of CRM_RATE_STEPS) if (day >= step.from) rate = step.rate;
  return rate;
}

/**
 * Доля СММ с базы процентов, по ставке на денежный день каждой строки. Строка
 * без даты (тестовые выборки) считается днём начала периода.
 */
export function crmCutOf(
  sessions: SessionMoneyRow[],
  subs: SubsMoneyRow[],
  fallbackDay: string,
): number {
  let cut = 0;
  for (const r of sessions) {
    cut += netSessionsBase([r]) * crmRateOn(r.money_date ?? fallbackDay);
  }
  for (const r of subs) {
    cut += netSubsBase([r]) * crmRateOn(r.paid_at ? vnDay(r.paid_at) : fallbackDay);
  }
  return cut;
}

export const CRM_PARTNERS = ["СММ"] as const; // делят долю CRM поровну

export interface CrmPayout {
  revenue: number; // база: сессии (минус комиссии агентов) + абонементы (минус вычет агента)
  total: number; // доля СММ с неё по ставке на день (crmRateOn) — общая сумма
  each: number; // доля одного получателя
  partners: readonly string[];
}

// Доля за CRM отдельно от остальной финмодели: её показывает не только вкладка
// «Расходы» (там она статья расхода школы), но и «Расчёт месяца» — это такая же
// выплата человеку, как ЗП инструктора. Ставка и список получателей общие,
// поэтому цифры на двух вкладках сойтись обязаны.
// location: 1% с выручки одной точки; null = с обеих (так он и выплачивается).
export async function getCrmPayout(
  supabase: Supabase,
  range: StatsRange,
  location: SchoolLocation | null = null,
): Promise<CrmPayout> {
  const [sessions, subs] = await Promise.all([
    // Деньги — по денежной дате (0042).
    loadAllSessions<SessionMoneyRow>(supabase, "location, amount, agent_commission, money_date", {
      fromDay: range.fromDay,
      toDay: range.toDay,
      by: "money",
    }),
    // Абонементы вместе с продлениями (0062): процент берётся и с них.
    loadPaidSubscriptionMoney<SubsMoneyRow>(supabase, SUBS_MONEY_COLUMNS, range),
  ]);

  failIfReadError(sessions.error, "не удалось прочитать занятия для расчёта CRM");

  // Комиссию агента вычитаем ДО процента — как у Marina и у инструкторов.
  const sessionsHere = atLocation(sessions.rows, location);
  const subsHere = atLocation(subs, location);
  const revenue = netSessionsBase(sessionsHere) + netSubsBase(subsHere);
  const total = crmCutOf(sessionsHere, subsHere, range.fromDay);

  return {
    revenue,
    total,
    each: total / CRM_PARTNERS.length,
    partners: CRM_PARTNERS,
  };
}

// 1% СММщика за месяц — только с выручки тех дней, когда он был в штате
// (решение David от 01.10.2026). Рома ушёл 24 сентября: ему 1% с выручки
// 1–24 сентября, а 25–30 сентября не достаются никому и остаются школе.
// Никита пришёл 1 октября — ему с первого дня.
//
// fullMonth — уже посчитанная доля за весь месяц: у того, кто отработал его
// целиком (почти всегда), второй раз базу не читаем.
export async function getCrmShare(
  supabase: Supabase,
  member: Pick<StaffMember, "hiredAt" | "leftAt">,
  month: StatsRange,
  fullMonth: CrmPayout,
): Promise<number> {
  const lastDay = vnShiftDays(month.toDay, -1);
  const span = employedSpan(member, month.fromDay, lastDay);
  if (!span) return 0;
  if (span.fromDay === month.fromDay && span.lastDay === lastDay) {
    return fullMonth.each;
  }
  const part = await getCrmPayout(supabase, vnPeriod(span.fromDay, span.lastDay));
  return part.each;
}

export interface ExpenseRow {
  id: string;
  date: string;
  category: string | null;
  amount: number;
  comment: string | null;
  author: string | null; // кто внёс — чтобы отличать траты инструктора от своих
  location: SchoolLocation; // точка траты (0077): бейдж в режиме «Все»
  paidBy: ExpensePaidBy; // чей расход (0079): пометка, на деньги не влияет
}

export interface Finance {
  // ── Деньги: из чего складывается остаток ──
  sessionsRevenue: number; // чеки занятий за период
  paidSubsRevenue: number; // абонементы, оплаченные в периоде
  droneRevenue: number; // комиссии дронщика по дню съёмки (0082) — все школе
  droneCount: number; // сколько съёмок
  revenue: number; // сумма выручки — «пришло»
  percentBase: number; // выручка минус комиссии агентов — с неё считаются доли
  toursRevenue: number; // из неё туры (без комиссий) — Marina с них не берёт
  marina: number; // 35% с percentBase без туров — доля площадки, всегда вычитается
  paidStaff: number; // выдано штату за период (salary_payouts)
  paidAgents: number; // выдано агентам за период (agent_payouts)
  manualExpenses: ExpenseRow[]; // ручные траты за период (по убыванию суммы)
  manualTotal: number; // их сумма — для списка на экране
  otherSpent: number; // она же без старых двойников от выплат — для арифметики
  spent: number; // всё, что ушло: Marina + выплаты + траты
  cashLeft: number; // деньги на руках: revenue − spent

  // ── Начислено: справка, на cashLeft НЕ влияет ──
  instructorPay: number; // вся ЗП инструкторов (три слагаемых ниже)
  instructorSessionPay: number; // 15% с чеков сессий инструкторов
  instructorShiftPay: number; // зачтённые выходы инструкторов, каждый по ставке своего дня
  instructorSubsPay: number; // 15% с абонементов, проданных инструкторами
  instructorTourPay: number; // фикс за выезды на экскурсию/сафари (lib/tours)
  instructorShifts: number; // сколько выходов оплачиваем
  instructorShiftsUnpaid: number; // выходы, срезанные регламентом (справка)
  instructorPaidOut: number; // из этой ЗП уже отдано на руки
  owedInstructors: number; // начислено − выдано, но не меньше нуля
  agentCommissions: number; // комиссии агентов: занятия периода + абонементы, оплаченные в нём
  crmCut: number; // доля СММ с percentBase по ставке на день (crmRateOn)
  crmEach: number; // доля одного получателя (сейчас он один, СММ)
}

// Сколько денег физически выдали за период. Выплаты штату и агентам лежат в
// своих таблицах, прочие траты — в expenses.
//
// Тонкость с двойным счётом. До 14.08.2026 выплата «отдельной зарплаты» (фикс
// СММщика, механик, своя) заводила ещё и расход, храня ссылку на него в
// expense_id. Новые выплаты так не делают — выплата и есть расход, — но
// старые пары в базе остались, и такой расход из прочих трат вычитаем: иначе
// одна выдача считалась бы дважды.
//
// Две точки (0077): выплата штату записана на точку (по точке сотрудника),
// выплаты агентам точки не имеют и считаются нячангскими: все агенты сейчас
// работают на Нячанг (решение David от 14.12.2026).
async function loadCashOut(
  supabase: Supabase,
  range: StatsRange,
  lastDay: string,
  manual: ExpenseRow[],
  location: SchoolLocation | null,
): Promise<{ outStaff: number; outAgents: number; outOther: number }> {
  const sum = (rows: { amount: number | null }[] | null) =>
    (rows ?? []).reduce((s, r) => s + Number(r.amount ?? 0), 0);

  const [staffRes, agentRes] = await Promise.all([
    supabase
      .from("salary_payouts")
      .select("location, amount, expense_id")
      .gte("paid_on", range.fromDay)
      .lte("paid_on", lastDay),
    supabase
      .from("agent_payouts")
      .select("amount")
      .gte("paid_on", range.fromDay)
      .lte("paid_on", lastDay),
  ]);

  // Выданное — основа «денег на руках»: не прочитали, значит и считать нечего
  // (см. lib/dbError). Раньше ошибка тут не проверялась вовсе, и любой сбой
  // запроса завышал остаток ровно на сумму всех выплат периода.
  failIfReadError(staffRes.error, "не удалось прочитать выплаты штату");
  failIfReadError(agentRes.error, "не удалось прочитать выплаты агентам");

  const staffRows = atLocation(
    (staffRes.data ?? []) as {
      location?: SchoolLocation;
      amount: number | null;
      expense_id: string | null;
    }[],
    location,
  );
  const agentsHere = !location || location === "nhatrang";
  const linked = new Set(
    staffRows.map((r) => r.expense_id).filter(Boolean) as string[],
  );

  return {
    outStaff: sum(staffRows),
    outAgents: agentsHere ? sum(agentRes.data) : 0,
    outOther: manual
      .filter((e) => !linked.has(e.id))
      .reduce((s, e) => s + e.amount, 0),
  };
}

// Отметки «ЗП выдана» (0036) — по дню выдачи, внутри выбранного периода.
//
// Считаем ТОЛЬКО инструкторов. С 13.08.2026 в той же таблице лежат выплаты
// СММщика (его фикс), а строка на вкладке подписана «ЗП инструкторов — из них
// выдано на руки» и сравнивается с начисленной ЗП инструкторов, куда фикс
// СММщика не входит вовсе. Без фильтра его выплата задирала бы «выдано» и
// подпись врала бы «выплачено полностью», когда инструкторам ещё должны.
// С 0043 период у выплаты необязателен, зато обязателен день выдачи — по нему
// и считаем. Повтор «по-старому, по периоду» убран 15.08.2026: он молча
// пересчитывал выданное по другому правилу.
async function loadPaidOut(
  supabase: Supabase,
  range: StatsRange,
  crewIds: string[],
  location: SchoolLocation | null,
): Promise<number> {
  if (crewIds.length === 0) return 0;

  const lastDay = new Date(`${range.toDay}T00:00:00Z`);
  lastDay.setUTCDate(lastDay.getUTCDate() - 1);
  const lastDayStr = lastDay.toISOString().slice(0, 10);

  const sum = (rows: { amount: number | null }[] | null) =>
    (rows ?? []).reduce((s, r) => s + Number(r.amount ?? 0), 0);

  const { data, error } = await supabase
    .from("salary_payouts")
    .select("location, amount")
    .in("instructor_id", crewIds)
    .gte("paid_on", range.fromDay)
    .lte("paid_on", lastDayStr);
  failIfReadError(error, "не удалось прочитать выданную зарплату");
  return sum(
    atLocation((data ?? []) as { location?: SchoolLocation; amount: number | null }[], location),
  );
}

// Две точки (0077): location = деньги одной точки, null = обеих. Marina
// Beach берёт 35% только с выручки Нячанга, Фукуоку площадка не получает
// ничего (решение David от 14.12.2026). ЗП считается дележом своей точки
// (lib/salary), так что «Нячанг» + «Фукуок» = «Все» по каждой строке.
export async function getFinance(
  supabase: Supabase,
  range: StatsRange,
  location: SchoolLocation | null = null,
): Promise<Finance> {
  // Два набора занятий, потому что даты у денег и у работы разные (0042):
  //  • moneySessions — что оплачено в этом периоде: выручка школы;
  //  • workSessions — что откатано в этом периоде: с них 15% и комиссии агентов.
  // У занятия без paid_on обе даты совпадают, и наборы одинаковы — как раньше.
  const [moneyAll, workAll, subsAll, agentSubsRes, expensesRes, staff, bosses] =
    await Promise.all([
      loadAllSessions<SessionMoneyRowWithService>(
        supabase,
        "location, amount, agent_commission, money_date, service:services(category)",
        { fromDay: range.fromDay, toDay: range.toDay, by: "money" },
      ),
      loadAllSessions<SessionWorkRow>(
        supabase,
        "location, amount, agent_commission, instructor_id, drone_fee",
        { fromDay: range.fromDay, toDay: range.toDay },
      ),
      // Продления (0062) — та же продажа абонемента: в выручке и в базе процентов.
      loadPaidSubscriptionMoney<SubsMoneyRow>(supabase, SUBS_MONEY_COLUMNS, range),
      // Комиссии агентов с абонементов (0072) — по дню оплаты, как и выручка.
      supabase
        .from("subscriptions")
        .select("location, agent_commission")
        .gt("agent_commission", 0)
        .gte("paid_at", range.fromIso)
        .lt("paid_at", range.toIso),
      supabase
        .from("expenses")
        .select(
          "id, date, location, amount, comment, paid_by, category:expense_categories!category_id(name), author:users!created_by(name)",
        )
        .gte("date", range.fromDay)
        .lt("date", range.toDay)
        .order("amount", { ascending: false }),
      loadShiftCrew(supabase),
      loadDayShareBosses(supabase),
    ]);
  failIfReadError(moneyAll.error, "не удалось прочитать оплаченные занятия");
  failIfReadError(workAll.error, "не удалось прочитать проведённые занятия");
  const moneySessions = { rows: atLocation(moneyAll.rows, location) };
  const workSessions = { rows: atLocation(workAll.rows, location) };
  const subs = atLocation(subsAll, location);
  failIfReadError(expensesRes.error, "не удалось прочитать расходы");
  failIfReadError(agentSubsRes.error, "не удалось прочитать комиссии агентов с абонементов");

  // Полевой состав: инструкторы и СММщик, который тоже выходит на смену
  // (см. staff → SHIFT_CREW_ROLES). Механик и босс сюда не входят.
  const crewIds = staff.map((m) => m.id);
  // Начальник — не полевой состав, но за дни СВОИХ выходов он делит 15% дня
  // наравне со сменщиками (решение David от 04.09.2026). Его чеки поэтому
  // входят в базу дня, а вот ЕГО доля никому не начисляется: зарплату самому
  // себе он не выплачивает, и эти деньги просто остаются в кассе. Ниже из
  // дележа берутся доли только полевого состава.
  const bossIds = bosses.map((m) => m.id);

  // Выходы и котёл абонементов считает lib/salary — те же правила, что в
  // кабинете инструктора и в «Расчёте выплат». Здесь нужен итог по школе:
  // сколько всего денег уходит людям.
  //
  // Сколько из начисленной ЗП уже роздано: суммируем отметки «выплачено» по
  // периодам, целиком лежащим внутри выбранного (недели внутри месяца).
  // Начисление и выдача — разные события: в расчёт прибыли ЗП уходит сразу, а
  // деньги на руки отдают раз в неделю и не всегда всем сразу. Список
  // инструкторов нужен ей фильтром, поэтому запрос ждёт staff.
  const [shiftPay, subsShares, instructorPaidOut, sessionShare, tourPay] =
    await Promise.all([
      getShiftPay(supabase, range, crewIds, location, offCrmChecker(staff)),
      getSubsShares(supabase, range, staff, location),
      loadPaidOut(supabase, range, crewIds, location),
      getSessionShare(
        supabase,
        range,
        crewIds,
        bossIds,
        sickChecker(staff),
        location,
        offCrmChecker(staff),
      ),
      getTourPay(supabase, range, crewIds, location, offCrmChecker(staff)),
    ]);

  const sessionsRevenue = moneySessions.rows.reduce(
    (s, r) => s + Number(r.amount ?? 0),
    0,
  );
  const paidSubsRevenue = subs.reduce((s, r) => s + Number(r.price ?? 0), 0);
  // Комиссия дронщика (lib/drone): в «пришло» и в остаток, но НЕ в базу
  // процентов ниже. Все деньги школе: ни Марине, ни 1% СММ, ни сменщикам.
  // День — день съёмки, поэтому берём из workSessions (по дате занятия).
  const drone = droneTotals(workSessions.rows);
  const revenue = sessionsRevenue + paidSubsRevenue + drone.amount;
  // База всех процентов: та же выручка, но сперва снят вычет агента — с
  // занятия его комиссия, с абонемента agent_base_cut (0072).
  const subsBase = netSubsBase(subs);
  const percentBase = netSessionsBase(moneySessions.rows) + subsBase;

  // Все комиссии агентов за период — отдельная статья расхода школы: агент
  // забирает их «сверху» чека, из прибыли босса это надо вычесть.
  const agentCommissions =
    workSessions.rows.reduce((s, r) => s + Number(r.agent_commission ?? 0), 0) +
    atLocation(
      (agentSubsRes.data ?? []) as { location?: SchoolLocation; agent_commission: number | null }[],
      location,
    ).reduce((s, r) => s + Number(r.agent_commission ?? 0), 0);
  let instructorShifts = 0;
  let instructorShiftsUnpaid = 0;
  let instructorShiftPay = 0;
  for (const info of shiftPay.values()) {
    instructorShifts += info.paidCount;
    instructorShiftsUnpaid += info.unpaidCount;
    instructorShiftPay += info.amount;
  }

  // Площадка только у Нячанга: база Marina — строки Нячанга (у Фукуока ноль).
  const baseForMarina = marinaBase(
    atLocation(moneySessions.rows, VENUE_SHARE_LOCATION),
    netSubsBase(atLocation(subs, VENUE_SHARE_LOCATION)),
  );
  const marina = baseForMarina * MARINA_RATE;
  // 15% с занятий — не «база × 15%», а СУММА готовых долей полевого состава из
  // дележа дня. Разница появилась вместе с выходами начальника: его чеки в базу
  // дня входят, но его доля никому не выплачивается и остаётся в кассе.
  // Считать здесь по базе значило бы записать в расход школы и эту долю тоже.
  // По дню занятия, а не по денежной дате: это плата за работу.
  const instructorSessionPay = crewIds.reduce(
    (sum, id) => sum + (sessionShare.get(id)?.amount ?? 0),
    0,
  );
  // Котёл целиком (кому сколько досталось — дело lib/salary): школе важна сумма.
  const instructorSubsPay = subsShares.pool;
  // Фикс за туры — по дню выезда, как и остальная плата за работу.
  let instructorTourPay = 0;
  for (const info of tourPay.values()) instructorTourPay += info.amount;
  const instructorPay =
    instructorSessionPay + instructorShiftPay + instructorSubsPay + instructorTourPay;
  const crmCut = crmCutOf(moneySessions.rows, subs, range.fromDay);
  const crmEach = crmCut / CRM_PARTNERS.length;

  const manualExpenses = atLocation(
    (expensesRes.data ?? []) as (Record<string, unknown> & { location?: SchoolLocation })[],
    location,
  ).map((e) => ({
    id: e.id as string,
    date: e.date as string,
    // Категория приходит вложенным объектом из справочника (0016). Её может не
    // быть: у расхода категория необязательна, и до 0016 она была текстом.
    category:
      (e.category as unknown as { name: string } | null)?.name ?? null,
    amount: Number(e.amount ?? 0),
    comment: (e.comment as string | null) ?? null,
    author:
      (e.author as unknown as { name: string } | null)?.name ?? null,
    location: rowLocation(e),
    paidBy: paidByOf(e.paid_by),
  }));
  const manualTotal = manualExpenses.reduce((s, e) => s + e.amount, 0);

  // Что реально ушло из кассы за период. outOther — те же manualExpenses, но
  // без старых расходов-двойников от выплат (см. loadCashOut), поэтому в
  // остатке участвует именно оно, а не manualTotal: список трат на экране
  // показываем полный, а считаем без задвоенных.
  const lastDayOfRange = new Date(`${range.toDay}T00:00:00Z`);
  lastDayOfRange.setUTCDate(lastDayOfRange.getUTCDate() - 1);
  const { outStaff, outAgents, outOther } = await loadCashOut(
    supabase,
    range,
    lastDayOfRange.toISOString().slice(0, 10),
    manualExpenses,
    location,
  );
  const spent = marina + outStaff + outAgents + outOther;

  return {
    sessionsRevenue,
    paidSubsRevenue,
    droneRevenue: drone.amount,
    droneCount: drone.count,
    revenue,
    percentBase,
    // Туры считаем сами по себе, а не «база минус база Marina»: с двумя
    // точками в эту разность попала бы вся выручка Фукуока.
    toursRevenue: netSessionsBase(
      moneySessions.rows.filter((r) => isTour(r.service?.category)),
    ),
    marina,
    paidStaff: outStaff,
    paidAgents: outAgents,
    manualExpenses,
    manualTotal,
    otherSpent: outOther,
    spent,
    cashLeft: revenue - spent,

    instructorPay,
    instructorSessionPay,
    instructorShiftPay,
    instructorSubsPay,
    instructorTourPay,
    instructorShifts,
    instructorShiftsUnpaid,
    instructorPaidOut,
    // Долг считаем только по инструкторам: у механика и админа начисления в
    // системе нет (ставку школа назначает сама), и «долг» по ним был бы
    // выдумкой. Точные цифры по каждому — на вкладке «Выплата зарплаты».
    owedInstructors: Math.max(0, instructorPay - instructorPaidOut),
    agentCommissions,
    crmCut,
    crmEach,
  };
}
