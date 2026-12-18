import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isExpensePaidBy,
  isExpensePaidByChoice,
  paidByLabel,
  paidByOf,
  PAID_BY_OPTIONS,
  EXPENSE_PAID_BY,
} from "@/lib/expensePaidBy";

test("чей расход: четыре значения из CHECK 0083", () => {
  assert.deepEqual([...EXPENSE_PAID_BY], ["own", "shared", "owner", "partner"]);
  for (const v of EXPENSE_PAID_BY) assert.equal(isExpensePaidBy(v), true);
  for (const v of ["boss", "", null, undefined, 1]) assert.equal(isExpensePaidBy(v), false);
  assert.equal(paidByOf("partner"), "partner");
  assert.equal(paidByOf(null), "shared", "мусор = выручка точки");
});

test("чей расход: в форме один список с именами, «из своих» не выбирают", () => {
  assert.deepEqual(
    PAID_BY_OPTIONS.map((o) => o.label),
    ["Выручка с точки", "Денис", "Алексей"],
  );
  assert.equal(isExpensePaidByChoice("own"), false);
  assert.equal(isExpensePaidByChoice("partner"), true);
});

test("чей расход: у трат из своих в списке имя автора", () => {
  assert.equal(paidByLabel("owner", "Иван Петров"), "Денис");
  assert.equal(paidByLabel("partner", null), "Алексей");
  assert.equal(paidByLabel("own", "Иван Петров"), "Иван");
  assert.equal(paidByLabel("own", null), "Из своих");
  assert.equal(paidByLabel("own", "  "), "Из своих");
});
