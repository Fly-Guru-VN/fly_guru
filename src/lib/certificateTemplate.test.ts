import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  CERTIFICATE_BOXES,
  certificateFileName,
  certificateTemplateFor,
  fitFontSize,
} from "@/lib/certificateTemplate";
import { buildCertificatePdf } from "@/lib/certificatePdf";

// Печатный бланк сертификата (решение David 15.12.2026). Запуск: npm test

test("шаблон выбирается по code услуги, детские версии на тех же бланках", () => {
  assert.equal(certificateTemplateFor("basic-adult"), "basic");
  assert.equal(certificateTemplateFor("basic-kid"), "basic");
  assert.equal(certificateTemplateFor("basic-duo"), "basic-duo");
  assert.equal(certificateTemplateFor("tandem-adult"), "tandem");
  assert.equal(certificateTemplateFor("tandem-kid"), "tandem");
});

test("у остальных услуг бланка нет", () => {
  for (const code of ["excursion", "safari", "individual-training", "rental", "", null, undefined]) {
    assert.equal(certificateTemplateFor(code), null, String(code));
  }
});

test("короткая строка печатается полным кеглем, длинная уменьшается до рамки", () => {
  const perPoint = (chars: number) => (size: number) => chars * size * 0.6;
  assert.equal(fitFontSize(perPoint(12), 40, 400), 40);
  const size = fitFontSize(perPoint(40), 40, 400);
  assert.ok(size < 40 && perPoint(40)(size) <= 400);
  // Ниже минимума не уходим: лучше чуть вылезти за поля, чем стать нечитаемым.
  assert.equal(fitFontSize(perPoint(500), 40, 400), 14);
});

test("имя файла с номером и без мусора", () => {
  assert.equal(certificateFileName("FG-7K3M-92QD"), "certificate-FG-7K3M-92QD.pdf");
  assert.equal(certificateFileName('a"b/c'), "certificate-abc.pdf");
  assert.equal(certificateFileName(""), "certificate-flyguru.pdf");
});

test("рамки внутри страницы бланка", () => {
  for (const box of Object.values(CERTIFICATE_BOXES)) {
    assert.ok(box.x > 0 && box.x + box.width < 1678);
    assert.ok(box.y > 0 && box.y + box.height < 937);
  }
});

// Настоящая сборка из файлов в src/assets: ловит пропавший шаблон или шрифт
// и кириллицу, которой нет в шрифте (pdf-lib тогда падает).
for (const template of ["basic", "basic-duo", "tandem"] as const) {
  test(`PDF собирается из шаблона ${template}`, async () => {
    const bytes = await buildCertificatePdf({
      template,
      recipient: "Ёлка Щукина-Эйхман",
      validUntil: "15.03.2027",
      code: "FG-7K3M-92QD",
    });
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), 2);
    assert.equal(doc.getTitle(), "Сертификат FlyGuru FG-7K3M-92QD");
  });
}

test("без получателя рамка «Кому» остаётся пустой, PDF собирается", async () => {
  const bytes = await buildCertificatePdf({
    template: "tandem",
    recipient: "   ",
    validUntil: "15.03.2027",
    code: "FG-7K3M-92QD",
  });
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 2);
});
