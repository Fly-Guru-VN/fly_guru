import type { createClient } from "@/lib/supabase/server";
import type { AppRole } from "@/lib/auth";
import { vnToday } from "@/lib/dates";
import { failIfReadError } from "@/lib/dbError";
import { isSchoolLocation, type SchoolLocation } from "@/lib/locations";

// Штат школы во времени: кто когда пришёл и кто когда ушёл (миграция 0036).
//
// До этого «инструктор» был просто ролью: список людей с role = 'instructor'
// считался актуальным всегда. Уволить человека можно было только удалением
// строки — и вместе с ней из истории пропадало, кто провёл занятие и кому уже
// заплатили. Поэтому увольнение теперь дата, а не delete:
//
//   hired_at — первый рабочий день (пусто = «был всегда»),
//   left_at  — ПОСЛЕДНИЙ рабочий день (пусто = работает сейчас).
//
// Для денег обе границы включительно: «уволен 5 августа» = пятое он ещё
// отработал (см. worksOn), и ЗП с долями за этот день считаются как обычно.
// А вот из штата человек выходит В САМ этот день: пятого он уже не появится в
// списках и не войдёт в кабинет (см. isFired).
//
// Что от этого зависит:
//   • списки в формах (кто провёл, кто продал, кому ставить смену) — только
//     действующие: уволенного нельзя выбрать по ошибке;
//   • дележ котла абонементов — каждый абонемент делится между теми, кто был в
//     штате В ДЕНЬ ЕГО ОПЛАТЫ (см. lib/salary → getSubsShares);
//   • вход в кабинет — уволенному закрыт (lib/auth, login/actions).
// Что НЕ зависит: выходы и 15% с занятий. Они привязаны к фактическим сменам и
// сессиям, а их уволенный больше не заводит — история за отработанные дни
// считается ровно так же, как считалась.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export interface StaffMember {
  id: string;
  name: string;
  role: AppRole; // кем человек числится: от роли зависит формула ЗП
  hiredAt: string | null; // первый рабочий день, включительно
  leftAt: string | null; // последний рабочий день, включительно
  senior: boolean;
  // Больничные (0069). Нет поля = больничных не было: так проще собирать
  // StaffMember руками в тестах и на экранах, которым больничный не важен.
  sickLeaves?: SickLeave[];
  // С этого дня (включительно) без доли котла абонементов (0070). Нет поля или
  // null = обычные условия.
  noSubsShareFrom?: string | null;
  // Аватарка (users.photo_url, публичный бакет avatars). Нет поля = не нужна
  // экрану; null = фото не ставили.
  photoUrl?: string | null;
  // Точка сотрудника (0077). Нет поля или null = без точки (СММ, «обе
  // точки»). Нужна котлу абонементов: он делится по точке продажи.
  location?: SchoolLocation | null;
  // История точки (0079): с какого дня человек числился где. Нет поля или
  // пусто = всегда в location. По возрастанию from.
  locationHistory?: LocationSpan[];
  // С этого дня (включительно) ЗП не считается в CRM (0079): у человека своя
  // схема с владельцем. Нет поля или null = обычная ЗП.
  noCrmPayFrom?: string | null;
}

// Точка сотрудника с дня from (включительно); location null = обе точки.
export interface LocationSpan {
  from: string;
  location: SchoolLocation | null;
}

// Период больничного, обе границы включительно; to = null — болеет сейчас.
export interface SickLeave {
  id: string;
  from: string;
  to: string | null;
}

// Кто зарабатывает ПО-СМЕННОЙ формуле: 200 000 ₫ за выход по регламенту, доля
// 15% с занятий дня и доля котла абонементов (см. lib/salary).
//
// Раньше этим признаком была сама роль 'instructor', зашитая в пять расчётов.
// С 21.08.2026 (решение David) смену открывает ЛЮБОЙ сотрудник, и СММщик,
// вышедший на пляж вместо офиса, зарабатывает ровно как инструктор — руками
// такие дни в расчёт больше не вносим. Список здесь один на всю систему:
// добавится ещё одна «полевая» роль — правится одна строка.
//
// Кого тут намеренно нет:
//   • механик — у него фикс 10 млн в месяц (MECHANIC_MONTH_PAY), за смену он
//     не получает ничего, хотя открывает её так же;
//   • админ и разработчик — они боссы: их выход не оплачивается.
//     Занятия начальника с 04.09.2026 всё же делятся по дням (см. ниже), но
//     сюда его добавлять НЕЛЬЗЯ: 200 000 ₫ за выход и котёл абонементов ему не
//     положены, а этот список раздаёт именно их.
export const SHIFT_CREW_ROLES: AppRole[] = ["instructor", "smm"];

export function inShiftCrew(role: AppRole): boolean {
  return SHIFT_CREW_ROLES.includes(role);
}

// Кто делит 15% с занятий дня, НЕ будучи в полевом составе (решение David от
// 04.09.2026). Начальник иногда катает сам, и раньше его чек выпадал из дня
// целиком — 15% с него не получал никто, включая напарника, который в этот день
// работал. Теперь босс входит в дележ, но только за дни своих открытых смен и
// только этой одной долей: ни выхода, ни котла (см. lib/salary → getSessionShare).
//
// Разработчика здесь намеренно нет: David решил, что правило про начальника.
export const DAY_SHARE_BOSS_ROLES: AppRole[] = ["admin"];

// Работал ли человек в этот день. Обе границы включительно.
export function worksOn(m: StaffMember, day: string): boolean {
  if (m.hiredAt && day < m.hiredAt) return false;
  if (m.leftAt && day > m.leftAt) return false;
  return true;
}

// На больничном ли человек в этот день (решение David от 13.10.2026). В такой
// день ему не идёт доля котла абонементов, и он не попадает в дележ 15% по
// назначенным сменам (lib/salary). worksOn больничный НЕ трогает: человек
// по-прежнему в штате, просто этот день ему не оплачивается.
// Получает ли человек долю котла абонементов в этот день (0070, решение David
// от 20.10.2026: Руслана вернули без доли с абонементов, только свои выходы).
export function subsShareOn(
  m: Pick<StaffMember, "noSubsShareFrom">,
  day: string,
): boolean {
  return !m.noSubsShareFrom || day < m.noSubsShareFrom;
}

// Считается ли ЗП человека в CRM в этот день (0079, решение David от
// 15.12.2026). Вне CRM: его выходы, туры и котёл абонементов не начисляются,
// и 15% дня он не делит. Его чеки при этом остаются в базе дня: ту же базу
// делит обычный инструктор (lib/salary → getSessionShare).
export function crmPayOn(
  m: Pick<StaffMember, "noCrmPayFrom">,
  day: string,
): boolean {
  return !m.noCrmPayFrom || day < m.noCrmPayFrom;
}

// Проверка «ЗП вне CRM в этот день» по id, как sickChecker.
export function offCrmChecker(
  staff: StaffMember[],
): (id: string, day: string) => boolean {
  const byId = new Map(staff.map((m) => [m.id, m]));
  return (id, day) => {
    const m = byId.get(id);
    return m ? !crmPayOn(m, day) : false;
  };
}

// Где человек числился в этот день (0079): последняя запись истории с from <=
// day. Перевод «с 16 ноября на Фукуок» не трогает дни до 16-го. Без истории
// (или день раньше первой записи) — текущая точка.
export function locationOn(
  m: Pick<StaffMember, "location" | "locationHistory">,
  day: string,
): SchoolLocation | null {
  let found: SchoolLocation | null | undefined;
  for (const span of m.locationHistory ?? []) {
    if (span.from <= day) found = span.location;
  }
  return found === undefined ? (m.location ?? null) : found;
}

export function onSickLeave(m: Pick<StaffMember, "sickLeaves">, day: string): boolean {
  return Boolean(
    m.sickLeaves?.some((l) => day >= l.from && (l.to === null || day <= l.to)),
  );
}

// Открытый больничный (без даты конца) или null.
export function openSickLeave(m: Pick<StaffMember, "sickLeaves">): SickLeave | null {
  return m.sickLeaves?.find((l) => l.to === null) ?? null;
}

// Проверка «болеет ли в этот день» по id — для расчётов, которым на вход
// приходит список id, а не люди (lib/salary → getSessionShare).
export function sickChecker(
  staff: StaffMember[],
): (id: string, day: string) => boolean {
  const byId = new Map(staff.map((m) => [m.id, m]));
  return (id, day) => {
    const m = byId.get(id);
    return m ? onSickLeave(m, day) : false;
  };
}

// Уволен ли (по состоянию на сегодня). Дата увольнения может стоять в будущем —
// «последний день пятница»: до пятницы человек ещё в штате.
//
// Сегодняшнее число = уволен уже сейчас (19.08.2026). Раньше сравнение было
// строгим (today > leftAt), и увольнение сегодняшним днём не давало на экране
// ничего: человек оставался в работающих, в выпадашках и мог войти в кабинет —
// до завтра. Со стороны это читалось как сломанная кнопка «Уволить». На деньги
// правка не влияет: последний день оплачивается через worksOn, а он границу
// по-прежнему включает.
export function isFired(m: StaffMember, today: string = vnToday()): boolean {
  return Boolean(m.leftAt && today >= m.leftAt);
}

// Ещё не вышел на работу: приняли с завтрашнего числа.
export function notStarted(m: StaffMember, today: string = vnToday()): boolean {
  return Boolean(m.hiredAt && today < m.hiredAt);
}

// Весь список инструкторов, включая уволенных: он нужен расчётам за прошлые
// периоды (уволенному платят за отработанную неделю) и странице Настроек.
export async function loadInstructors(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, "instructor");
}

// СММщик считается тем же штатом: у него есть даты приёма и увольнения, он
// попадает в «Расчёт выплат» и получает отметки о выплате в той же таблице.
// Отличается только формула ЗП (фикс за неделю — см. lib/salary), а не список.
export async function loadSmm(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, "smm");
}

// Кого админ увольняет и принимает датами в «Настройках → Штат». СММщик здесь
// с 01.10.2026: Рому сменил Никита, и уволенному должен закрыться вход, а
// новому — начисляться фикс и 1% только с первого рабочего дня. Механик — с
// 02.10.2026 (уволили Сергея): его оклад и так считается по датам
// (getMonthlyFixedPay), не хватало только экрана. Админа и разработчика тут
// нет — это хозяева кабинета, а не штат.
export const EMPLOYMENT_ROLES: AppRole[] = ["instructor", "smm", "mechanic"];

// Сотрудник на экране «Настройки»: плюс признак, жив ли у него вход. После
// увольнения админ удаляет сам логин (Supabase Auth), а строка в users
// остаётся — см. deleteStaffLoginAction.
export interface Employee extends StaffMember {
  hasLogin: boolean;
  // Точка сотрудника (0077): null = видит обе.
  location: SchoolLocation | null;
  phone: string | null; // логин в кабинет (см. lib/staffAccount → loginLabel)
  email: string | null;
}

// Штат для экрана «Настройки»: инструкторы, СММщики и механик, включая
// уволенных.
export async function loadEmployees(client: Supabase): Promise<Employee[]> {
  const { data, error } = await client
    .from("users")
    .select(`id, name, role, senior, hired_at, left_at, no_subs_share_from, no_crm_pay_from, auth_id, phone, email, location, ${SICK_LEAVES_EMBED}, ${LOCATIONS_EMBED}`)
    .in("role", EMPLOYMENT_ROLES)
    .order("name");
  failIfReadError(error, "не удалось прочитать штат");

  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({
    ...toMember(r),
    hasLogin: Boolean(r.auth_id),
    location: isSchoolLocation(r.location) ? r.location : null,
    phone: (r.phone as string | null) ?? null,
    email: (r.email as string | null) ?? null,
  }));
}

// Механик и админ зарплату НЕ зарабатывают по формуле — им платят фиксом, о
// котором система знать не может. В расчёте долгов их поэтому нет, а вот в
// форме выплаты они нужны: иначе выдачу этих денег некуда записать, и она
// оседает только в ручных расходах (см. payroll → payees).
export async function loadMechanics(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, "mechanic");
}

export async function loadDevs(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, "dev");
}

export async function loadAdmins(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, "admin");
}

// Начальство, которое участвует в дележе 15% по дням своих выходов
// (DAY_SHARE_BOSS_ROLES). Отдельным именем, а не loadAdmins: расчёты ЗП должны
// читаться как «полевой состав + боссы дня», а не как «а зачем тут админы».
export async function loadDayShareBosses(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, DAY_SHARE_BOSS_ROLES);
}

// Полевой состав: все, кому ЗП считается по сменам (см. SHIFT_CREW_ROLES).
// Именно этот список получают расчёты ЗП вместо прежнего loadInstructors —
// «инструктор» перестал быть синонимом «тот, кому платят за выход».
export async function loadShiftCrew(client: Supabase): Promise<StaffMember[]> {
  return loadByRole(client, SHIFT_CREW_ROLES);
}

async function loadByRole(
  client: Supabase,
  role: AppRole | AppRole[],
): Promise<StaffMember[]> {
  const roles = Array.isArray(role) ? role : [role];
  const { data, error } = await client
    .from("users")
    .select(`id, name, role, senior, hired_at, left_at, no_subs_share_from, no_crm_pay_from, photo_url, location, ${SICK_LEAVES_EMBED}, ${LOCATIONS_EMBED}`)
    .in("role", roles)
    .order("name");

  // Пустой список штата — это не «никого нет», а поломка: без него не
  // посчитается ни ЗП, ни котёл абонементов, и экраны покажут нули как факт.
  failIfReadError(error, `не удалось прочитать список (${roles.join(", ")})`);

  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  return rows.map(toMember);
}

// Больничные приезжают вместе со штатом одним запросом: их читают те же
// расчёты, что и даты приёма-увольнения.
const SICK_LEAVES_EMBED = "sick_leaves(id, starts_on, ends_on)";
// История точек (0079): котёл абонементов делится по точке на день оплаты.
// Имя связи явное: у staff_locations две ссылки на users (user_id, created_by).
const LOCATIONS_EMBED = "staff_locations!staff_locations_user_id_fkey(location, from_day)";

function toMember(r: Record<string, unknown>): StaffMember {
  const leaves = (r.sick_leaves ?? []) as {
    id: string;
    starts_on: string;
    ends_on: string | null;
  }[];
  return {
    id: r.id as string,
    name: r.name as string,
    role: r.role as AppRole,
    hiredAt: (r.hired_at as string | null) ?? null,
    leftAt: (r.left_at as string | null) ?? null,
    senior: Boolean(r.senior),
    noSubsShareFrom: (r.no_subs_share_from as string | null) ?? null,
    photoUrl: (r.photo_url as string | null | undefined) ?? null,
    location: isSchoolLocation(r.location) ? r.location : null,
    noCrmPayFrom: (r.no_crm_pay_from as string | null | undefined) ?? null,
    locationHistory: ((r.staff_locations ?? []) as { location: unknown; from_day: string }[])
      .map((l) => ({
        from: l.from_day,
        location: isSchoolLocation(l.location) ? l.location : null,
      }))
      .sort((a, b) => (a.from < b.from ? -1 : 1)),
    sickLeaves: leaves
      .map((l) => ({ id: l.id, from: l.starts_on, to: l.ends_on }))
      .sort((a, b) => (a.from < b.from ? -1 : 1)),
  };
}

// Кто мог провести занятие или продать абонемент: инструкторы и хозяева
// админки (админ и разработчик). Список для выпадашек «кто откатал» / «кто
// продал» на трёх экранах — пусть он собирается в одном месте.
//
// Роль dev появилась в 0044 и в боевой базе есть (проверено 15.08.2026).
// Повтор запроса без неё убран: он прикрывал порядок «сначала код, потом
// миграция», а порядок теперь обратный.
//
// СММщик здесь с 21.08.2026: он выходит на смену и катает клиентов сам, а
// занятие, оформленное не на того, кто его провёл, ломает и его 15%, и дележ
// дня между сменщиками.
//
// Роль отдаём вместе с именем: по ней экраны абонементов понимают, полевой это
// продавец или босс. У полевого 15% уходят в котёл сами, боссу нужна галочка
// «в общий котёл» (0048) — без роли выбирать, показывать её или нет, не из чего.
export async function loadSessionStaff(
  client: Supabase,
): Promise<{ id: string; name: string; role: AppRole }[]> {
  const { data, error } = await client
    .from("users")
    .select("id, name, role")
    .in("role", ["instructor", "smm", "admin", "dev"])
    .order("name");

  // Пустой список = «записать клиента не на кого». Такое лучше увидеть.
  failIfReadError(error, "не удалось прочитать, кто проводит занятия");
  return (data ?? []) as { id: string; name: string; role: AppRole }[];
}

// Действующие на сегодня — для выпадающих списков в формах.
export function activeStaff(
  staff: StaffMember[],
  today: string = vnToday(),
): StaffMember[] {
  return staff.filter((m) => !isFired(m, today) && !notStarted(m, today));
}

// Кто был в штате в конкретный день — для дележа денег этого дня.
export function staffOn(staff: StaffMember[], day: string): StaffMember[] {
  return staff.filter((m) => worksOn(m, day));
}

// Подпись трудового периода для админских экранов: «уволен 5 авг», «с 12 авг».
export function employmentLabel(
  m: StaffMember,
  today: string = vnToday(),
): string | null {
  const d = (day: string) =>
    new Date(`${day}T00:00:00`).toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "short",
    });
  if (isFired(m, today)) return `уволен ${d(m.leftAt!)}`;
  if (m.leftAt) return `последний день ${d(m.leftAt)}`;
  if (notStarted(m, today)) return `выходит ${d(m.hiredAt!)}`;
  if (m.hiredAt) return `с ${d(m.hiredAt)}`;
  return null;
}

// Работал ли человек хоть один день внутри периода. Нужно «Расчёту выплат»:
// уволенный в среду должен остаться в списке за эту неделю (ему платят
// напоследок), но исчезнуть из следующей.
export function employedDuring(
  m: StaffMember,
  fromDay: string,
  lastDay: string,
): boolean {
  if (m.leftAt && m.leftAt < fromDay) return false;
  if (m.hiredAt && m.hiredAt > lastDay) return false;
  return true;
}

// Какую часть периода человек отработал: период, обрезанный датами приёма и
// увольнения (обе границы включительно), или null — в этот период он не
// работал вовсе. Нужна 1% СММщика: он положен только с выручки тех дней, когда
// человек был в штате (решение David от 01.10.2026 при смене Ромы на Никиту).
export function employedSpan(
  m: Pick<StaffMember, "hiredAt" | "leftAt">,
  fromDay: string,
  lastDay: string,
): { fromDay: string; lastDay: string } | null {
  const from = m.hiredAt && m.hiredAt > fromDay ? m.hiredAt : fromDay;
  const last = m.leftAt && m.leftAt < lastDay ? m.leftAt : lastDay;
  return from > last ? null : { fromDay: from, lastDay: last };
}

// Кого прятать из выпадающих списков «кто провёл / кто продал / кому ставить
// смену»: уволенные и ещё не вышедшие. Отдельной функцией, а не фильтром внутри
// каждого запроса, потому что списки везде собираются по-разному: где-то роли
// instructor+admin, где-то ещё и механик. Дешевле один маленький запрос по
// маленькой таблице.
export async function hiddenStaffIds(
  client: Supabase,
  today: string = vnToday(),
): Promise<Set<string>> {
  const staff = await loadShiftCrew(client);
  return new Set(
    staff.filter((m) => isFired(m, today) || notStarted(m, today)).map((m) => m.id),
  );
}
