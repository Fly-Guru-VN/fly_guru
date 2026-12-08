import assert from "node:assert/strict";
import test from "node:test";
import {
  bookTarget,
  composeMaterialTag,
  linkTargetLabel,
  locationOfTag,
  parseLinkTarget,
  resolveLinkTarget,
  tagSuffix,
} from "./materialLinks";

test("канал без выбранной страницы ведёт себя как раньше", () => {
  assert.deepEqual(resolveLinkTarget(null, "i"), { kind: "page", page: "home", path: "/" });
  assert.deepEqual(resolveLinkTarget(null, "b"), { kind: "book", serviceCode: "basic-adult" });
  // Испорченное значение не роняет ссылку, а тоже даёт старое поведение.
  assert.deepEqual(resolveLinkTarget("нет-такой", "i"), { kind: "page", page: "home", path: "/" });
  assert.deepEqual(resolveLinkTarget("book:", "b"), { kind: "book", serviceCode: "basic-adult" });
});

test("выбранная страница одна для обеих ссылок канала", () => {
  const tandem = { kind: "page", page: "tandem", path: "/tandem" };
  assert.deepEqual(resolveLinkTarget("tandem", "i"), tandem);
  assert.deepEqual(resolveLinkTarget("tandem", "b"), tandem);
  const form = { kind: "book", serviceCode: "tandem-adult" };
  assert.deepEqual(resolveLinkTarget(bookTarget("tandem-adult"), "i"), form);
  assert.deepEqual(resolveLinkTarget(bookTarget("tandem-adult"), "b"), form);
});

test("подпись того, куда ведёт канал", () => {
  const names = (code: string) => (code === "tandem-adult" ? "Полёт в тандеме (взрослый)" : null);
  assert.equal(linkTargetLabel("prices", names), "Цены");
  assert.equal(linkTargetLabel("book:tandem-adult", names), "Форма записи · Полёт в тандеме (взрослый)");
  // Услугу удалили: показываем хотя бы код.
  assert.equal(linkTargetLabel("book:old-service", names), "Форма записи · old-service");
  assert.equal(linkTargetLabel(null, names), null);
  assert.equal(parseLinkTarget("book:Tandem Adult"), null);
});

test("метке Фукуока префикс добавляется сам", () => {
  assert.deepEqual(composeMaterialTag("phuquoc", "flyer"), { tag: "phuquoc-flyer" });
  assert.deepEqual(composeMaterialTag("phuquoc", " Flyer "), { tag: "phuquoc-flyer" });
  // Вписали целиком: второй раз не добавляем.
  assert.deepEqual(composeMaterialTag("phuquoc", "phuquoc-banner"), { tag: "phuquoc-banner" });
  assert.ok("error" in composeMaterialTag("phuquoc", ""));
  assert.ok("error" in composeMaterialTag("phuquoc", "x".repeat(23)));
  assert.deepEqual(composeMaterialTag("phuquoc", "x".repeat(22)), { tag: `phuquoc-${"x".repeat(22)}` });
});

test("метки Нячанга не могут начинаться с phuquoc", () => {
  assert.deepEqual(composeMaterialTag("nhatrang", "Instagram"), { tag: "instagram" });
  assert.ok("error" in composeMaterialTag("nhatrang", "phuquoc-flyer"));
  assert.ok("error" in composeMaterialTag("nhatrang", "a"));
  assert.ok("error" in composeMaterialTag("nhatrang", "with space"));
});

test("точку канала видно по метке", () => {
  assert.equal(locationOfTag("phuquoc-banner"), "phuquoc");
  assert.equal(locationOfTag("instagram"), "nhatrang");
  assert.equal(tagSuffix("phuquoc-banner"), "banner");
  assert.equal(tagSuffix("instagram"), "instagram");
});
