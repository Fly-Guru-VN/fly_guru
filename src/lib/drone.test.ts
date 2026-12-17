import { test } from "node:test";
import assert from "node:assert/strict";
import { getFinance, type Finance } from "@/lib/finance";
import { getDayReport } from "@/lib/dayReport";
import { getDayPayments } from "@/lib/payments";
import { getSessionShare, getShiftPay, getSubsShares } from "@/lib/salary";
import { vnPeriod } from "@/lib/dates";
import { offCrmChecker, type StaffMember } from "@/lib/staff";
import {
  DRONE_FEE_STEPS,
  DRONE_METHOD_REQUIRED,
  DRONE_ONLY_PHUQUOC,
  droneColumns,
  droneCountLabel,
  droneFeeOn,
  readDrone,
} from "@/lib/drone";

// Квест drone-commission, решения David от 17.12.2026:
//  • отмеченная съёмка приносит школе комиссию по ставке на дату съёмки, сумма
//    запоминается в сессии и при смене ставки не пересчитывается;
//  • только Фукуок: на Нячанге отметка отклоняется;
//  • все деньги школе: ЗП сменщиков, котёл, база Марины и 1% СММ не меняются;
//  • комиссия в выручке, «на руках» и кассе дня отдельной строкой «Дрон»;
//  • «Нячанг + Фукуок = Все» держится и с дроном.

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

const tandem = { category: "tandem", code: "tandem-adult" };
const session = (id: string, location: string, amount: number, drone: number | null): Row => ({
  id: `${id}-${location}-${amount}-${drone}`,
  date: DAY,
  location,
  amount,
  agent_commission: 0,
  instructor_id: id,
  minutes_used: null,
  drone_fee: drone,
  service: tandem,
  services: tandem,
  payment_methods: { name: "Наличные" },
  drone_method: drone ? { name: "Перевод" } : null,
});

// Пример из плана: на Фукуоке Алексей (ЗП вне CRM) и Иван, 2 тандема по
// 1 000 000 наличными, на обоих съёмка с дрона. В Нячанге n1 с тандемом за
// 1 000 000 — чтобы проверить, что точки не смешиваются.
const db = (withDrone: boolean) =>
  fakeDb({
    users: [
      user("alex", "phuquoc", { senior: true, no_crm_pay_from: "2026-12-14" }),
      user("ivan", "phuquoc"),
      user("n1", "nhatrang"),
    ],
    shifts: [shift("alex", "phuquoc"), shift("ivan", "phuquoc"), shift("n1", "nhatrang")],
    sessions: [
      session("alex", "phuquoc", 1_000_000, withDrone ? 100_000 : null),
      session("ivan", "phuquoc", 1_000_000, withDrone ? 100_000 : null),
      session("n1", "nhatrang", 1_000_000, null),
    ],
  });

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
const crew = [
  member("alex", "phuquoc", { senior: true, noCrmPayFrom: "2026-12-14" }),
  member("ivan", "phuquoc"),
  member("n1", "nhatrang"),
];
const crewIds = crew.map((m) => m.id);
const off = offCrmChecker(crew);

test("ставка: 100 000 ₫ с начала времён, ступени по возрастанию даты", () => {
  assert.equal(droneFeeOn("2026-12-17"), 100_000);
  assert.equal(droneFeeOn("2020-01-01"), 100_000);
  for (let i = 1; i < DRONE_FEE_STEPS.length; i++) {
    assert.ok(DRONE_FEE_STEPS[i].from > DRONE_FEE_STEPS[i - 1].from, "ступени по возрастанию");
  }
});

test("отметка: сумма по ставке на дату, уже стоящая сумма не пересчитывается", () => {
  const on = { checked: true, methodId: "pm" };
  assert.deepEqual(droneColumns(on, { location: "phuquoc", date: DAY }), {
    drone_fee: 100_000,
    drone_payment_method_id: "pm",
  });
  // Сессия отмечена при старой ставке 80 000: повторное сохранение её не трогает.
  assert.deepEqual(droneColumns(on, { location: "phuquoc", date: DAY, currentFee: 80_000 }), {
    drone_fee: 80_000,
    drone_payment_method_id: "pm",
  });
  // Сняли галочку — обе колонки пустые (CHECK в 0082 требует пару).
  assert.deepEqual(
    droneColumns({ checked: false, methodId: "pm" }, { location: "phuquoc", date: DAY, currentFee: 80_000 }),
    { drone_fee: null, drone_payment_method_id: null },
  );
});

test("отметка: Нячанг и пустой способ отклоняются, снятие на Нячанге можно", () => {
  assert.deepEqual(
    droneColumns({ checked: true, methodId: "pm" }, { location: "nhatrang", date: DAY }),
    { error: DRONE_ONLY_PHUQUOC },
  );
  assert.deepEqual(
    droneColumns({ checked: true, methodId: null }, { location: "phuquoc", date: DAY }),
    { error: DRONE_METHOD_REQUIRED },
  );
  assert.deepEqual(
    droneColumns({ checked: false, methodId: null }, { location: "nhatrang", date: DAY }),
    { drone_fee: null, drone_payment_method_id: null },
  );
});

test("форма: без маркера поле не трогаем, без галочки — снятие", () => {
  const none = new FormData();
  none.set("drone", "1");
  assert.equal(readDrone(none), null, "форма тура про дрон не знает");
  const off = new FormData();
  off.set("droneField", "1");
  off.set("droneMethodId", "pm");
  assert.deepEqual(readDrone(off), { checked: false, methodId: "pm" });
  const on = new FormData();
  on.set("droneField", "1");
  on.set("drone", "1");
  on.set("droneMethodId", " pm ");
  assert.deepEqual(readDrone(on), { checked: true, methodId: "pm" });
});

test("подпись числа съёмок", () => {
  assert.equal(droneCountLabel(1), "1 съёмка");
  assert.equal(droneCountLabel(2), "2 съёмки");
  assert.equal(droneCountLabel(5), "5 съёмок");
  assert.equal(droneCountLabel(11), "11 съёмок");
  assert.equal(droneCountLabel(22), "22 съёмки");
});

test("ЗП с дроном и без него одна и та же", async () => {
  for (const loc of [null, "phuquoc", "nhatrang"] as const) {
    const [a, b] = await Promise.all(
      [false, true].map((withDrone) =>
        Promise.all([
          getSessionShare(db(withDrone), range, crewIds, [], () => false, loc, off),
          getShiftPay(db(withDrone), range, crewIds, loc, off),
          getSubsShares(db(withDrone), range, crew, loc),
        ]),
      ),
    );
    for (const id of crewIds) {
      assert.equal(a[0].get(id)?.amount ?? 0, b[0].get(id)?.amount ?? 0, `доля дня ${id} ${loc}`);
      assert.equal(a[1].get(id)?.amount ?? 0, b[1].get(id)?.amount ?? 0, `выход ${id} ${loc}`);
    }
    assert.equal(a[2].pool, b[2].pool, `котёл ${loc}`);
  }
  // Пример из плана: Иван 10% × 2 млн = 200 000 + выход 300 000, Алексей 0.
  const share = await getSessionShare(db(true), range, crewIds, [], () => false, "phuquoc", off);
  assert.equal(share.get("ivan")?.amount, 200_000);
  assert.equal(share.get("alex")?.amount ?? 0, 0);
});

test("отчёт дня Фукуока: строка «Дрон», касса по способам, ЗП смены прежняя", async () => {
  const before = await getDayReport(db(false), DAY, "ivan", "phuquoc");
  const after = await getDayReport(db(true), DAY, "ivan", "phuquoc");
  assert.equal(before.revenue, 2_000_000);
  assert.equal(after.revenue, 2_200_000);
  assert.equal(after.droneRevenue, 200_000);
  assert.equal(after.droneCount, 2);
  assert.equal(after.sessionsRevenue, 2_000_000, "чек занятий не трогаем");
  assert.equal(after.marina, 0);
  assert.equal(after.mySalary, before.mySalary);
  assert.equal(after.mySalary, 500_000, "200 000 доля дня + 300 000 выход");
  assert.equal(after.crewSalary, before.crewSalary);
  assert.equal(after.profitAfterPay - before.profitAfterPay, 200_000);
  const cash = new Map(after.payments.lines.map((l) => [l.method, l]));
  assert.equal(cash.get("Наличные")?.amount, 2_000_000);
  assert.equal(cash.get("Перевод")?.amount, 200_000);
  assert.equal(cash.get("Перевод")?.byCategory.get("drone"), 200_000);
  assert.equal(after.payments.total, 2_200_000, "итого в кассе = выручка дня");

  // Нячанг того же дня о дроне не знает.
  const nt = await getDayReport(db(true), DAY, "n1", "nhatrang");
  assert.equal(nt.droneRevenue, 0);
  assert.equal(nt.revenue, 1_000_000);
});

test("касса дня в календаре: дрон по точке, Нячанг + Фукуок = Все", async () => {
  const [all, pq, nt] = await Promise.all([
    getDayPayments(db(true), DAY),
    getDayPayments(db(true), DAY, "phuquoc"),
    getDayPayments(db(true), DAY, "nhatrang"),
  ]);
  assert.equal(pq.total, 2_200_000);
  assert.equal(nt.total, 1_000_000);
  assert.equal(all.total, pq.total + nt.total);
});

const SUMMED: (keyof Finance)[] = [
  "sessionsRevenue",
  "droneRevenue",
  "droneCount",
  "revenue",
  "percentBase",
  "marina",
  "cashLeft",
  "instructorPay",
  "crmCut",
];

test("деньги: дрон в «пришло» и «на руках», мимо процентов; точки сходятся", async () => {
  const [before, all, nt, pq] = await Promise.all([
    getFinance(db(false), range),
    getFinance(db(true), range),
    getFinance(db(true), range, "nhatrang"),
    getFinance(db(true), range, "phuquoc"),
  ]);
  for (const key of SUMMED) {
    assert.equal(Math.round((nt[key] as number) + (pq[key] as number)), Math.round(all[key] as number), key);
  }
  assert.equal(all.droneRevenue, 200_000);
  assert.equal(pq.droneCount, 2);
  assert.equal(nt.droneRevenue, 0);
  assert.equal(all.revenue - before.revenue, 200_000);
  assert.equal(all.cashLeft - before.cashLeft, 200_000);
  // Все деньги школе: база процентов, Марина, 1% СММ и ЗП не изменились.
  assert.equal(all.percentBase, before.percentBase);
  assert.equal(all.marina, before.marina);
  assert.equal(all.crmCut, before.crmCut);
  assert.equal(all.instructorPay, before.instructorPay);
});
