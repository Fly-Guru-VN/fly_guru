import { test } from "node:test";
import assert from "node:assert/strict";
import { CRM_RATE_STEPS, crmCutOf, crmRateOn, getCrmPayout } from "@/lib/finance";
import { vnPeriod } from "@/lib/dates";

// 1% СММ ступенью (решение David от 17.12.2026): последнего СММщика уволили
// 11.10.2026, с 12.10 доля 0. Прошлые месяцы со своим 1% не трогаем.

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "not", "gte", "lt", "lte", "gt", "order", "is", "eq", "in"]) {
        chain[m] = () => chain;
      }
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

test("ставка: 1% по 11.10.2026 включительно, с 12.10 ноль", () => {
  assert.equal(crmRateOn("2026-09-30"), 0.01);
  assert.equal(crmRateOn("2026-10-11"), 0.01);
  assert.equal(crmRateOn("2026-10-12"), 0);
  assert.equal(crmRateOn("2026-12-17"), 0);
  for (let i = 1; i < CRM_RATE_STEPS.length; i++) {
    assert.ok(CRM_RATE_STEPS[i].from > CRM_RATE_STEPS[i - 1].from, "ступени по возрастанию");
  }
});

test("октябрь делится по денежному дню каждой строки", () => {
  const cut = crmCutOf(
    [
      { amount: 2_000_000, agent_commission: 0, money_date: "2026-10-11" },
      { amount: 3_000_000, agent_commission: 0, money_date: "2026-10-12" },
    ],
    [
      // 11.10 23:30 по Вьетнаму = 16:30 UTC: ещё старая ставка.
      { price: 6_000_000, agent_base_cut: 0, paid_at: "2026-10-11T16:30:00Z" },
      // 12.10 00:30 по Вьетнаму = 11.10 17:30 UTC: уже ноль.
      { price: 6_000_000, agent_base_cut: 0, paid_at: "2026-10-11T17:30:00Z" },
    ],
    "2026-10-01",
  );
  assert.equal(cut, 20_000 + 60_000);
});

test("сентябрь со своим 1%, ноябрь без доли СММ", async () => {
  const sept = vnPeriod("2026-09-01", "2026-09-30");
  const nov = vnPeriod("2026-11-01", "2026-11-30");
  const db = (day: string) =>
    fakeDb({
      sessions: [{ location: "nhatrang", amount: 10_000_000, agent_commission: 0, money_date: day }],
      subscriptions: [],
      subscription_extensions: [],
    });
  const s = await getCrmPayout(db("2026-09-15"), sept);
  assert.equal(s.revenue, 10_000_000);
  assert.equal(s.total, 100_000);
  const n = await getCrmPayout(db("2026-11-15"), nov);
  assert.equal(n.revenue, 10_000_000, "база та же, меняется только ставка");
  assert.equal(n.total, 0);
  assert.equal(n.each, 0);
});
