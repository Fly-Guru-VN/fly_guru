import { test } from "node:test";
import assert from "node:assert/strict";
import { subscriptionExpiry, SUBSCRIPTION_MONTHS } from "@/lib/dates";
import {
  addMonthsToDay,
  parseRestoreInput,
  restoreDateBounds,
  restoreExpiryIso,
} from "@/lib/subscriptionRestore";

test("новый абонемент живёт 6 месяцев с даты продажи", () => {
  assert.equal(SUBSCRIPTION_MONTHS, 6);
  assert.equal(
    subscriptionExpiry(new Date("2026-12-12T00:00:00Z")).toISOString(),
    "2027-06-12T00:00:00.000Z",
  );
});

test("addMonthsToDay прижимает к концу месяца, как Postgres", () => {
  assert.equal(addMonthsToDay("2026-12-12", 1), "2027-01-12");
  assert.equal(addMonthsToDay("2027-01-31", 1), "2027-02-28");
  assert.equal(addMonthsToDay("2028-01-31", 1), "2028-02-29");
  assert.equal(addMonthsToDay("2026-12-31", 12), "2027-12-31");
});

test("границы даты восстановления: завтра … +12 месяцев, по умолчанию +1", () => {
  assert.deepEqual(restoreDateBounds("2026-12-12"), {
    min: "2026-12-13",
    max: "2027-12-12",
    byDefault: "2027-01-12",
  });
});

test("срок восстановления — конец выбранного дня по Нячангу", () => {
  const iso = restoreExpiryIso("2027-01-12");
  assert.equal(iso, "2027-01-12T16:59:59.000Z");
  // Mini App режет дату из ISO: должен остаться выбранный день.
  assert.equal(iso.slice(0, 10), "2027-01-12");
});

test("parseRestoreInput проверяет дату и причину", () => {
  const today = "2026-12-12";
  const ok = parseRestoreInput({ day: "2027-01-12", reason: "  пилот, редко бывает  " }, today);
  assert.deepEqual(ok, { expiresAt: "2027-01-12T16:59:59.000Z", reason: "пилот, редко бывает", error: null });

  const err = (day: string, reason = "причина") => {
    const r = parseRestoreInput({ day, reason }, today);
    return r.error;
  };
  assert.match(err("") ?? "", /дату/);
  assert.match(err("2026-13-99") ?? "", /дату/);
  assert.match(err("2027-02-30") ?? "", /дату/);
  assert.match(err("2026-12-12") ?? "", /не раньше завтра/);
  assert.equal(err("2026-12-13"), null);
  assert.equal(err("2027-12-12"), null);
  assert.match(err("2027-12-13") ?? "", /не позже/);
  assert.match(err("2027-01-12", "   ") ?? "", /причину/);
  assert.match(err("2027-01-12", "x".repeat(501)) ?? "", /500/);
});
