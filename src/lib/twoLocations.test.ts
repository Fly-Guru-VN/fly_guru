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
  // Нячанг: 2 млн × 15% = 300 000 на a и b. Фукуок: 1 млн × 10% = 100 000 на
  // c и s (на Фукуоке ставка 10%, решение David от 15.12.2026).
  assert.equal(all.get("a")?.amount, 150_000);
  assert.equal(all.get("b")?.amount, 150_000);
  assert.equal(all.get("c")?.amount, 50_000);
  assert.equal(all.get("s")?.amount, 50_000);

  const pq = await getSessionShare(db(), range, crewIds, [], () => false, "phuquoc");
  assert.equal(pq.get("a"), undefined);
  assert.equal(pq.get("c")?.amount, 50_000);
  assert.equal(pq.get("c")?.dayInfo.get(DAY)?.crew, 2);
});

test("котёл абонементов делится в точке продажи", async () => {
  const all = await getSubsShares(db(), range, crew);
  // Нячанг: 15% с абонемента = 900 000 на a и b. Фукуок: 10% = 600 000 на c и
  // СММщика, открывшего смену на Фукуоке.
  assert.equal(all.pool, 1_500_000);
  assert.equal(all.shares.get("a"), 450_000);
  assert.equal(all.shares.get("b"), 450_000);
  assert.equal(all.shares.get("c"), 300_000);
  assert.equal(all.shares.get("s"), 300_000);
  // Справка «котёл X» в кабинете берёт котёл своей точки.
  assert.equal(all.poolByLocation.get("nhatrang"), 900_000);
  assert.equal(all.poolByLocation.get("phuquoc"), 600_000);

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
  // c: 50 000 (10% дня) + 300 000 (выход) + 300 000 (котёл 10%).
  assert.equal(pq.mySalary, 650_000);
  // Карточка отчёта по этой точке прячет строку «Марине».
  assert.equal(pq.location, "phuquoc");

  const nt = await getDayReport(db(), DAY, "a", "nhatrang");
  assert.equal(nt.marina, 8_000_000 * MARINA_RATE);
  assert.deepEqual(nt.crew.map((m) => m.id).sort(), ["a", "b"]);

  const payPq = await getDayPayments(db(), DAY, "phuquoc");
  const payAll = await getDayPayments(db(), DAY);
  assert.equal(payPq.total, 7_000_000);
  assert.equal(payAll.total, 15_000_000);
});

// ── Экраны 5b: визиты, источники, выплаты ────────────────────────────────────

test("визиты: в режиме точки только её занятия и продажи, счётчик визитов общий", async () => {
  const { loadVisits } = await import("@/lib/visits");
  const visitsDb = () =>
    fakeDb({
      sessions: [
        { id: "s1", date: DAY, location: "nhatrang", amount: 2_000_000, client_id: "k" },
        { id: "s2", date: DAY, location: "phuquoc", amount: 1_000_000, client_id: "k" },
      ],
      subscriptions: [
        { id: "p1", location: "phuquoc", client_id: "k", price: 6_000_000, paid_at: `${DAY}T04:00:00Z` },
      ],
    });
  const all = await loadVisits(visitsDb(), range);
  const pq = await loadVisits(visitsDb(), range, "phuquoc");
  const nt = await loadVisits(visitsDb(), range, "nhatrang");
  assert.deepEqual(all.rows.map((r) => r.id).sort(), ["p1", "s1", "s2"]);
  assert.deepEqual(pq.rows.map((r) => r.id).sort(), ["p1", "s2"]);
  assert.deepEqual(nt.rows.map((r) => r.id), ["s1"]);
  // Продажа помнит свою точку — по ней ставится бейдж и колонка выгрузки.
  assert.equal(pq.rows.find((r) => r.id === "p1")?.location, "phuquoc");
  // Клиент общий: визитов у него 2 в любом режиме.
  assert.equal(nt.visitsOf(nt.rows[0]), 2);
});

test("источники: переход по метке phuquoc-* — Фукуок, заявки и деньги по своей точке", async () => {
  const { getSourcesReport } = await import("@/lib/sources");
  const srcDb = () =>
    fakeDb({
      ref_visits: [
        { code: null, src: "phuquoc-beach" },
        { code: null, src: "phuquoc-beach" },
        { code: null, src: "gads" },
      ],
      bookings: [
        { location: "phuquoc", status: "done", src: "phuquoc-beach", ref_code: null, client_id: "k1" },
        { location: "nhatrang", status: "new", src: "gads", ref_code: null, client_id: "k2" },
      ],
      materials: [
        { src: "phuquoc-beach", label: "Пляж Фукуок" },
        { src: "gads", label: "Реклама гугл" },
      ],
      sessions: [
        { location: "phuquoc", client_id: "k1", amount: 1_000_000 },
        { location: "nhatrang", client_id: "k2", amount: 2_000_000 },
      ],
    });
  const all = await getSourcesReport(srcDb(), range);
  const pq = await getSourcesReport(srcDb(), range, "phuquoc");
  const nt = await getSourcesReport(srcDb(), range, "nhatrang");
  assert.deepEqual(all.totals, { hits: 3, bookings: 2, done: 1, revenue: 3_000_000 });
  assert.deepEqual(pq.totals, { hits: 2, bookings: 1, done: 1, revenue: 1_000_000 });
  assert.deepEqual(nt.totals, { hits: 1, bookings: 1, done: 0, revenue: 2_000_000 });
  // Метка чужой точки не висит нулевой строкой.
  assert.deepEqual(pq.rows.map((r) => r.key), ["phuquoc-beach"]);
  assert.deepEqual(nt.rows.map((r) => r.key), ["gads"]);
});

test("выплаты: в режиме точки люди точки и без точки, долг каждого тот же", async () => {
  const { getMonthlyPayroll } = await import("@/lib/payroll");
  const payDb = () => {
    const base = db() as unknown as { from: (t: string) => unknown };
    const extra = fakeDb({
      agents: [{ id: "ag", active: true, user: { name: "ag", photo_url: null } }],
      agent_payouts: [{ id: "ap", agent_id: "ag", amount: 100_000, paid_on: DAY, comment: null }],
    }) as unknown as { from: (t: string) => unknown };
    return {
      from: (t: string) => (t === "agents" || t === "agent_payouts" ? extra.from(t) : base.from(t)),
    } as never;
  };
  const all = await getMonthlyPayroll(payDb(), range);
  const pq = await getMonthlyPayroll(payDb(), range, "phuquoc");
  const nt = await getMonthlyPayroll(payDb(), range, "nhatrang");
  const keys = (p: typeof all) => p.rows.map((r) => r.key).sort();
  const payees = (p: typeof all) => p.payees.map((x) => x.id).sort();

  assert.ok(keys(all).includes("staff-a") && keys(all).includes("staff-c"));
  assert.ok(!keys(pq).includes("staff-a") && !keys(pq).includes("staff-b"));
  assert.ok(keys(pq).includes("staff-c"));
  assert.ok(!keys(nt).includes("staff-c"));
  // Агент — нячангский: на Фукуоке его нет ни в списке, ни в форме.
  assert.ok(!payees(pq).includes("ag") && payees(nt).includes("ag"));
  // Без точки (СММ, начальник) — в форме у обеих точек.
  for (const p of [pq, nt]) {
    assert.ok(payees(p).includes("s") && payees(p).includes("boss"));
  }
  // Долг человека от режима не зависит.
  const leftOf = (p: typeof all, key: string) => p.rows.find((r) => r.key === key)?.left;
  assert.equal(leftOf(pq, "staff-c"), leftOf(all, "staff-c"));
  assert.equal(leftOf(nt, "staff-a"), leftOf(all, "staff-a"));

  // История выплат — по тем же людям: на Фукуоке выплата a не видна,
  // выплата c и СММ видны; в «Все» видно всё.
  const { payoutsShown } = await import("@/lib/payroll");
  const hist = [
    { kind: "staff" as const, payeeId: "a" },
    { kind: "staff" as const, payeeId: "c" },
    { kind: "staff" as const, payeeId: "s" },
    { kind: "agent" as const, payeeId: "ag" },
  ];
  const ids = (h: typeof hist) => h.map((p) => p.payeeId);
  assert.deepEqual(ids(payoutsShown(pq, hist, "phuquoc")), ["c", "s"]);
  assert.deepEqual(ids(payoutsShown(nt, hist, "nhatrang")), ["a", "s", "ag"]);
  assert.deepEqual(ids(payoutsShown(all, hist, null)), ["a", "c", "s", "ag"]);
});
