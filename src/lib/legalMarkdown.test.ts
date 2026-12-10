import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blocksPlainText, parseInline, parseLegalMarkdown } from "@/lib/legalMarkdown";
import { fillLegalPlaceholders, LEGAL_DOCS } from "@/lib/legal";

// Тексты Политики и Правил (src/content/legal). Запуск: npm test
//
// Документы утверждены дословно, поэтому главное: разбор не теряет и не
// переставляет ни одного слова, а нумерация пунктов остаётся как в тексте.

const FILES = ["privacy-ru", "privacy-en", "terms-ru", "terms-en"] as const;
const read = (name: string) => readFileSync(`src/content/legal/${name}.md`, "utf8");

// Тот же текст, но без разметки markdown: что должен увидеть человек.
function plain(md: string): string {
  return md
    .split("\n")
    .filter((l) => !/^\|[-|\s]+\|$/.test(l.trim()))
    .map((l) =>
      (/^#{1,3} /.test(l) ? l.replace(/^#{1,3} /, "") : l.replace(/^(-|\d+\.) /, ""))
        .replace(/\\$/, "")
        .replace(/\*\*/g, "")
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim())
        .join(" "),
    )
    .join(" ")
    .replace(/\[(«Настройки cookie»|"Cookie settings")\]/g, "$1");
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

for (const name of FILES) {
  test(`${name}: разбор не теряет текст`, () => {
    const md = read(name);
    assert.equal(squash(blocksPlainText(parseLegalMarkdown(md))), squash(plain(md)));
  });
}

test("версия в тексте совпадает с константой", () => {
  for (const name of FILES) {
    const doc = name.startsWith("privacy") ? "privacy" : "terms";
    const version = LEGAL_DOCS[doc].version;
    assert.match(read(name), new RegExp(`(Версия|Version) ${version.replace(".", "\\.")}\\\\`));
  }
});

test("плейсхолдер даты заполняется, других скобок не остаётся", () => {
  for (const name of FILES) {
    const locale = name.endsWith("-ru") ? "ru" : "en";
    const filled = fillLegalPlaceholders(read(name), locale);
    assert.doesNotMatch(filled, /\[(дата публикации|publication date)\]/);
    const blocks = parseLegalMarkdown(filled);
    assert.doesNotMatch(blocksPlainText(blocks), /\[|\]/);
  }
});

test("«Настройки cookie» в политике становятся кнопкой", () => {
  for (const name of ["privacy-ru", "privacy-en"]) {
    const json = JSON.stringify(parseLegalMarkdown(read(name)));
    assert.match(json, /"kind":"cookieSettings"/);
  }
});

test("таблица п. 2.1 Правил: шапка и пять программ", () => {
  const table = parseLegalMarkdown(read("terms-ru")).find((b) => b.type === "table");
  assert.ok(table && table.type === "table");
  assert.equal(table.head.length, 3);
  assert.equal(table.rows.length, 5);
});

test("нумерованный список п. 4.1 Правил: семь пунктов", () => {
  const ordered = parseLegalMarkdown(read("terms-ru")).filter(
    (b) => b.type === "list" && b.ordered,
  );
  assert.equal(ordered.length, 1);
  assert.equal(ordered[0].type === "list" && ordered[0].items.length, 7);
});

test("перенос строки и жирный", () => {
  assert.deepEqual(parseInline(["Версия 1.0\\", "**Школа**: Denis"]), [
    { kind: "text", text: "Версия 1.0" },
    { kind: "br" },
    { kind: "bold", text: "Школа" },
    { kind: "text", text: ": Denis" },
  ]);
});
