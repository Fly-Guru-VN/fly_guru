import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEV_WEEK_PAY,
  getMonthlyFixedPay,
  MECHANIC_MONTH_PAY,
  shiftPayOn,
  smmWeekPayOn,
  getSessionShare,
  getShiftPay,
  getSmmFixedPay,
  getSubsShares,
  getWeeklyFixedPay,
  shiftPayStatus,
} from "@/lib/salary";
import { vnPeriod, vnToday } from "@/lib/dates";
import { sickChecker, type StaffMember } from "@/lib/staff";

// Тесты денежных формул. Запуск: npm test
//
// Здесь проверяются ровно те правила, о которых договаривались с начальником и
// которые нельзя проверить глазами по экрану: дележ 15% между сменщиками,
// котёл абонементов по дню оплаты, регламент выхода и недельный фикс. Ошибка в
// любом из них — это недоплата живому человеку, которую замечают через неделю.
//
// База не нужна: функции читают её через переданный клиент, поэтому вместо
// Supabase подсовываем заглушку. Фильтры (.gte/.lt) она игнорирует — строки в
// каждом тесте и так только те, что попадают в период.

type Rows = Record<string, Record<string, unknown>[]>;

function fakeDb(tables: Rows) {
  const chain = (rows: Record<string, unknown>[]) => {
    const self: Record<string, unknown> = {};
    for (const method of ["select", "eq", "not", "gte", "lt", "lte", "in", "order"]) {
      self[method] = () => self;
    }
    self.then = (resolve: (v: unknown) => unknown) =>
      resolve({ data: rows, error: null });
    return self;
  };
  // Форму клиента Supabase здесь не воспроизвести целиком — берём то, чем
  // формулы действительно пользуются.
  return { from: (table: string) => chain(tables[table] ?? []) } as never;
}

const staff = (
  id: string,
  extra: Partial<StaffMember> = {},
): StaffMember => ({
  id,
  name: id,
  role: "instructor",
  hiredAt: null,
  leftAt: null,
  senior: false,
  ...extra,
});

// Время в Нячанге (UTC+7) — пишем со смещением, чтобы тест не зависел от того,
// в каком поясе живёт машина.
const vn = (day: string, time: string) => `${day}T${time}:00+07:00`;

// ── Регламент выхода: 200 000 ₫ платим, только если открыл до 9:00 и закрыл
//    после 18:00 ──────────────────────────────────────────────────────────────

test("выход по регламенту зачтён", () => {
  assert.equal(
    shiftPayStatus(vn("2026-08-10", "08:30"), vn("2026-08-10", "18:30"), false),
    "paid",
  );
});

test("открыл после 9:00 — выход не зачтён", () => {
  assert.equal(
    shiftPayStatus(vn("2026-08-10", "09:15"), vn("2026-08-10", "18:30"), false),
    "lateOpen",
  );
});

test("закрыл до 18:00 — выход не зачтён", () => {
  assert.equal(
    shiftPayStatus(vn("2026-08-10", "08:00"), vn("2026-08-10", "17:30"), false),
    "earlyClose",
  );
});

test("смена не закрыта — платить не за что", () => {
  assert.equal(shiftPayStatus(vn("2026-08-10", "08:00"), null, false), "notClosed");
});

test("снятая админом премия перебивает идеальную смену", () => {
  assert.equal(
    shiftPayStatus(vn("2026-08-10", "08:00"), vn("2026-08-10", "19:00"), true),
    "cancelled",
  );
});

// ── Недельный фикс СММщика и разработчика: одна ставка за каждую субботу ─────
//
// Даты подобраны по августу 2026: субботы — 1, 8, 15, 22, 29 августа.

test("1—14 августа: две субботы — два фикса", () => {
  const pay = getSmmFixedPay("2026-08-01", "2026-08-14");
  assert.deepEqual(pay, {
    weeks: 2,
    nextPayday: "2026-08-15",
    amount: 2 * 2_000_000,
  });
});

test("день выплаты считается сразу: 15 августа — уже третий фикс", () => {
  const pay = getSmmFixedPay("2026-08-01", "2026-08-15");
  assert.deepEqual(pay, {
    weeks: 3,
    nextPayday: "2026-08-22",
    amount: 3 * 2_000_000,
  });
});

test("период без субботы фикса не даёт", () => {
  const pay = getSmmFixedPay("2026-08-16", "2026-08-21");
  assert.deepEqual(pay, {
    weeks: 0,
    nextPayday: "2026-08-22",
    amount: 0,
  });
});

test("уволенный не получает фикс за субботы после увольнения", () => {
  // Последний рабочий день — 7 августа: успела пройти только суббота 1-го.
  const pay = getWeeklyFixedPay(
    DEV_WEEK_PAY,
    "2026-08-01",
    "2026-08-16",
    staff("dev", { leftAt: "2026-08-07" }),
  );
  assert.deepEqual(pay, {
    weeks: 1,
    nextPayday: "2026-08-08",
    amount: DEV_WEEK_PAY,
  });
});

test("принятый в среду получает полный фикс в первую же субботу", () => {
  const pay = getWeeklyFixedPay(
    DEV_WEEK_PAY,
    "2026-08-01",
    "2026-08-16",
    staff("dev", { hiredAt: "2026-08-12" }),
  );
  assert.deepEqual(pay, {
    weeks: 1,
    nextPayday: "2026-08-22",
    amount: DEV_WEEK_PAY,
  });
});

test("ставка СММщика по субботе выплаты: Рома 2 млн, с 1 октября Никита 2,5 млн", () => {
  assert.equal(smmWeekPayOn("2026-08-01"), 2_000_000);
  assert.equal(smmWeekPayOn("2026-09-26"), 2_000_000);
  assert.equal(smmWeekPayOn("2026-09-30"), 2_000_000);
  assert.equal(smmWeekPayOn("2026-10-01"), 2_500_000);
  assert.equal(smmWeekPayOn("2026-10-03"), 2_500_000);
});

test("Рома уволен 24 сентября: за сентябрь три субботы по 2 млн", () => {
  // Субботы сентября — 5, 12, 19, 26. Двадцать шестое уже после ухода.
  const pay = getSmmFixedPay(
    "2026-09-01",
    "2026-09-30",
    staff("roma", { role: "smm", leftAt: "2026-09-24" }),
  );
  assert.deepEqual(pay, {
    weeks: 3,
    nextPayday: "2026-09-26",
    amount: 3 * 2_000_000,
  });
});

test("ставка-функция считается по каждой субботе отдельно", () => {
  // Субботы августа: 1, 8, 15, 22, 29. С 15-го ставка выше.
  const pay = getWeeklyFixedPay(
    (payday) => (payday >= "2026-08-15" ? 300 : 100),
    "2026-08-01",
    "2026-08-31",
  );
  assert.deepEqual(pay, {
    weeks: 5,
    nextPayday: "2026-09-05",
    amount: 100 + 100 + 300 + 300 + 300,
  });
});

// ── Дележ 15% с занятий дня ──────────────────────────────────────────────────

test("15% дня делятся между открывшими смену, а не между теми, кто записал", async () => {
  const db = fakeDb({
    sessions: [
      { date: "2026-08-10", amount: 1_000_000, agent_commission: 0, instructor_id: "a" },
    ],
    shifts: [
      { date: "2026-08-10", instructor_id: "a", opened_at: vn("2026-08-10", "08:00"), closed_at: null },
      { date: "2026-08-10", instructor_id: "b", opened_at: vn("2026-08-10", "08:00"), closed_at: null },
    ],
  });

  const share = await getSessionShare(db, vnPeriod("2026-08-10", "2026-08-10"), ["a", "b"]);
  // 1 000 000 × 15% = 150 000 на двоих.
  assert.equal(share.get("a")?.amount, 75_000);
  assert.equal(share.get("b")?.amount, 75_000);
  assert.equal(share.get("a")?.sharedDays, 1);
});

test("назначенная смена больного в дележ 15% не идёт", async () => {
  // Смену 10-го никто не открыл, делят назначенные. «b» на больничном —
  // всё уходит «a».
  const crew = [
    staff("a"),
    staff("b", { sickLeaves: [{ id: "l1", from: "2026-08-09", to: null }] }),
  ];
  const db = fakeDb({
    sessions: [
      { date: "2026-08-10", amount: 1_000_000, agent_commission: 0, instructor_id: "a" },
    ],
    shifts: [
      { date: "2026-08-10", instructor_id: "a", opened_at: null, closed_at: null },
      { date: "2026-08-10", instructor_id: "b", opened_at: null, closed_at: null },
    ],
  });

  const share = await getSessionShare(
    db,
    vnPeriod("2026-08-10", "2026-08-10"),
    ["a", "b"],
    [],
    sickChecker(crew),
  );
  assert.equal(share.get("a")?.amount, 150_000);
  assert.equal(share.get("b"), undefined);
});

test("в день без смен каждый берёт 15% со своих чеков", async () => {
  const db = fakeDb({
    sessions: [
      { date: "2026-08-10", amount: 1_000_000, agent_commission: 0, instructor_id: "a" },
      { date: "2026-08-10", amount: 2_000_000, agent_commission: 0, instructor_id: "b" },
    ],
    shifts: [],
  });

  const share = await getSessionShare(db, vnPeriod("2026-08-10", "2026-08-10"), ["a", "b"]);
  assert.equal(share.get("a")?.amount, 150_000);
  assert.equal(share.get("b")?.amount, 300_000);
  assert.equal(share.get("a")?.ownDays, 1);
});

test("комиссия агента вычитается до дележа — с неё инструктору не идёт ничего", async () => {
  const db = fakeDb({
    sessions: [
      { date: "2026-08-10", amount: 1_000_000, agent_commission: 300_000, instructor_id: "a" },
    ],
    shifts: [],
  });

  const share = await getSessionShare(db, vnPeriod("2026-08-10", "2026-08-10"), ["a"]);
  assert.equal(share.get("a")?.amount, 105_000); // 700 000 × 15%
});

// ── Начальник на пляже (решение David от 04.09.2026) ─────────────────────────
//
// Босс не в полевом составе: 200 000 ₫ за выход и котёл абонементов ему не
// положены. Но в день, когда он сам вышел и катал, он делит 15% наравне со
// сменщиками — и его чеки идут в базу этого дня. Правило действует с
// BOSS_DAY_SHARE_FROM (1 сентября 2026) и назад не смотрит.

test("в день выхода начальника его чеки идут в базу и делятся с напарником", async () => {
  const db = fakeDb({
    sessions: [
      { date: "2026-09-10", amount: 6_000_000, agent_commission: 0, instructor_id: "a" },
      { date: "2026-09-10", amount: 2_000_000, agent_commission: 0, instructor_id: "boss" },
    ],
    shifts: [
      { date: "2026-09-10", instructor_id: "a", opened_at: vn("2026-09-10", "08:00"), closed_at: null },
      { date: "2026-09-10", instructor_id: "boss", opened_at: vn("2026-09-10", "12:00"), closed_at: vn("2026-09-10", "12:00") },
    ],
  });

  const share = await getSessionShare(
    db,
    vnPeriod("2026-09-10", "2026-09-10"),
    ["a"],
    ["boss"],
  );
  // База дня 8 000 000 (чек босса тоже в ней), 15% = 1 200 000 на двоих.
  assert.equal(share.get("a")?.amount, 600_000);
  assert.equal(share.get("boss")?.amount, 600_000);
});

test("живой день 2 сентября: Дмитрий и начальник делят день пополам", async () => {
  // Настоящие строки из базы. Начальник (Денис) откатал пять тандемов на
  // 3 000 000, Дмитрий — три занятия на 4 000 000, оба открыли смену. Механик
  // тоже открыл смену, но в дележе он не участвует никогда.
  const db = fakeDb({
    sessions: [
      { date: "2026-09-02", amount: 500_000, agent_commission: 0, instructor_id: "boss" },
      { date: "2026-09-02", amount: 1_000_000, agent_commission: 0, instructor_id: "boss" },
      { date: "2026-09-02", amount: 500_000, agent_commission: 0, instructor_id: "boss" },
      { date: "2026-09-02", amount: 500_000, agent_commission: 0, instructor_id: "boss" },
      { date: "2026-09-02", amount: 500_000, agent_commission: 0, instructor_id: "boss" },
      { date: "2026-09-02", amount: 500_000, agent_commission: 0, instructor_id: "dmitry" },
      { date: "2026-09-02", amount: 1_500_000, agent_commission: 0, instructor_id: "dmitry" },
      { date: "2026-09-02", amount: 2_000_000, agent_commission: 0, instructor_id: "dmitry" },
    ],
    shifts: [
      { date: "2026-09-02", instructor_id: "dmitry", opened_at: vn("2026-09-02", "07:46"), closed_at: vn("2026-09-02", "18:03") },
      { date: "2026-09-02", instructor_id: "boss", opened_at: vn("2026-09-02", "08:56"), closed_at: vn("2026-09-02", "18:56") },
      { date: "2026-09-02", instructor_id: "mechanic", opened_at: vn("2026-09-02", "08:01"), closed_at: null },
    ],
  });

  const share = await getSessionShare(
    db,
    vnPeriod("2026-09-02", "2026-09-02"),
    ["dmitry"],
    ["boss"],
  );
  // База 7 000 000, 15% = 1 050 000, пополам. Доля начальника считается, но
  // никому не выплачивается — она остаётся в кассе.
  assert.equal(share.get("dmitry")?.amount, 525_000);
  assert.equal(share.get("boss")?.amount, 525_000);
  assert.equal(share.get("mechanic"), undefined);
});

test("до 1 сентября правило не работает: август считается по-старому", async () => {
  // Тот же расклад, что и выше, но в августе. Смена у босса открыта — и всё
  // равно его чек мимо ЗП, а инструктор берёт свои 15% со своей выручки.
  const db = fakeDb({
    sessions: [
      { date: "2026-08-31", amount: 6_000_000, agent_commission: 0, instructor_id: "a" },
      { date: "2026-08-31", amount: 2_000_000, agent_commission: 0, instructor_id: "boss" },
    ],
    shifts: [
      { date: "2026-08-31", instructor_id: "a", opened_at: vn("2026-08-31", "08:00"), closed_at: null },
      { date: "2026-08-31", instructor_id: "boss", opened_at: vn("2026-08-31", "12:00"), closed_at: vn("2026-08-31", "12:00") },
    ],
  });

  const share = await getSessionShare(
    db,
    vnPeriod("2026-08-31", "2026-08-31"),
    ["a"],
    ["boss"],
  );
  assert.equal(share.get("a")?.amount, 900_000); // 6 000 000 × 15%, всё ему
  assert.equal(share.get("boss"), undefined);
});

test("без своей открытой смены начальник в дележ не входит вовсе", async () => {
  const db = fakeDb({
    sessions: [
      { date: "2026-09-10", amount: 6_000_000, agent_commission: 0, instructor_id: "a" },
      { date: "2026-09-10", amount: 2_000_000, agent_commission: 0, instructor_id: "boss" },
    ],
    shifts: [
      { date: "2026-09-10", instructor_id: "a", opened_at: vn("2026-09-10", "08:00"), closed_at: null },
      // Смена боссу назначена, но не открыта — он не выходил.
      { date: "2026-09-10", instructor_id: "boss", opened_at: null, closed_at: null },
    ],
  });

  const share = await getSessionShare(
    db,
    vnPeriod("2026-09-10", "2026-09-10"),
    ["a"],
    ["boss"],
  );
  // Чек босса мимо ЗП: база дня прежние 6 000 000, всё уходит инструктору.
  assert.equal(share.get("a")?.amount, 900_000);
  assert.equal(share.get("boss"), undefined);
});

test("в день без смен чек начальника не даёт 15% никому", async () => {
  const db = fakeDb({
    sessions: [
      { date: "2026-09-10", amount: 1_000_000, agent_commission: 0, instructor_id: "a" },
      { date: "2026-09-10", amount: 2_000_000, agent_commission: 0, instructor_id: "boss" },
    ],
    shifts: [],
  });

  const share = await getSessionShare(
    db,
    vnPeriod("2026-09-10", "2026-09-10"),
    ["a"],
    ["boss"],
  );
  assert.equal(share.get("a")?.amount, 150_000);
  assert.equal(share.get("boss"), undefined);
});

test("выход начальника не оплачивается: 200 000 ₫ ему не начисляются", async () => {
  const db = fakeDb({
    shifts: [
      {
        date: "2026-09-10",
        instructor_id: "boss",
        opened_at: vn("2026-09-10", "08:00"),
        closed_at: vn("2026-09-10", "18:30"),
      },
    ],
  });

  // Босса нет в crewIds getShiftPay — и не будет: за выход школа ему не платит.
  const pay = await getShiftPay(db, vnPeriod("2026-09-10", "2026-09-10"), ["a"]);
  assert.equal(pay.get("boss"), undefined);
});

// ── Котёл абонементов: каждый делится между теми, кто был в штате в ДЕНЬ
//    ЕГО ОПЛАТЫ ────────────────────────────────────────────────────────────────

test("абонемент делится по составу штата на день оплаты", async () => {
  // Живой пример из правил: четверо, Михаила уволили 5-го (5-е он отработал).
  const crew = [
    staff("misha", { leftAt: "2026-08-05" }),
    staff("a"),
    staff("b"),
    staff("c"),
  ];
  const db = fakeDb({
    subscriptions: [
      { price: 6_000_000, paid_at: "2026-08-04T03:00:00Z", sold_by: "a" }, // 4-е, четверо
      { price: 6_000_000, paid_at: "2026-08-06T03:00:00Z", sold_by: "a" }, // 6-е, трое
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), crew);
  // 15% с каждого абонемента = 900 000: сперва на четверых, потом на троих.
  assert.equal(shares.pool, 1_800_000);
  assert.equal(shares.shares.get("misha"), 225_000);
  assert.equal(shares.shares.get("b"), 225_000 + 300_000);
  assert.equal(shares.soldCount.get("a"), 2);
  // «Со скольких абонементов посчиталась доля» — не то же самое, что «продал
  // сам»: Михаил не продал ни одного, но за 4-е число доля ему причитается,
  // а за 6-е (уже уволен) — нет. У «a» обе цифры по два, но по разным причинам.
  assert.equal(shares.sharedCount.get("misha"), 1);
  assert.equal(shares.sharedCount.get("b"), 2);
  assert.equal(shares.sharedCount.get("a"), 2);
});

test("больному абонемент не делится — его долю делят остальные", async () => {
  // Решение David от 13.10.2026: «b» заболел 5-го, больничный ещё открыт.
  // Абонемент 4-го делится на троих, 6-го — на двоих: больной в штате, но
  // доли с абонементов, оплаченных в дни болезни, не получает.
  const crew = [
    staff("a"),
    staff("b", { sickLeaves: [{ id: "l1", from: "2026-08-05", to: null }] }),
    staff("c"),
  ];
  const db = fakeDb({
    subscriptions: [
      { price: 6_000_000, paid_at: "2026-08-04T03:00:00Z", sold_by: "a" },
      { price: 6_000_000, paid_at: "2026-08-06T03:00:00Z", sold_by: "a" },
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), crew);
  assert.equal(shares.pool, 1_800_000); // деньги не пропадают
  assert.equal(shares.shares.get("b"), 300_000); // только за 4-е
  assert.equal(shares.shares.get("c"), 300_000 + 450_000);
  assert.equal(shares.sharedCount.get("b"), 1);
});

test("закрытый больничный: после выхода доля снова идёт", async () => {
  // Болел 5–6-го, вышел 7-го.
  const crew = [
    staff("a"),
    staff("b", { sickLeaves: [{ id: "l1", from: "2026-08-05", to: "2026-08-06" }] }),
  ];
  const db = fakeDb({
    subscriptions: [
      { price: 6_000_000, paid_at: "2026-08-06T03:00:00Z", sold_by: "a" },
      { price: 6_000_000, paid_at: "2026-08-07T03:00:00Z", sold_by: "a" },
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), crew);
  assert.equal(shares.shares.get("a"), 900_000 + 450_000);
  assert.equal(shares.shares.get("b"), 450_000); // только за 7-е
});

test("без доли с абонементов: с даты условий абонемент делят остальные", async () => {
  // Решение David от 20.10.2026 (0070): Руслана вернули без доли котла, ему
  // только свои выходы. До даты новых условий доля остаётся — выплаченные
  // недели задним числом не пересчитываются.
  const crew = [staff("a"), staff("r", { noSubsShareFrom: "2026-08-05" })];
  const db = fakeDb({
    subscriptions: [
      { price: 6_000_000, paid_at: "2026-08-04T03:00:00Z", sold_by: "a" },
      { price: 6_000_000, paid_at: "2026-08-06T03:00:00Z", sold_by: "r" },
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), crew);
  assert.equal(shares.pool, 1_800_000);
  assert.equal(shares.shares.get("r"), 450_000); // только за 4-е
  assert.equal(shares.shares.get("a"), 450_000 + 900_000);
  assert.equal(shares.soldCount.get("r"), 1); // «продал сам» считается как прежде
});

test("без доли с абонементов: в день, когда делить не с кем, продавцу не идёт", async () => {
  const crew = [staff("r", { noSubsShareFrom: "2026-08-01" })];
  const db = fakeDb({
    subscriptions: [
      { price: 6_000_000, paid_at: "2026-08-06T03:00:00Z", sold_by: "r" },
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), crew);
  assert.equal(shares.pool, 0);
  assert.equal(shares.shares.get("r"), undefined);
});

test("абонемент, проданный админом, делят инструкторы и без галочки", async () => {
  // С 06.10.2026 в котёл идёт любой оплаченный абонемент: делится он как
  // инструкторский — между теми, кто был в штате в день ОПЛАТЫ, а сам босс
  // доли не получает. Старый флаг pool_share расчёт больше не читает.
  const db = fakeDb({
    subscriptions: [
      {
        price: 6_000_000,
        paid_at: "2026-08-04T03:00:00Z",
        sold_by: "boss",
        pool_share: false,
      },
    ],
  });

  const crew = [staff("a"), staff("b")];
  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), crew);
  assert.equal(shares.pool, 900_000); // 6 000 000 × 15%
  assert.equal(shares.shares.get("a"), 450_000);
  assert.equal(shares.shares.get("b"), 450_000);
  assert.equal(shares.shares.get("boss"), undefined);
  // Справка «сам продал N штук» — только про полевые продажи.
  assert.equal(shares.soldCount.size, 0);
  // А вот в дележе абонемент участвовал: обоим он засчитывается в объяснение
  // суммы, хотя своими руками они ничего не продавали.
  assert.equal(shares.sharedCount.get("a"), 1);
  assert.equal(shares.sharedCount.get("b"), 1);
  assert.equal(shares.sharedCount.get("boss"), undefined);
});

test("абонемент босса в день, когда в штате никого, не делится", async () => {
  // Делить не с кем — деньги остаются школе, а не уходят боссу долей котла.
  const db = fakeDb({
    subscriptions: [
      { price: 5_000_000, paid_at: "2026-08-04T03:00:00Z", sold_by: "boss" },
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-01", "2026-08-10"), [
    staff("a", { leftAt: "2026-08-01" }),
  ]);
  assert.equal(shares.pool, 0);
  assert.equal(shares.shares.size, 0);
});

// ── Выходы: 200 000 ₫ за каждый зачтённый ────────────────────────────────────

test("зачтённый выход стоит 200 000, будущая смена — ещё не выход", async () => {
  const db = fakeDb({
    shifts: [
      {
        date: "2026-08-10",
        instructor_id: "a",
        opened_at: vn("2026-08-10", "08:00"),
        closed_at: vn("2026-08-10", "18:30"),
        bonus_cancelled: false,
      },
      // Смена из графика, до которой ещё не дошло: не «нарушение», а просто
      // не наступивший день.
      { date: "2099-01-01", instructor_id: "a", opened_at: null, closed_at: null },
    ],
  });

  const pay = await getShiftPay(db, vnPeriod("2026-08-10", "2099-01-01"), ["a"]);
  assert.equal(pay.get("a")?.amount, 200_000);
  assert.equal(pay.get("a")?.paidCount, 1);
  assert.equal(pay.get("a")?.unpaidCount, 0);
  assert.equal(pay.get("a")?.plannedCount, 1);
});

// ── Ставка за выход с 29.12.2026: 300 000 ₫, прошлое не пересчитывается ─────

test("ставка выхода: до 28.12.2026 — 200 000, с 29.12.2026 — 300 000", () => {
  assert.equal(shiftPayOn("2026-08-10"), 200_000);
  assert.equal(shiftPayOn("2026-12-01"), 200_000);
  assert.equal(shiftPayOn("2026-12-28"), 200_000);
  assert.equal(shiftPayOn("2026-12-29"), 300_000);
  assert.equal(shiftPayOn("2027-03-01"), 300_000);
});

test("неделя на стыке ставок: каждый выход по ставке своего дня", async () => {
  const shift = (date: string) => ({
    date,
    instructor_id: "a",
    opened_at: vn(date, "08:00"),
    closed_at: vn(date, "18:30"),
    bonus_cancelled: false,
  });
  const db = fakeDb({
    shifts: [shift("2026-12-27"), shift("2026-12-28"), shift("2026-12-29"), shift("2026-12-30")],
  });

  const pay = await getShiftPay(db, vnPeriod("2026-12-26", "2027-01-01"), ["a"]);
  const a = pay.get("a");
  assert.equal(a?.paidCount, 4);
  assert.equal(a?.amount, 2 * 200_000 + 2 * 300_000);
  assert.equal(a?.byDay.get("2026-12-28"), 200_000);
  assert.equal(a?.byDay.get("2026-12-29"), 300_000);
});

test("будущие смены графика оцениваются по ставке своего дня", async () => {
  const db = fakeDb({
    shifts: [
      { date: "2099-01-01", instructor_id: "a", opened_at: null, closed_at: null },
      { date: "2099-01-02", instructor_id: "a", opened_at: null, closed_at: null },
    ],
  });

  const pay = await getShiftPay(db, vnPeriod("2099-01-01", "2099-01-02"), ["a"]);
  assert.equal(pay.get("a")?.plannedCount, 2);
  assert.equal(pay.get("a")?.plannedAmount, 600_000);
});

test("смена админа в ЗП инструкторов не попадает", async () => {
  const db = fakeDb({
    shifts: [
      {
        date: "2026-08-10",
        instructor_id: "boss",
        opened_at: vn("2026-08-10", "08:00"),
        closed_at: vn("2026-08-10", "18:30"),
      },
    ],
  });

  const pay = await getShiftPay(db, vnPeriod("2026-08-10", "2026-08-10"), ["a"]);
  assert.equal(pay.size, 0);
});

// ── СММщик на смене: считается как инструктор (21.08.2026) ───────────────────

test("СММщик, открывший смену, получает выход и долю 15% наравне с инструктором", async () => {
  const db = fakeDb({
    shifts: [
      {
        date: "2026-08-10",
        instructor_id: "instr",
        opened_at: vn("2026-08-10", "08:30"),
        closed_at: vn("2026-08-10", "18:30"),
      },
      {
        date: "2026-08-10",
        instructor_id: "roma", // СММщик вышел на пляж
        opened_at: vn("2026-08-10", "08:40"),
        closed_at: vn("2026-08-10", "18:20"),
      },
    ],
    sessions: [
      { date: "2026-08-10", amount: 4_000_000, agent_commission: 0, instructor_id: "instr" },
    ],
  });
  const range = vnPeriod("2026-08-10", "2026-08-10");

  const pay = await getShiftPay(db, range, ["instr", "roma"]);
  assert.equal(pay.get("roma")?.amount, 200_000);

  // База дня 4 000 000 × 15% = 600 000 — пополам на двоих вышедших.
  const share = await getSessionShare(db, range, ["instr", "roma"]);
  assert.equal(share.get("roma")?.amount, 300_000);
  assert.equal(share.get("instr")?.amount, 300_000);
});

test("котёл абонементов делится с СММщиком только за дни его смен", async () => {
  const crew = [staff("instr"), staff("roma", { role: "smm" })];
  const db = fakeDb({
    subscriptions: [
      // 10-го СММщик на смене — делим пополам; 11-го он в офисе — всё инструктору.
      { price: 6_000_000, paid_at: "2026-08-10T03:00:00Z", sold_by: "instr" },
      { price: 6_000_000, paid_at: "2026-08-11T03:00:00Z", sold_by: "instr" },
    ],
    shifts: [
      {
        date: "2026-08-10",
        instructor_id: "roma",
        opened_at: vn("2026-08-10", "08:40"),
        closed_at: vn("2026-08-10", "18:20"),
      },
      // 11-го смена назначена, но не открыта: в офисе — значит доли нет.
      { date: "2026-08-11", instructor_id: "roma", opened_at: null, closed_at: null },
    ],
  });

  const shares = await getSubsShares(db, vnPeriod("2026-08-10", "2026-08-11"), crew);
  assert.equal(shares.pool, 1_800_000); // 15% с двух абонементов
  assert.equal(shares.shares.get("roma"), 450_000); // только за 10-е
  assert.equal(shares.shares.get("instr"), 450_000 + 900_000);
});

// ── Оклад механика: 10 млн за ЗАКРЫТЫЙ месяц ─────────────────────────────────

test("два закрытых месяца — два оклада, идущий месяц в долг не идёт", () => {
  // «Сегодня» здесь — реальная дата, поэтому берём период заведомо в прошлом.
  const pay = getMonthlyFixedPay(MECHANIC_MONTH_PAY, "2026-06-01", "2026-07-31");
  assert.equal(pay.months, 2);
  assert.equal(pay.amount, 20_000_000);
  assert.equal(pay.current, 0);
});

test("за идущий месяц висит полный оклад, а не доля прошедших дней", () => {
  // Решение David от 01.10.2026: 1-го числа напоминалка должна показывать все
  // 10 млн, а не 10 млн × 1/31. Период — с начала текущего месяца по сегодня.
  const today = vnToday();
  const pay = getMonthlyFixedPay(MECHANIC_MONTH_PAY, `${today.slice(0, 7)}-01`, today);
  assert.equal(pay.current, MECHANIC_MONTH_PAY);
  assert.equal(pay.currentMonth, `${today.slice(0, 7)}-01`);
});

test("принятому в середине месяца оклад считается по отработанным дням", () => {
  // Вышел 16 июня: 15 дней из 30 — половина оклада.
  const member = staff("mech", { role: "mechanic", hiredAt: "2026-06-16" });
  const pay = getMonthlyFixedPay(MECHANIC_MONTH_PAY, "2026-06-01", "2026-06-30", member);
  assert.equal(pay.months, 1);
  assert.equal(pay.amount, 5_000_000);
});

test("уволенному месяц закрывается днём увольнения, а не концом месяца", () => {
  // Последний рабочий день 10 июля: 10 дней из 31.
  const member = staff("mech", { role: "mechanic", leftAt: "2026-07-10" });
  const pay = getMonthlyFixedPay(MECHANIC_MONTH_PAY, "2026-07-01", "2026-07-31", member);
  assert.equal(pay.months, 1);
  assert.equal(pay.amount, Math.round((10_000_000 * 10) / 31));
});

// ── Раскладка по дням (карточка инструктора, 01.10.2026) ─────────────────────
// Карточка собирает из byDay недели и сверяет их с выплатами. Если сумма по
// дням разойдётся с итогом хоть на донг, недели перестанут сходиться с
// «осталось выдать» — поэтому проверяем равенство на всех трёх слагаемых.

test("доли по дням в сумме дают итог: 15%, выходы и котёл", async () => {
  const crew = [staff("a"), staff("b")];
  const db = fakeDb({
    sessions: [
      { date: "2026-08-10", amount: 1_000_000, agent_commission: 0, instructor_id: "a" },
      { date: "2026-08-11", amount: 2_000_000, agent_commission: 0, instructor_id: "b" },
    ],
    shifts: [
      {
        date: "2026-08-10",
        instructor_id: "a",
        opened_at: vn("2026-08-10", "08:00"),
        closed_at: vn("2026-08-10", "18:30"),
        bonus_cancelled: false,
      },
      {
        date: "2026-08-10",
        instructor_id: "b",
        opened_at: vn("2026-08-10", "08:00"),
        closed_at: vn("2026-08-10", "18:30"),
        bonus_cancelled: false,
      },
    ],
    subscriptions: [
      { price: 6_000_000, paid_at: "2026-08-12T03:00:00Z", sold_by: "a" },
    ],
  });
  const range = vnPeriod("2026-08-10", "2026-08-12");
  const ids = ["a", "b"];
  const [share, shifts, subs] = await Promise.all([
    getSessionShare(db, range, ids),
    getShiftPay(db, range, ids),
    getSubsShares(db, range, crew),
  ]);
  const sum = (m: Map<string, number> | undefined) =>
    [...(m ?? [])].reduce((s, [, v]) => s + v, 0);

  for (const id of ids) {
    assert.equal(sum(share.get(id)?.byDay), share.get(id)?.amount);
    assert.equal(sum(shifts.get(id)?.byDay), shifts.get(id)?.amount);
    assert.equal(sum(subs.sharesByDay.get(id)), subs.shares.get(id));
  }
  // 10-го делили вдвоём (открыли оба), 11-го смен нет — 15% «b» со своего чека.
  assert.deepEqual([...share.get("a")!.byDay], [["2026-08-10", 75_000]]);
  assert.deepEqual([...share.get("b")!.byDay], [
    ["2026-08-10", 75_000],
    ["2026-08-11", 300_000],
  ]);
  assert.deepEqual([...subs.sharesByDay.get("b")!], [["2026-08-12", 450_000]]);
});
