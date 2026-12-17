import type { createClient } from "@/lib/supabase/server";
import type { StatsRange } from "@/lib/stats";
import { vnDay, vnShiftDays, vnToday } from "@/lib/dates";
import { failIfReadError } from "@/lib/dbError";
import { loadPaidSubscriptionMoney } from "@/lib/subscriptionExtensions";
import { closeStatus, openStatus } from "@/lib/shiftRules";
import {
  crmPayOn,
  locationOn,
  onSickLeave,
  staffOn,
  subsShareOn,
  type StaffMember,
} from "@/lib/staff";
import { isTour, tourPayFor } from "@/lib/tours";
import { atLocation, rowLocation, type SchoolLocation } from "@/lib/locations";

// Как школа платит за работу на пляже (пачка правок №9, пак 2 — новые правила
// от 2026-07-24).
//
// КОМУ платят по этим правилам — решает не роль «инструктор», а список
// SHIFT_CREW_ROLES в lib/staff: с 21.08.2026 смену открывает любой сотрудник, и
// СММщик, вышедший на пляж, зарабатывает ровно как инструктор. Механик смену
// открывает тоже, но денег за неё не получает — у него оклад за месяц
// (MECHANIC_MONTH_PAY), а босс не получает ничего.
//
// Три слагаемых, два из них поменялись:
//
//  • фикс за выход (200 000 ₫, с 29.11.2026 — 300 000 ₫) — но ТОЛЬКО за
//    смену, отработанную по регламенту: закрыта, открыта до 9:00, закрыта
//    после 18:00. Нарушил — за этот выход ноль. Плюс админ может снять премию
//    руками (bonus_cancelled) с причиной: регламент живой — шторм, поломка,
//    подмена.
//    Ставка ходила туда-сюда: 200 000 → 300 000 (пачка №9) → снова 200 000
//    (пачка №15, решение David от 01.08.2026) → 300 000 с 29.11.2026. Ставки
//    живут ступенями в SHIFT_PAY_STEPS — экраны и расчёты берут цифру оттуда
//    через shiftPayOn(дата смены), руками нигде не продублирована.
//  • 15% с сессий делятся НА СМЕНУ ДНЯ: считаем базу дня по всем сессиям
//    инструкторов и раскладываем её поровну между теми, кто в этот день
//    ФАКТИЧЕСКИ вышел. Раньше каждый получал 15% со своих чеков — и тот, кто в
//    паре оформлял записи на себя, забирал долю напарника.
//  • доля абонементного котла — с 08.08.2026 делится ПО ДАТЕ ОПЛАТЫ каждого
//    абонемента, а не по всему периоду сразу (см. getSubsShares ниже).
//  • с 06.10.2026 четвёртое: фикс за выезд на экскурсию или сафари тому, кто
//    вёз (getTourPay, правила в lib/tours). В дележ 15% туры не идут.
//
// Кто «на смене» для дележа (правка от 28.07.2026). Раньше считалась любая
// строка shifts — то есть назначенная админом смена давала долю, даже если
// человек не вышел. Теперь порядок такой:
//   1. кто ОТКРЫЛ смену (opened_at заполнен) — назначал её админ или инструктор
//      открыл её сам, не важно: выход открывает фото на пляже, и строка смены
//      заводится на лету с planned=false (см. instructor/actions ensureTodayShift);
//   2. никто не открылся, но смены назначены — делим между назначенными
//      (страховка: человек вышел, а нажать/сфоткаться забыл);
//   3. смен в этот день нет вовсе — 15% уходят тому, кто записал. Так расчёт не
//      теряет деньги, если админ не проставил смены в календаре.
// Сессии, проведённые самим админом, в дележ не идут вообще — он босс, его чек
// не наполняет ЗП инструкторов (та же логика, что в lib/finance).
//
// ВАЖНО про доступ: инструктор по RLS видит только СВОИ сессии, а дележ дня
// требует чужие. Поэтому функции принимают клиента параметром: админские
// экраны передают обычный (у админа RLS отдаёт всё), кабинет инструктора —
// service-role. Наружу инструктору уходит только его собственная доля.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export const SESSION_RATE = 0.15; // доля инструкторов с чеков занятий (Нячанг)
export const SUBS_RATE = 0.15; // доля с абонемента — в общий котёл инструкторов (Нячанг)

// Доля сменщиков по точкам (решение David от 15.12.2026). На Фукуоке 10% и с
// занятий дня, и с абонементов: там старший партнёр владельца, его ЗП вне CRM,
// а обычный инструктор получает 10% со ВСЕХ чеков дня точки, кто бы их ни
// записал. «Пока 10%, потом можем поменять» — поэтому ступени по дате, как у
// ставки за выход: новая ставка не пересчитает прошлые недели.
// Ступени по возрастанию даты; первая действует с начала времён.
export const CREW_RATE_STEPS: Record<
  SchoolLocation,
  readonly { from: string; session: number; subs: number }[]
> = {
  nhatrang: [{ from: "0000-01-01", session: SESSION_RATE, subs: SUBS_RATE }],
  phuquoc: [{ from: "0000-01-01", session: 0.1, subs: 0.1 }],
};

function crewRateOn(location: SchoolLocation, day: string) {
  const steps = CREW_RATE_STEPS[location];
  let rate = steps[0];
  for (const step of steps) if (day >= step.from) rate = step;
  return rate;
}

// Доля сменщиков с чеков занятий в этот день точки.
export function sessionRateOn(location: SchoolLocation, day: string): number {
  return crewRateOn(location, day).session;
}

// Доля с абонемента в котёл точки в день его оплаты.
export function subsRateOn(location: SchoolLocation, day: string): number {
  return crewRateOn(location, day).subs;
}

// Подпись ставки для экранов: «15%» в Нячанге, «10%» на Фукуоке. Без точки
// (экран обеих точек) — ставка Нячанга, как было до Фукуока.
export function crewRateLabel(
  location: SchoolLocation | null,
  day: string,
  kind: "session" | "subs" = "session",
): string {
  const rate = crewRateOn(location ?? "nhatrang", day)[kind];
  return `${Math.round(rate * 100)}%`;
}

// ₫ за выход, отработанный по регламенту. Ставка менялась, поэтому это ступени
// по дате, а не одно число (как у СММщика, см. SMM_WEEK_PAY_STEPS ниже).
// Ставка берётся по ДНЮ СМЕНЫ: выход 28.11 стоит 200 000, выход 29.11 —
// 300 000, даже если оба попали в одну неделю выплаты. Так прошлые месяцы не
// пересчитываются, и история в «Выплатах» не съезжает (решение David от
// 08.12.2026: новая ставка действует с 29.11.2026; сначала было названо
// 29.12, в тот же день David поправил на 29.11).
// Ступени по возрастанию даты; первая действует с начала времён.
export const SHIFT_PAY_STEPS: readonly { from: string; pay: number }[] = [
  { from: "0000-01-01", pay: 200_000 },
  { from: "2026-11-29", pay: 300_000 },
];

// Сколько стоит выход в этот день (YYYY-MM-DD по Вьетнаму).
export function shiftPayOn(day: string): number {
  let pay = SHIFT_PAY_STEPS[0].pay;
  for (const step of SHIFT_PAY_STEPS) if (day >= step.from) pay = step.pay;
  return pay;
}

// Ближайшая смена ставки после этого дня, если она уже назначена. Подписи
// «сколько стоит выход» показывают её заранее, чтобы новость не стала
// сюрпризом в день выплаты.
export function nextShiftPayStep(
  day: string,
): { from: string; pay: number } | null {
  return SHIFT_PAY_STEPS.find((step) => step.from > day) ?? null;
}

// Почему за выход не заплатили. «paid» — заплатили.
export type ShiftPayStatus =
  | "paid"
  | "notClosed"
  | "lateOpen"
  | "earlyClose"
  | "cancelled";

export const SHIFT_PAY_LABEL: Record<ShiftPayStatus, string> = {
  paid: "зачтён",
  notClosed: "смена не закрыта",
  lateOpen: "открыл после 9:00",
  earlyClose: "закрыл до 18:00",
  cancelled: "премию снял админ",
};

export interface ShiftPayRow {
  date: string;
  status: ShiftPayStatus;
  comment: string | null; // причина, если премию снял админ
}

// Порядок проверок = порядок объяснения человеку: сначала «а смена вообще
// закрыта?», потом время, и лишь потом решение админа — оно перебивает всё.
export function shiftPayStatus(
  openedAt: string | null,
  closedAt: string | null,
  bonusCancelled: boolean,
): ShiftPayStatus {
  if (bonusCancelled) return "cancelled";
  if (!closedAt) return "notClosed";
  if (openStatus(openedAt) !== "onTime") return "lateOpen";
  if (closeStatus(closedAt) !== "ok") return "earlyClose";
  return "paid";
}

interface ShiftRow {
  date: string;
  instructor_id: string;
  location?: SchoolLocation; // точка смены (0077)
  opened_at: string | null;
  closed_at: string | null;
  bonus_cancelled?: boolean | null;
  bonus_comment?: string | null;
}

// Смены периода. Колонки премии (0027) в боевой базе есть — повтор запроса
// «а вдруг миграция не накатана» убран 16.08.2026 вместе с остальными такими
// страховками. Он ловил ЛЮБУЮ ошибку, не только «нет колонки», и в конце
// концов возвращал пустой список: смены пропадали молча, а вместе с ними —
// фикс за каждый выход и весь дележ 15% по дням. Ноль в зарплате должен
// быть фактом, а не последствием сбойного запроса (см. lib/dbError).
// location: смены одной точки; null = обеих.
async function loadShifts(
  client: Supabase,
  range: StatsRange,
  location: SchoolLocation | null = null,
): Promise<ShiftRow[]> {
  const { data, error } = await client
    .from("shifts")
    .select("date, instructor_id, location, opened_at, closed_at, bonus_cancelled, bonus_comment")
    .gte("date", range.fromDay)
    .lt("date", range.toDay);

  failIfReadError(error, "не удалось прочитать смены");
  return atLocation((data ?? []) as unknown as ShiftRow[], location);
}

// Ключ «день и точка»: с двумя точками день дележа это день ОДНОЙ точки
// (решение David от 14.12.2026). Смена на Фукуоке не делит чеки Нячанга.
const dayAt = (date: string, location: SchoolLocation) => `${date}|${location}`;

export interface ShiftPayInfo {
  paidCount: number; // выходы, за которые платим
  unpaidCount: number; // выходы, которые регламент срезал
  plannedCount: number; // смены из графика, которые ещё не отработаны
  plannedAmount: number; // сколько стоят эти будущие выходы по ставкам их дней
  amount: number; // сумма зачтённых выходов, каждый по ставке своего дня
  rows: ShiftPayRow[]; // по датам, по возрастанию — чтобы объяснить каждый ноль
  byDay: Map<string, number>; // amount по дням — карточка раскладывает ЗП по неделям
}

// Выходы за период по каждому инструктору: сколько зачтено, сколько нет и
// почему. Строки чужих людей вызывающий отфильтрует сам (кабинету инструктора
// нужна только своя).
export async function getShiftPay(
  client: Supabase,
  range: StatsRange,
  crewIds: string[],
  location: SchoolLocation | null = null,
  offCrm: (id: string, day: string) => boolean = () => false,
): Promise<Map<string, ShiftPayInfo>> {
  const shifts = await loadShifts(client, range, location);
  const allowed = new Set(crewIds);
  const today = vnToday();

  const byInstructor = new Map<string, ShiftPayInfo>();
  const info = (id: string): ShiftPayInfo => {
    let entry = byInstructor.get(id);
    if (!entry) {
      entry = {
        paidCount: 0,
        unpaidCount: 0,
        plannedCount: 0,
        plannedAmount: 0,
        amount: 0,
        rows: [],
        byDay: new Map(),
      };
      byInstructor.set(id, entry);
    }
    return entry;
  };

  for (const s of shifts) {
    // Смена босса или механика — не оплачиваемый выход: первым школа за смену
    // не платит вовсе, у второго фикс за месяц (см. staff → SHIFT_CREW_ROLES).
    if (!allowed.has(s.instructor_id)) continue;
    // ЗП вне CRM (0079): выход не начисляется вовсе, даже как «не зачтён».
    if (offCrm(s.instructor_id, s.date)) continue;
    // Смена, которая ещё не отработана (сегодняшняя незакрытая или из будущего
    // графика), — это не «срезанный регламентом выход», а просто не наступивший
    // день. Раньше такие строки шли в unpaidCount, и 8 августа расчёт месяца
    // писал «Выходы (4) · не зачтено 12» — то есть весь остаток графика висел
    // как нарушение. Закрытую смену судим по регламенту в любом случае: закрыть
    // задним числом можно, а вот открыть завтрашний день — нет.
    if (!s.closed_at && s.date >= today) {
      const planned = info(s.instructor_id);
      planned.plannedCount += 1;
      planned.plannedAmount += shiftPayOn(s.date);
      continue;
    }
    const status = shiftPayStatus(
      s.opened_at,
      s.closed_at,
      Boolean(s.bonus_cancelled),
    );
    const entry = info(s.instructor_id);
    entry.rows.push({
      date: s.date,
      status,
      comment: s.bonus_comment ?? null,
    });
    if (status === "paid") {
      const pay = shiftPayOn(s.date);
      entry.paidCount += 1;
      entry.amount += pay;
      entry.byDay.set(s.date, (entry.byDay.get(s.date) ?? 0) + pay);
    } else {
      entry.unpaidCount += 1;
    }
  }

  for (const entry of byInstructor.values()) {
    entry.rows.sort((a, b) => a.date.localeCompare(b.date));
  }
  return byInstructor;
}

export interface SessionShare {
  amount: number; // 15%, доставшиеся этому инструктору за период
  sharedDays: number; // дни, где сумма делилась со сменщиками
  ownDays: number; // дни без смен — 15% со своих чеков
  byDay: Map<string, number>; // amount по дням — карточка раскладывает ЗП по неделям
  // Откуда доля дня (профиль сотрудника, 15.11.2026): база дня и на сколько
  // человек её делили. Без дележа (смен не было) база = свои чеки, делили на 1.
  dayInfo: Map<string, { base: number; crew: number }>;
}

// Кто делит 15% за конкретный день: сначала открывшие смену, если таких нет —
// назначенные. Пустой набор = смен в этот день не было вообще.
function dayCrew(
  opened: Set<string> | undefined,
  planned: Set<string> | undefined,
): Set<string> | null {
  if (opened && opened.size > 0) return opened;
  if (planned && planned.size > 0) return planned;
  return null;
}

interface SessionRow {
  date: string;
  location?: SchoolLocation; // точка занятия (0077)
  amount: number | null;
  agent_commission: number | null;
  instructor_id: string | null;
  service: { category: string | null; code: string | null } | null;
}

// ── Начальник на пляже (решение David от 04.09.2026) ────────────────────────
//
// ⚠️ ПРАВИЛО ДЕЙСТВУЕТ С 1 СЕНТЯБРЯ 2026 и назад не смотрит. Август и всё, что
// раньше, должны считаться ровно так, как считались: недели там уже закрыты
// выплатами, отчёты начальнику отправлены, и молчаливый пересчёт задним числом
// сдвинул бы чужие суммы. Отсечка живёт одной строкой — BOSS_DAY_SHARE_FROM;
// её проверяют дележ дня, расчёт прибыли, «Расчёт выплат» и сама отметка
// выхода (admin/actions → openBossShift не заводит смену на день раньше неё).
//
// Босс в полевом составе не числится и никогда не будет: за выход ему не платят
// ни донга, и котёл абонементов его не касается (см. staff → SHIFT_CREW_ROLES).
// Но катает он сам — и до сих пор его чек выпадал из дня ЦЕЛИКОМ: 15% с него не
// получал никто, включая второго инструктора, который в этот день реально
// работал. Записал начальник клиента на себя — и напарник остался без доли с
// этого занятия.
//
// Теперь начальник входит в дележ дня наравне со всеми, но только в тот день,
// когда он ФАКТИЧЕСКИ вышел, — то есть у него есть смена с opened_at. Её
// заводит сама «Запись клиента», когда босс ставит инструктором себя
// (admin/actions → openBossShift). Назначенная, но не открытая смена у него не
// считается вовсе: планировать смену боссу некому.
//
// Во все остальные дни всё как раньше: его чеки мимо ЗП, это прибыль школы.
// Обратная сторона, о которой знает David: в день выхода босса доля напарника
// уменьшается — база дня растёт на чеки начальника, но делится уже на двоих.
//
// ⚠️ Долю босса эта функция считает, но школа её НИКОМУ НЕ ВЫПЛАЧИВАЕТ: он не
// платит зарплату сам себе, и эти деньги просто остаются в кассе (решение
// David от 04.09.2026). Поэтому в «Расчёте выплат» строки начальника нет, а
// lib/finance складывает в расход только доли полевого состава. Смысл его доли
// ровно один — уменьшить долю напарника до честной половины дня.
export const BOSS_DAY_SHARE_FROM = "2026-09-01"; // раньше — старые правила

// Начальник → дни его выходов, ключом «день|точка» (dayAt).
function bossDaysFrom(
  shifts: ShiftRow[],
  bossIds: string[],
): Map<string, Set<string>> {
  const bosses = new Set(bossIds);
  const days = new Map<string, Set<string>>();
  for (const s of shifts) {
    if (s.date < BOSS_DAY_SHARE_FROM) continue;
    if (!s.opened_at || !bosses.has(s.instructor_id)) continue;
    const set = days.get(s.instructor_id) ?? new Set<string>();
    set.add(dayAt(s.date, rowLocation(s)));
    days.set(s.instructor_id, set);
  }
  return days;
}

// Дележ 15% по дням. Возвращаем карту «инструктор → его доля за период».
//
// База дня — чеки сессий инструкторов минус комиссии агентов по ним (агент
// забирает свои 300к сверху, инструктору с них ничего не идёт). Дальше:
//   • кто-то открыл смену → база × 15% делится поровну между открывшими,
//     даже если сессию оформил кто-то другой (в этом и смысл: работали вдвоём);
//   • никто не открылся, но смены назначены → делим между назначенными;
//   • смен нет → каждый получает 15% со своих чеков этого дня.
//
// bossIds — начальники (роль admin): они попадают в дележ только за дни своих
// открытых смен, см. блок выше.
//
// isSick — больничный (0069, lib/staff → sickChecker): назначенная, но не
// открытая смена больного в дележ не идёт. Открытую смену учитываем как есть:
// сам инструктор открыть её на больничном не может, а если время выхода руками
// поставил админ — значит, человек всё-таки работал.
//
// Две точки (0077): всё сказанное выше — про день ОДНОЙ точки. База дня
// Фукуока = чеки Фукуока, делят её открывшие смену на Фукуоке. location =
// посчитать только одну точку; null = обе, каждая своим дележом.
export async function getSessionShare(
  client: Supabase,
  range: StatsRange,
  crewIds: string[],
  bossIds: string[] = [],
  isSick: (id: string, day: string) => boolean = () => false,
  location: SchoolLocation | null = null,
  offCrm: (id: string, day: string) => boolean = () => false,
): Promise<Map<string, SessionShare>> {
  const [sessionsRes, shifts] = await Promise.all([
    client
      .from("sessions")
      .select(
        "date, location, amount, agent_commission, instructor_id, service:services(category, code)",
      )
      .gte("date", range.fromDay)
      .lt("date", range.toDay),
    loadShifts(client, range, location),
  ]);

  failIfReadError(sessionsRes.error, "не удалось прочитать занятия для расчёта зарплаты");
  const allowed = new Set(crewIds);
  const sessions = atLocation((sessionsRes.data ?? []) as unknown as SessionRow[], location);
  // Дни выходов босса считаем ДО базы дня: от них зависит, идут его чеки в
  // дележ или остаются прибылью школы.
  const bossDays = bossDaysFrom(shifts, bossIds);
  const worksThatDay = (id: string, key: string): boolean =>
    allowed.has(id) || Boolean(bossDays.get(id)?.has(key));

  // День точки → база (сессии тех, кто в этот день в составе) и вклад каждого.
  const dayBase = new Map<string, number>();
  const dayOwn = new Map<string, Map<string, number>>();
  for (const s of sessions) {
    const id = s.instructor_id;
    const key = dayAt(s.date, rowLocation(s));
    if (!id || !worksThatDay(id, key)) continue;
    // Тур в дележ дня не идёт: за него фикс тому, кто вёз (getTourPay), а
    // если вёз начальник — никому (lib/tours).
    if (isTour(s.service?.category)) continue;
    const net = Math.max(
      0,
      Number(s.amount ?? 0) - Number(s.agent_commission ?? 0),
    );
    if (net === 0) continue; // списание минут: чека нет, делить нечего
    dayBase.set(key, (dayBase.get(key) ?? 0) + net);
    let own = dayOwn.get(key);
    if (!own) {
      own = new Map();
      dayOwn.set(key, own);
    }
    own.set(id, (own.get(id) ?? 0) + net);
  }

  // День → кто фактически открыл смену и кому она просто назначена (дубли
  // гасим: у одного человека день = одна смена).
  const dayOpened = new Map<string, Set<string>>();
  const dayPlanned = new Map<string, Set<string>>();
  for (const s of shifts) {
    const key = dayAt(s.date, rowLocation(s));
    if (!worksThatDay(s.instructor_id, key)) continue;
    if (!s.opened_at && isSick(s.instructor_id, s.date)) continue;
    // ЗП вне CRM (0079): его чеки в базе дня, но делит её не он.
    if (offCrm(s.instructor_id, s.date)) continue;
    const target = s.opened_at ? dayOpened : dayPlanned;
    const set = target.get(key) ?? new Set<string>();
    set.add(s.instructor_id);
    target.set(key, set);
  }

  const result = new Map<string, SessionShare>();
  const share = (id: string): SessionShare => {
    let entry = result.get(id);
    if (!entry) {
      entry = {
        amount: 0,
        sharedDays: 0,
        ownDays: 0,
        byDay: new Map(),
        dayInfo: new Map(),
      };
      result.set(id, entry);
    }
    return entry;
  };

  // Наружу всё по дате: человек за день работает в одной точке, а если вдруг
  // в двух, его день складывается (база суммой, состав по большему дележу).
  const noteDay = (entry: SessionShare, date: string, base: number, crew: number) => {
    const prev = entry.dayInfo.get(date);
    entry.dayInfo.set(
      date,
      prev ? { base: prev.base + base, crew: Math.max(prev.crew, crew) } : { base, crew },
    );
  };
  for (const [key, base] of dayBase) {
    const date = key.slice(0, key.indexOf("|"));
    const rate = sessionRateOn(key.slice(key.indexOf("|") + 1) as SchoolLocation, date);
    const crew = dayCrew(dayOpened.get(key), dayPlanned.get(key));
    const pay = base * rate;
    if (crew) {
      const each = pay / crew.size;
      for (const id of crew) {
        const entry = share(id);
        entry.amount += each;
        entry.sharedDays += 1;
        entry.byDay.set(date, (entry.byDay.get(date) ?? 0) + each);
        noteDay(entry, date, base, crew.size);
      }
    } else {
      for (const [id, net] of dayOwn.get(key) ?? []) {
        // Смен нет, 15% со своих чеков: у человека вне CRM они остаются школе.
        if (offCrm(id, date)) continue;
        const entry = share(id);
        entry.amount += net * rate;
        entry.ownDays += 1;
        entry.byDay.set(date, (entry.byDay.get(date) ?? 0) + net * rate);
        noteDay(entry, date, net, 1);
      }
    }
  }

  return result;
}

export interface TourPayInfo {
  amount: number; // фикс за все выезды периода
  count: number; // сколько выездов
  byDay: Map<string, number>; // amount по дням — карточка раскладывает ЗП по неделям
}

// Фикс за туры (решение начальника от 06.10.2026, см. lib/tours): тот, кто
// ВЁЗ (instructor_id сессии-тура), получает за выезд 1 000 000 ₫ за экскурсию
// и 1 500 000 ₫ за сафари. Смена для этого не нужна: тур — отдельная работа.
// Платим только полевому составу (crewIds): тур начальника сотрудникам не
// даёт ничего, механику — тоже, у него оклад.
export async function getTourPay(
  client: Supabase,
  range: StatsRange,
  crewIds: string[],
  location: SchoolLocation | null = null,
  offCrm: (id: string, day: string) => boolean = () => false,
): Promise<Map<string, TourPayInfo>> {
  const { data, error } = await client
    .from("sessions")
    .select("date, location, instructor_id, service:services(category, code)")
    .gte("date", range.fromDay)
    .lt("date", range.toDay);
  failIfReadError(error, "не удалось прочитать туры для расчёта зарплаты");

  const allowed = new Set(crewIds);
  const result = new Map<string, TourPayInfo>();
  for (const s of atLocation(
    (data ?? []) as unknown as Omit<SessionRow, "amount" | "agent_commission">[],
    location,
  )) {
    const id = s.instructor_id;
    if (!id || !allowed.has(id) || !isTour(s.service?.category)) continue;
    if (offCrm(id, s.date)) continue; // ЗП вне CRM (0079)
    const pay = tourPayFor(s.service?.code);
    const entry = result.get(id) ?? { amount: 0, count: 0, byDay: new Map() };
    entry.amount += pay;
    entry.count += 1;
    entry.byDay.set(s.date, (entry.byDay.get(s.date) ?? 0) + pay);
    result.set(id, entry);
  }
  return result;
}

// ── ЗП СММщика (prompt 11, п.3; решение David от 12.08.2026) ─────────────────
//
// Считается не как у инструкторов: смен и занятий у него нет, есть фикс —
// 2 000 000 ₫ за неделю работы. Дробить неделю на дни по 285 714 ₫ David не
// захотел: такую цифру нельзя проверить в уме.
//
// ⚠️ Начисляем ПО СУББОТАМ (решение David от 17.08.2026). Раньше считались
// полные 7-дневки от точки отсчёта — неделя закрывалась в конце пятницы, и в
// саму субботу, когда деньги реально выдают, начисления за неё ещё не было:
// экран показывал «Переплата». По факту школа платит недельщикам каждую
// субботу, поэтому суббота = начисление. Не выдали в субботу — сумма спокойно
// висит в «осталось выдать» до следующей.
//
// Второе слагаемое, 1% с выручки, здесь НЕ считается вовсе: он уже живёт в
// lib/finance как доля CRM (CRM_RATE_STEPS) («СММ») и закрывается помесячно.
// Начислить его ещё раз значило бы задвоить расход школы.
//
// Ставка менялась — поэтому это ступени по дате, а не одно число. До 30.09.2026
// СММщиком был Рома, 2 000 000 ₫. С 01.10.2026 — Никита, 2 500 000 ₫ (решение
// David от 01.10.2026). Ставка берётся по СУББОТЕ ВЫПЛАТЫ: так прошлые недели
// Ромы остаются по 2 млн, и пересчёт истории в «Выплатах» не съезжает.
// Ступени по возрастанию даты; первая действует с начала времён.
export const SMM_WEEK_PAY_STEPS: readonly { from: string; pay: number }[] = [
  { from: "0000-01-01", pay: 2_000_000 },
  { from: "2026-10-01", pay: 2_500_000 },
];

// Ставка СММщика за неделю, которая выплачивается в эту субботу.
export function smmWeekPayOn(payday: string): number {
  let pay = SMM_WEEK_PAY_STEPS[0].pay;
  for (const step of SMM_WEEK_PAY_STEPS) if (payday >= step.from) pay = step.pay;
  return pay;
}

export const DEV_WEEK_PAY = 2_500_000; // ₫ за неделю работы разработчика (0044)

export interface WeeklyFixedPay {
  weeks: number; // сколько суббот-выплат пришло за период
  nextPayday: string; // ближайшая суббота, за которую ещё не начислено
  amount: number; // weeks × ставка
}

const SATURDAY = 6; // getUTCDay(): день выплаты недельщикам

// Ближайшая суббота, считая от указанного дня; сам день, если это суббота.
function saturdayFrom(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((SATURDAY - d.getUTCDay() + 7) % 7));
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

// Недельный фикс: сколько суббот прошло за период — столько и ставок. Правило
// David'а, одно на всех, у кого ставка недельная: СММщик (2 → 2,5 млн) и
// разработчик (2,5 млн).
//
// Границы периода включительно, приём и увольнение обрезают его с краёв (даты
// из 0036). Хвост в будущем тоже обрезается сегодняшним днём: период по
// умолчанию — текущая неделя пн–вс, и без обрезки её суббота начислялась бы
// уже в понедельник, за неотработанные дни.
export function getWeeklyFixedPay(
  // Число — одна ставка на все субботы; функция — ставка по дате субботы
  // (у СММщика она менялась, см. smmWeekPayOn).
  weekPay: number | ((payday: string) => number),
  fromDay: string,
  lastDay: string,
  member?: StaffMember,
): WeeklyFixedPay {
  const today = vnToday();
  const start =
    member?.hiredAt && member.hiredAt > fromDay ? member.hiredAt : fromDay;
  const hardEnd = member?.leftAt && member.leftAt < lastDay ? member.leftAt : lastDay;
  const end = hardEnd > today ? today : hardEnd;
  const first = saturdayFrom(start);
  const weeks = end < first ? 0 : Math.floor(daysBetween(first, end) / 7) + 1;
  const rateOn = typeof weekPay === "number" ? () => weekPay : weekPay;
  let amount = 0;
  for (let i = 0; i < weeks; i++) amount += rateOn(vnShiftDays(first, i * 7));
  return {
    weeks,
    // Суббота, следующая за последней учтённой: за неё начислим, когда придёт.
    nextPayday: vnShiftDays(first, weeks * 7),
    amount,
  };
}

export function getSmmFixedPay(
  fromDay: string,
  lastDay: string,
  member?: StaffMember,
): WeeklyFixedPay {
  return getWeeklyFixedPay(smmWeekPayOn, fromDay, lastDay, member);
}

// ── Месячный фикс: механик (решение David от 21.08.2026) ────────────────────
//
// Механик открывает смену как все, но за выход не получает ничего: у него
// оклад 10 000 000 ₫ в месяц. До сих пор ставки в системе не было вовсе — он
// появлялся в «Расчёте выплат», только если ему уже платили, и «сколько школа
// должна» приходилось держать в голове.
//
// Правило то же, что у недельщиков, только шаг месяц: начисляем за ЗАКРЫТЫЙ
// месяц. Пока месяц идёт, сумма висит напоминалкой у ника и в долг не попадает
// — школа не должна за неотработанные дни (та же логика, что с 1% СММщика).
//
// Неполный месяц (приняли или уволили в середине) считается пропорционально
// отработанным дням: полный оклад за три дня работы — это неправда, которую
// потом вычитают руками. Полный месяц всегда ровно ставка, без дробей.
export const MECHANIC_MONTH_PAY = 10_000_000; // ₫ в месяц

export interface MonthlyFixedPay {
  months: number; // закрытые месяцы, за которые начислено
  amount: number; // начислено за закрытые месяцы — это и есть долг
  current: number; // идущий месяц: напоминалка, в долг не идёт
  currentMonth: string | null; // первый день идущего месяца (для подписи)
  nextPayday: string; // когда идущий месяц закроется и станет долгом
}

function monthEndOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0); // «нулевое» число следующего месяца
  return d.toISOString().slice(0, 10);
}

function nextMonthStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 1);
  return d.toISOString().slice(0, 10);
}

export function getMonthlyFixedPay(
  monthPay: number,
  fromDay: string,
  lastDay: string,
  member?: StaffMember,
): MonthlyFixedPay {
  const today = vnToday();
  const start =
    member?.hiredAt && member.hiredAt > fromDay ? member.hiredAt : fromDay;
  const hardEnd = member?.leftAt && member.leftAt < lastDay ? member.leftAt : lastDay;
  // Хвост в будущем отрезаем: за ещё не наступившие дни не начисляем.
  const end = hardEnd > today ? today : hardEnd;

  let months = 0;
  let amount = 0;
  let current = 0;
  let currentMonth: string | null = null;

  let cursor = `${start.slice(0, 7)}-01`;
  while (cursor <= end) {
    const monthEnd = monthEndOf(cursor);
    const workedFrom = cursor > start ? cursor : start;
    const workedTo = monthEnd < end ? monthEnd : end;
    if (workedTo >= workedFrom) {
      const worked = daysBetween(workedFrom, workedTo) + 1;
      const inMonth = daysBetween(cursor, monthEnd) + 1;
      const share =
        worked === inMonth ? monthPay : Math.round((monthPay * worked) / inMonth);
      // Месяц (или его отработанная часть) уже позади — начисляем.
      if (workedTo < today) {
        months += 1;
        amount += share;
      } else {
        // Идущий месяц — сразу полный оклад, а не «сколько дней уже прошло»
        // (решение David от 01.10.2026: «у него просто фикс в месяц»). Делим
        // по дням, только если человек уходит в этом же месяце или пришёл в нём.
        const plannedTo =
          member?.leftAt && member.leftAt < monthEnd ? member.leftAt : monthEnd;
        const planned = daysBetween(workedFrom, plannedTo) + 1;
        const inMonth = daysBetween(cursor, monthEnd) + 1;
        current =
          planned >= inMonth ? monthPay : Math.round((monthPay * planned) / inMonth);
        currentMonth = cursor;
      }
    }
    cursor = nextMonthStart(cursor);
  }

  return {
    months,
    amount,
    current,
    currentMonth,
    nextPayday: currentMonth ? nextMonthStart(currentMonth) : nextMonthStart(end),
  };
}

export interface SubsShares {
  /** Котёл каждой точки отдельно (0077): у точки он свой. Сумма = pool. */
  poolByLocation: Map<SchoolLocation, number>;
  pool: number; // весь котёл периода: 15% с абонементов, которые делятся
  shares: Map<string, number>; // инструктор → его доля
  soldCount: Map<string, number>; // инструктор → сколько продал сам (справка)
  /**
   * Инструктор → СО СКОЛЬКИХ абонементов сложилась его доля (просьба
   * начальника от 25.08.2026). Это не то же самое, что soldCount: доля идёт с
   * КАЖДОГО абонемента, оплаченного в дни, когда человек был в деле, кто бы
   * его ни продал. Пока на экране стояла одна цифра «продал сам», выходило
   * непонятное: продал один, а денег пришло как за пять.
   */
  sharedCount: Map<string, number>;
  /** Инструктор → день оплаты абонемента → его доля. Сумма по дням = shares. */
  sharesByDay: Map<string, Map<string, number>>;
}

interface PoolSubRow {
  location?: SchoolLocation; // точка продажи (0077): чей это котёл
  price: number | null;
  agent_base_cut: number | null; // вычет агента перед процентами (0072)
  paid_at: string | null;
  sold_by: string | null;
}

// Котёл абонементов: 15% с КАЖДОГО абонемента, оплаченного в периоде, кто бы
// его ни продал (решение David от 06.10.2026). Раньше продажа босса (админ,
// dev) шла в котёл только с галочкой pool_share (0048), а без неё оставалась
// школе — галочку забывали, и сменщики недополучали долю. Теперь галочки нет:
// продал босс — 15% всё равно делят сменщики дня оплаты, а сам босс доли не
// получает (его нет в полевом составе). Колонка pool_share в базе осталась от
// старого правила и расчётом больше не читается.
//
// Дележ (правка от 08.08.2026, пачка №25). Раньше котёл складывался за весь
// период и делился поровну между всеми, кто числится инструктором СЕЙЧАС. Из-за
// этого:
//   • уволенный в середине недели получал долю с абонементов, оплаченных уже
//     после его ухода — а стоило его удалить, он терял и заслуженную часть;
//   • принятый в середине месяца, наоборот, получал долю за дни, когда его в
//     школе ещё не было.
// Теперь каждый абонемент делится отдельно — между теми, кто был в штате В ДЕНЬ
// ЕГО ОПЛАТЫ (lib/staff → worksOn). Живой пример: четверо, Михаила уволили 5-го.
// Абонемент, оплаченный до 5-го, делится на четверых (по 225 000 ₫), следующий —
// на троих (по 300 000 ₫). Ровно так, как просил начальник, и без ручных правок.
//
// staff — ВЕСЬ полевой состав, включая уволенных: их надо учитывать в расчётах
// за прошлые периоды. Кто в доле за конкретный день, решают даты.
//
// Исключение — те, у кого есть вторая работа и второй оклад (сейчас это
// СММщик, решение David от 21.08.2026). В штате он каждый день, но пляж — не
// его основная работа: долю котла он получает только за дни, когда РЕАЛЬНО
// открыл смену. Иначе доля инструкторов размывалась бы человеком, который в
// этот день сидел в офисе и уже получает за него недельный фикс.
//
// Две точки (0077, решение David от 14.12.2026): абонемент идёт в котёл
// ТОЙ точки, где его продали. Инструктор в доле котла своей точки (без точки
// = Нячанг, как и выплаты), «вторая работа» — за дни своих смен в этой точке.
// location = посчитать только одну точку; null = обе.
export async function getSubsShares(
  client: Supabase,
  range: StatsRange,
  staff: StaffMember[],
  location: SchoolLocation | null = null,
): Promise<SubsShares> {
  // Продления (0062) делятся в котёл так же, как проданный абонемент:
  // 15% сменщикам дня оплаты.
  const [allSubs, shifts] = await Promise.all([
    loadPaidSubscriptionMoney<PoolSubRow>(
      client,
      "location, price, agent_base_cut, paid_at, sold_by",
      range,
    ),
    loadShifts(client, range, location),
  ]);
  const data = atLocation(allSubs, location);

  // День точки → кто в этот день открыл там смену. Нужен только «второй
  // работе»: у инструктора выходной долю котла не отнимает, это его оклад.
  const openedByDay = new Map<string, Set<string>>();
  for (const sh of shifts) {
    if (!sh.opened_at) continue;
    const key = dayAt(sh.date, rowLocation(sh));
    const set = openedByDay.get(key) ?? new Set<string>();
    set.add(sh.instructor_id);
    openedByDay.set(key, set);
  }

  const byId = new Map(staff.map((m) => [m.id, m]));
  const shares = new Map<string, number>();
  const soldCount = new Map<string, number>();
  const sharedCount = new Map<string, number>();
  const sharesByDay = new Map<string, Map<string, number>>();
  const poolByLocation = new Map<SchoolLocation, number>();
  let pool = 0;
  const addPool = (where: SchoolLocation, cut: number) => {
    pool += cut;
    poolByLocation.set(where, (poolByLocation.get(where) ?? 0) + cut);
  };

  // Деньги и счётчик абонементов идут вместе: каждый раз, когда человеку падает
  // доля, ему же засчитывается ещё один абонемент в знаменатель объяснения.
  const add = (id: string, amount: number, day: string) => {
    shares.set(id, (shares.get(id) ?? 0) + amount);
    sharedCount.set(id, (sharedCount.get(id) ?? 0) + 1);
    const days = sharesByDay.get(id) ?? new Map<string, number>();
    days.set(day, (days.get(day) ?? 0) + amount);
    sharesByDay.set(id, days);
  };

  for (const raw of data) {
    const seller = raw.sold_by;
    if (!seller || !raw.paid_at) continue;
    // Продал полевой состав или босс — котёл в любом случае. Кто продал, важно
    // только для справки «сам продал» и для дня, когда делить не с кем.
    const fromCrew = byId.has(seller);

    // Справка «сам продал N штук» — про полевые продажи: в кабинете её видит
    // инструктор рядом со своей долей. Босса в этих списках нет.
    // Продление — не новый абонемент: в деньгах оно считается, в счётчике нет.
    if (fromCrew && !raw.extension) soldCount.set(seller, (soldCount.get(seller) ?? 0) + 1);
    // С абонемента агента 15% берутся с цены минус его вычет (0072) — та же
    // база, что у Marina и CRM (lib/finance → netSubsBase).
    // День оплаты по вьетнамскому времени: paid_at — timestamptz, а «в штате
    // 5-го» считается по местному календарю, а не по UTC.
    const day = vnDay(raw.paid_at);
    const where = rowLocation(raw);
    const cut =
      Math.max(0, Number(raw.price ?? 0) - Number(raw.agent_base_cut ?? 0)) *
      subsRateOn(where, day);
    if (cut <= 0) continue;

    const opened = openedByDay.get(dayAt(day, where));
    // Больной в этот день доли не получает: абонемент делят остальные
    // (решение David от 13.10.2026, 0069). Так же — тот, кто работает без доли
    // с абонементов (0070, с 20.10.2026 Руслан): ему только свои выходы.
    // Точка инструктора — та, где он числился В ДЕНЬ оплаты (0079): перевод
    // с 16-го не двигает котёл за дни до 16-го. ЗП вне CRM — без доли, и
    // котёл точки делят остальные (на Фукуоке с одним старшим он уходит школе).
    const crew = staffOn(staff, day).filter(
      (m) =>
        !onSickLeave(m, day) &&
        subsShareOn(m, day) &&
        crmPayOn(m, day) &&
        (m.role === "instructor"
          ? (locationOn(m, day) ?? "nhatrang") === where
          : Boolean(opened?.has(m.id))),
    );
    if (crew.length === 0) {
      // Делить не с кем. У полевой продажи такого быть не должно (продавец сам
      // был в штате в день оплаты), и если даты выставили криво — деньги не
      // растворяются, а остаются продавцу. А вот продажу босса в такой день
      // просто не делим: отдать её ему же значит записать боссу долю котла.
      // Продавцу без доли с абонементов (0070) её тоже не отдаём.
      const sellerMember = byId.get(seller);
      if (sellerMember && subsShareOn(sellerMember, day) && crmPayOn(sellerMember, day)) {
        addPool(where, cut);
        add(seller, cut, day);
      }
      continue;
    }
    addPool(where, cut);
    const each = cut / crew.length;
    for (const m of crew) add(m.id, each, day);
  }

  return { pool, poolByLocation, shares, soldCount, sharedCount, sharesByDay };
}
