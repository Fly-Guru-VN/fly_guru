import assert from "node:assert/strict";
import test from "node:test";
import { bookingServiceCodeFor, channelNaming, isPhuQuocSrc } from "./channels";

test("баннер Фукуока предвыбирает взрослый тандем", () => {
  assert.equal(bookingServiceCodeFor("phuquoc-banner"), "tandem-adult");
  // Регистр в адресе не важен: метку сравниваем приведённой.
  assert.equal(bookingServiceCodeFor("PhuQuoc-Banner"), "tandem-adult");
});

test("остальные метки по-прежнему ведут на базовое обучение", () => {
  assert.equal(bookingServiceCodeFor("instagram"), "basic-adult");
  assert.equal(bookingServiceCodeFor("qr"), "basic-adult");
  // Другие метки Фукуока тандем не получают: услуга задаётся явно по метке.
  assert.equal(bookingServiceCodeFor("phuquoc-flyer"), "basic-adult");
});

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
