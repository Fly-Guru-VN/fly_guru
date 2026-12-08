import assert from "node:assert/strict";
import test from "node:test";
import { bookingServiceCodeFor } from "./channels";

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

