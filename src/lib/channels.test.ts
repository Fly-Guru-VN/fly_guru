import assert from "node:assert/strict";
import test from "node:test";
import { channelNaming, isPhuQuocSrc } from "./channels";

test("заявку Фукуока узнаём по префиксу метки", () => {
  assert.equal(isPhuQuocSrc("phuquoc-banner"), true);
  assert.equal(isPhuQuocSrc("PhuQuoc-Flyer"), true);
  assert.equal(isPhuQuocSrc(" phuquoc "), true);
  assert.equal(isPhuQuocSrc("instagram"), false);
  assert.equal(isPhuQuocSrc("Пляжи"), false);
  // Заявка без метки (зашёл напрямую) выглядит как раньше.
  assert.equal(isPhuQuocSrc(null), false);
  assert.equal(isPhuQuocSrc(undefined), false);
  assert.equal(isPhuQuocSrc(""), false);
});

test("подпись метки берётся из «Материалов», без материала остаётся меткой", () => {
  const naming = channelNaming([{ src: "phuquoc-banner", label: "Баннер, Фукуок" }]);
  assert.equal(naming.labelOf("phuquoc-banner"), "Баннер, Фукуок");
  assert.equal(channelNaming([]).labelOf("phuquoc-banner"), "phuquoc-banner");
  // Системные и старые каналы по-прежнему переводятся картами.
  assert.equal(naming.labelOf("agent-cabinet"), "Записал агент");
  assert.equal(naming.labelOf(null), null);
});
