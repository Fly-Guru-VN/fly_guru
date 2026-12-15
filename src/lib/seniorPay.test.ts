import { test } from "node:test";
import assert from "node:assert/strict";
import { getFinance, type Finance } from "@/lib/finance";
import { getSessionShare, getShiftPay, getSubsShares, getTourPay, sessionRateOn, subsRateOn } from "@/lib/salary";
import { getDayReport } from "@/lib/dayReport";
import { vnPeriod } from "@/lib/dates";
import { crmPayOn, locationOn, offCrmChecker, type StaffMember } from "@/lib/staff";

// Квест senior-instructor, решения David от 15.12.2026:
//  • на Фукуоке доля сменщиков 10% (и с занятий дня, и с абонементов);
//  • у старшего Алексея ЗП вне CRM: выход, туры, доля дня и котёл ему не
//    начисляются, а его чеки остаются в базе дня, и 10% со ВСЕХ чеков точки
//    получает обычный инструктор;
//  • двое обычных делят 10% поровну; один старший — деньги остаются школе;
//  • перевод между точками с датой: котёл за дни до перевода не двигается.

const DAY = "2026-12-20";
const range = vnPeriod(DAY, DAY);
const vn = (time: string) => `${DAY}T${time}:00+07:00`;

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "not", "gte", "lt", "lte", "gt", "order", "is"]) {
        chain[m] = () => chain;
      }
      chain.eq = (col: string, val: unknown) => {
        rows = rows.filter((r) => !(col in r) || r[col] === val);
        return chain;
      };
      chain.in = (col: string, vals: unknown[]) => {
        rows = rows.filter((r) => !(col in r) || vals.includes(r[col]));
        return chain;
      };
      chain.range = (from: number, to: number) => {
        rows = rows.slice(from, to + 1);
        return chain;
      };
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve);
      return chain;
    },
  } as never;
}

const user = (id: string, location: string, extra: Row = {}): Row => ({
  id,
  name: id,
  role: "instructor",
  location,
  senior: false,
  hired_at: null,
  left_at: null,
  no_subs_share_from: null,
  no_crm_pay_from: null,
  photo_url: null,
  sick_leaves: [],
  staff_locations: [],
  ...extra,
});

const shift = (id: string, location: string): Row => ({
  date: DAY,
  instructor_id: id,
  location,
  opened_at: vn("08:00"),
  closed_at: vn("18:30"),
  bonus_cancelled: false,
  bonus_comment: null,
  users: { name: id },
});

const training = { category: "training", code: "basic" };
const session = (id: string, location: string, amount: number): Row => ({
  date: DAY,
  location,
  amount,
  agent_commission: 0,
  instructor_id: id,
  minutes_used: null,
  service: training,
  services: training,
  payment_methods: { name: "Наличные" },
});
const sub = (location: string, price: number, soldBy: string): Row => ({
  location,
  price,
  agent_base_cut: 0,
  paid_at: `${DAY}T04:00:00Z`,
  sold_by: soldBy,
  payment_methods: { name: "Перевод" },
});

// Алексей (alex) — старший Фукуока, ЗП вне CRM. Иван (ivan) — обычный
// инструктор Фукуока. Нячанг: n1 и n2.
const ALEX: Row = { no_crm_pay_from: "2026-12-14", senior: true };

const member = (id: string, location: StaffMember["location"], extra: Partial<StaffMember> = {}): StaffMember => ({
  id,
  name: id,
  role: "instructor",
  hiredAt: null,
  leftAt: null,
  senior: false,
  location,
  ...extra,
});
const alex = member("alex", "phuquoc", { senior: true, noCrmPayFrom: "2026-12-14" });
const ivan = member("ivan", "phuquoc");

test("ставки: Нячанг 15%, Фукуок 10%", () => {
  assert.equal(sessionRateOn("nhatrang", DAY), 0.15);
  assert.equal(subsRateOn("nhatrang", DAY), 0.15);
  assert.equal(sessionRateOn("phuquoc", DAY), 0.1);
  assert.equal(subsRateOn("phuquoc", DAY), 0.1);
});

test("ЗП вне CRM по дате: до даты считается, с даты нет", () => {
  assert.equal(crmPayOn(alex, "2026-12-13"), true);
  assert.equal(crmPayOn(alex, "2026-12-14"), false);
  assert.equal(crmPayOn(ivan, DAY), true);
  const off = offCrmChecker([alex, ivan]);
  assert.equal(off("alex", DAY), true);
  assert.equal(off("ivan", DAY), false);
  assert.equal(off("кто-то другой", DAY), false);
});

test("точка на день: перевод с 16.11 не двигает дни до него", () => {
  const moved = member("m", "phuquoc", {
    locationHistory: [
      { from: "2000-01-01", location: "nhatrang" },
      { from: "2026-11-16", location: "phuquoc" },
    ],
  });
  assert.equal(locationOn(moved, "2026-11-15"), "nhatrang");
  assert.equal(locationOn(moved, "2026-11-16"), "phuquoc");
  assert.equal(locationOn(moved, "2026-12-01"), "phuquoc");
  // Без истории — текущая точка.
  assert.equal(locationOn(member("x", "nhatrang"), "2026-01-01"), "nhatrang");
  assert.equal(locationOn(member("y", null), "2026-01-01"), null);
});

// Пример из плана: на Алексея 4 млн, на Ивана 3 млн, оба открыли смену.
const pair = () =>
  fakeDb({
    users: [user("alex", "phuquoc", ALEX), user("ivan", "phuquoc")],
    shifts: [shift("alex", "phuquoc"), shift("ivan", "phuquoc")],
    sessions: [session("alex", "phuquoc", 4_000_000), session("ivan", "phuquoc", 3_000_000)],
    subscriptions: [sub("phuquoc", 10_000_000, "alex")],
  });
const crew = [alex, ivan];
const crewIds = crew.map((m) => m.id);
const off = offCrmChecker(crew);

test("Фукуок: Иван получает 10% со всех чеков дня, Алексей ничего", async () => {
  const share = await getSessionShare(pair(), range, crewIds, [], () => false, null, off);
  assert.equal(share.get("ivan")?.amount, 700_000, "10% × (4 + 3 млн)");
  assert.equal(share.get("ivan")?.dayInfo.get(DAY)?.crew, 1, "делит один Иван");
  assert.equal(share.get("alex"), undefined);
});

test("Фукуок: выход и туры Алексея не начисляются", async () => {
  const shifts = await getShiftPay(pair(), range, crewIds, null, off);
  assert.equal(shifts.get("ivan")?.amount, 300_000);
  assert.equal(shifts.get("alex"), undefined, "ни зачтённого, ни «не зачтён»");

  const tourDb = fakeDb({
    sessions: [{ ...session("alex", "phuquoc", 2_000_000), service: { category: "tour", code: "safari" } }],
  });
  const tours = await getTourPay(tourDb, range, crewIds, null, off);
  assert.equal(tours.get("alex"), undefined);
});

test("Фукуок: котёл абонементов 10% Ивану, кто бы ни продал", async () => {
  const subs = await getSubsShares(pair(), range, crew);
  assert.equal(subs.shares.get("ivan"), 1_000_000);
  assert.equal(subs.shares.get("alex"), undefined);
  assert.equal(subs.poolByLocation.get("phuquoc"), 1_000_000);
});

test("Фукуок: один Алексей — 10% дня и котла остаются школе", async () => {
  const solo = fakeDb({
    users: [user("alex", "phuquoc", ALEX)],
    shifts: [shift("alex", "phuquoc")],
    sessions: [session("alex", "phuquoc", 4_000_000)],
    subscriptions: [sub("phuquoc", 10_000_000, "alex")],
  });
  const share = await getSessionShare(solo, range, ["alex"], [], () => false, null, offCrmChecker([alex]));
  assert.equal(share.size, 0);
  const subs = await getSubsShares(solo, range, [alex]);
  assert.equal(subs.pool, 0, "котёл никому не начислен");
  assert.equal(subs.shares.size, 0);

  const finance = await getFinance(solo, range, "phuquoc");
  assert.equal(finance.instructorPay, 0);
  assert.equal(finance.instructorShiftPay, 0);
});

test("Фукуок: двое обычных делят 10% поровну, Алексей их долю не меняет", async () => {
  const petr = member("petr", "phuquoc");
  const three = fakeDb({
    users: [user("alex", "phuquoc", ALEX), user("ivan", "phuquoc"), user("petr", "phuquoc")],
    shifts: [shift("alex", "phuquoc"), shift("ivan", "phuquoc"), shift("petr", "phuquoc")],
    sessions: [session("alex", "phuquoc", 4_000_000), session("ivan", "phuquoc", 3_000_000)],
    subscriptions: [],
  });
  const all = [alex, ivan, petr];
  const share = await getSessionShare(three, range, all.map((m) => m.id), [], () => false, null, offCrmChecker(all));
  assert.equal(share.get("ivan")?.amount, 350_000);
  assert.equal(share.get("petr")?.amount, 350_000);
  assert.equal(share.get("alex"), undefined);
});

test("Нячанг не меняется: 15%, делят как раньше", async () => {
  const db = fakeDb({
    users: [user("n1", "nhatrang"), user("n2", "nhatrang"), user("alex", "phuquoc", ALEX)],
    shifts: [shift("n1", "nhatrang"), shift("n2", "nhatrang"), shift("alex", "phuquoc")],
    sessions: [session("n1", "nhatrang", 2_000_000), session("alex", "phuquoc", 4_000_000)],
    subscriptions: [sub("nhatrang", 6_000_000, "n1")],
  });
  const staff = [member("n1", "nhatrang"), member("n2", "nhatrang"), alex];
  const share = await getSessionShare(db, range, staff.map((m) => m.id), [], () => false, null, offCrmChecker(staff));
  assert.equal(share.get("n1")?.amount, 150_000);
  assert.equal(share.get("n2")?.amount, 150_000);
  const subs = await getSubsShares(db, range, staff);
  assert.equal(subs.shares.get("n1"), 450_000);
  assert.equal(subs.shares.get("n2"), 450_000);
});

test("перевод с датой: котёл за день до перевода остаётся в старой точке", async () => {
  const db = fakeDb({
    users: [],
    shifts: [],
    sessions: [],
    subscriptions: [sub("nhatrang", 6_000_000, "n1"), sub("phuquoc", 10_000_000, "ivan")],
  });
  const history = (from: string) => [
    { from: "2000-01-01", location: "nhatrang" as const },
    { from, location: "phuquoc" as const },
  ];
  // m сейчас на Фукуоке, но переведён ЗАВТРА после дня оплаты: в этот день он
  // нячангский и делит котёл Нячанга с n1.
  const later = [member("n1", "nhatrang"), member("m", "phuquoc", { locationHistory: history("2026-12-21") }), ivan];
  const a = await getSubsShares(db, range, later);
  assert.equal(a.shares.get("m"), 450_000, "15% × 6 млн пополам с n1");
  assert.equal(a.shares.get("ivan"), 1_000_000, "котёл Фукуока m не задевает");

  // Переведён в сам день оплаты: уже фукуокский.
  const same = [member("n1", "nhatrang"), member("m", "phuquoc", { locationHistory: history(DAY) }), ivan];
  const b = await getSubsShares(db, range, same);
  assert.equal(b.shares.get("n1"), 900_000);
  assert.equal(b.shares.get("m"), 500_000, "10% × 10 млн пополам с Иваном");
  assert.equal(b.shares.get("ivan"), 500_000);
});

const SUMMED: (keyof Finance)[] = [
  "revenue",
  "instructorPay",
  "instructorSessionPay",
  "instructorShiftPay",
  "instructorSubsPay",
  "cashLeft",
];

test("Нячанг + Фукуок = Все, когда в смене человек вне CRM", async () => {
  const db = () =>
    fakeDb({
      users: [user("n1", "nhatrang"), user("alex", "phuquoc", ALEX), user("ivan", "phuquoc")],
      shifts: [shift("n1", "nhatrang"), shift("alex", "phuquoc"), shift("ivan", "phuquoc")],
      sessions: [
        session("n1", "nhatrang", 2_000_000),
        session("alex", "phuquoc", 4_000_000),
        session("ivan", "phuquoc", 3_000_000),
      ],
      subscriptions: [sub("nhatrang", 6_000_000, "n1"), sub("phuquoc", 10_000_000, "alex")],
      salary_payouts: [],
      agent_payouts: [],
      expenses: [],
    });
  const [all, nt, pq] = await Promise.all([
    getFinance(db(), range),
    getFinance(db(), range, "nhatrang"),
    getFinance(db(), range, "phuquoc"),
  ]);
  for (const key of SUMMED) {
    assert.equal(Math.round((nt[key] as number) + (pq[key] as number)), Math.round(all[key] as number), key);
  }
  // Фукуок: Иван 700 000 (10% дня) + 300 000 (выход) + 1 000 000 (котёл).
  assert.equal(pq.instructorPay, 2_000_000);

  const report = await getDayReport(db(), DAY, "alex", "phuquoc");
  assert.equal(report.mySalary, 0, "у Алексея ЗП за день ноль");
  const alexRow = report.crew.find((m) => m.id === "alex");
  assert.equal(alexRow?.offCrm, true, "в составе стоит с пометкой");
  assert.equal(alexRow?.salary, 0);
  assert.equal(report.crew.find((m) => m.id === "ivan")?.salary, 2_000_000);
});
