import { test } from "node:test";
import assert from "node:assert/strict";
import { getFinance, MARINA_RATE, type Finance } from "@/lib/finance";
import { getSessionShare, getShiftPay, getSubsShares } from "@/lib/salary";
import { getDayReport } from "@/lib/dayReport";
import { getDayPayments } from "@/lib/payments";
import { vnPeriod } from "@/lib/dates";
import type { StaffMember } from "@/lib/staff";

// Деньги двух точек (квест crm-two-locations, этап 5). Правила, о которых
// договорились 14.12.2026:
//  • 15% дня и котёл абонементов делятся внутри точки: смена Фукуока не
//    получает с чеков Нячанга и наоборот;
//  • Marina Beach берёт 35% только в Нячанге, на Фукуоке площадке 0;
//  • выплаты агентам точки не имеют и считаются нячангскими;
//  • «Нячанг» + «Фукуок» = «Все» по каждой денежной строке.

const DAY = "2026-12-10";
const range = vnPeriod(DAY, DAY);
const vn = (time: string) => `${DAY}T${time}:00+07:00`;

type Row = Record<string, unknown>;

// Заглушка Supabase: eq/in фильтруют по колонкам, если колонка есть в строке
// (так роли штата и день смен работают как в базе), range режет страницы,
// остальные фильтры не нужны — строки и так за один день.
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

const user = (id: string, role: string, location: string | null): Row => ({
  id,
  name: id,
  role,
  location,
  senior: false,
  hired_at: null,
  left_at: null,
  no_subs_share_from: null,
  photo_url: null,
  sick_leaves: [],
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

// Нячанг: a и b на смене, чек 2 млн, абонемент 6 млн, расход 50 000, выплата a.
// Фукуок: c (инструктор Фукуока) и СММщик s на смене, чек 1 млн, абонемент
// 6 млн, расход 20 000, выплата c. Агенту выдали 100 000.
const db = () =>
  fakeDb({
    users: [
      user("a", "instructor", "nhatrang"),
      user("b", "instructor", "nhatrang"),
      user("c", "instructor", "phuquoc"),
      user("s", "smm", null),
      user("boss", "admin", null),
    ],
    shifts: [shift("a", "nhatrang"), shift("b", "nhatrang"), shift("c", "phuquoc"), shift("s", "phuquoc")],
    sessions: [
      {
        date: DAY,
        location: "nhatrang",
        amount: 2_000_000,
        agent_commission: 0,
        instructor_id: "a",
        minutes_used: null,
        service: training,
        services: training,
        payment_methods: { name: "Наличные" },
      },
      {
        date: DAY,
        location: "phuquoc",
        amount: 1_000_000,
        agent_commission: 0,
        instructor_id: "c",
        minutes_used: null,
        service: training,
        services: training,
        payment_methods: { name: "Наличные" },
      },
    ],
    subscriptions: [
      { location: "nhatrang", price: 6_000_000, agent_base_cut: 0, paid_at: `${DAY}T03:00:00Z`, sold_by: "a", payment_methods: { name: "Перевод" } },
      { location: "phuquoc", price: 6_000_000, agent_base_cut: 0, paid_at: `${DAY}T04:00:00Z`, sold_by: "c", payment_methods: { name: "Перевод" } },
    ],
    salary_payouts: [
      { location: "nhatrang", amount: 500_000, expense_id: null, instructor_id: "a" },
      { location: "phuquoc", amount: 300_000, expense_id: null, instructor_id: "c" },
    ],
    agent_payouts: [{ amount: 100_000 }],
    expenses: [
      { id: "e1", date: DAY, location: "nhatrang", amount: 50_000, comment: null, category: null, author: null },
      { id: "e2", date: DAY, location: "phuquoc", amount: 20_000, comment: null, category: null, author: null },
    ],
  });

const crew: StaffMember[] = [
  { id: "a", name: "a", role: "instructor", hiredAt: null, leftAt: null, senior: false, location: "nhatrang" },
  { id: "b", name: "b", role: "instructor", hiredAt: null, leftAt: null, senior: false, location: "nhatrang" },
  { id: "c", name: "c", role: "instructor", hiredAt: null, leftAt: null, senior: false, location: "phuquoc" },
  { id: "s", name: "s", role: "smm", hiredAt: null, leftAt: null, senior: false, location: null },
];
const crewIds = crew.map((m) => m.id);

test("15% дня делятся внутри точки: Фукуок не получает с чеков Нячанга", async () => {
  const all = await getSessionShare(db(), range, crewIds);
  // Нячанг: 2 млн × 15% = 300 000 на a и b. Фукуок: 1 млн × 15% = 150 000 на c и s.
  assert.equal(all.get("a")?.amount, 150_000);
  assert.equal(all.get("b")?.amount, 150_000);
  assert.equal(all.get("c")?.amount, 75_000);
  assert.equal(all.get("s")?.amount, 75_000);

  const pq = await getSessionShare(db(), range, crewIds, [], () => false, "phuquoc");
  assert.equal(pq.get("a"), undefined);
  assert.equal(pq.get("c")?.amount, 75_000);
  assert.equal(pq.get("c")?.dayInfo.get(DAY)?.crew, 2);
});

test("котёл абонементов делится в точке продажи", async () => {
  const all = await getSubsShares(db(), range, crew);
  // 15% с каждого абонемента = 900 000. Нячанг: a и b. Фукуок: c и СММщик,
  // открывший смену на Фукуоке.
  assert.equal(all.pool, 1_800_000);
  assert.equal(all.shares.get("a"), 450_000);
  assert.equal(all.shares.get("b"), 450_000);
  assert.equal(all.shares.get("c"), 450_000);
  assert.equal(all.shares.get("s"), 450_000);

  const nt = await getSubsShares(db(), range, crew, "nhatrang");
  assert.equal(nt.pool, 900_000);
  assert.equal(nt.shares.get("c"), undefined);
  assert.equal(nt.shares.get("s"), undefined, "СММщик был на смене не в Нячанге");
});

test("инструктор без точки в котле Нячанга, а не Фукуока", async () => {
  const floating = crew.map((m) => (m.id === "b" ? { ...m, location: null } : m));
  const pq = await getSubsShares(db(), range, floating, "phuquoc");
  assert.equal(pq.shares.get("b"), undefined);
  const nt = await getSubsShares(db(), range, floating, "nhatrang");
  assert.equal(nt.shares.get("b"), 450_000);
});

test("выходы считаются по точке смены", async () => {
  const pq = await getShiftPay(db(), range, crewIds, "phuquoc");
  assert.deepEqual([...pq.keys()].sort(), ["c", "s"]);
  assert.equal(pq.get("c")?.amount, 300_000);
  const all = await getShiftPay(db(), range, crewIds);
  assert.equal(all.size, 4);
});

const SUMMED: (keyof Finance)[] = [
  "sessionsRevenue",
  "paidSubsRevenue",
  "revenue",
  "percentBase",
  "marina",
  "paidStaff",
  "paidAgents",
  "manualTotal",
  "otherSpent",
  "spent",
  "cashLeft",
  "instructorPay",
  "instructorSessionPay",
  "instructorShiftPay",
  "instructorSubsPay",
  "instructorPaidOut",
  "agentCommissions",
  "crmCut",
];

test("деньги: Нячанг + Фукуок = Все по каждой строке", async () => {
  const [all, nt, pq] = await Promise.all([
    getFinance(db(), range),
    getFinance(db(), range, "nhatrang"),
    getFinance(db(), range, "phuquoc"),
  ]);
  for (const key of SUMMED) {
    assert.equal(
      Math.round((nt[key] as number) + (pq[key] as number)),
      Math.round(all[key] as number),
      key,
    );
  }
  assert.equal(nt.revenue, 8_000_000);
  assert.equal(pq.revenue, 7_000_000);
});

test("Marina берёт 35% только в Нячанге, агенты считаются нячангскими", async () => {
  const [all, nt, pq] = await Promise.all([
    getFinance(db(), range),
    getFinance(db(), range, "nhatrang"),
    getFinance(db(), range, "phuquoc"),
  ]);
  assert.equal(pq.marina, 0);
  assert.equal(nt.marina, 8_000_000 * MARINA_RATE);
  assert.equal(all.marina, nt.marina);
  assert.equal(pq.toursRevenue, 0, "Фукуок без Marina не превращается в «туры»");
  assert.equal(pq.paidAgents, 0);
  assert.equal(nt.paidAgents, 100_000);
  assert.deepEqual(pq.manualExpenses.map((e) => e.id), ["e2"]);
});

test("отчёт дня и касса дня одной точки", async () => {
  const pq = await getDayReport(db(), DAY, "c", "phuquoc");
  assert.equal(pq.revenue, 7_000_000);
  assert.equal(pq.marina, 0);
  assert.deepEqual(pq.crew.map((m) => m.id).sort(), ["c", "s"]);
  // c: 75 000 (15% дня) + 300 000 (выход) + 450 000 (котёл).
  assert.equal(pq.mySalary, 825_000);

  const nt = await getDayReport(db(), DAY, "a", "nhatrang");
  assert.equal(nt.marina, 8_000_000 * MARINA_RATE);
  assert.deepEqual(nt.crew.map((m) => m.id).sort(), ["a", "b"]);

  const payPq = await getDayPayments(db(), DAY, "phuquoc");
  const payAll = await getDayPayments(db(), DAY);
  assert.equal(payPq.total, 7_000_000);
  assert.equal(payAll.total, 15_000_000);
});
