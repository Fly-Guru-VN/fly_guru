import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import {
  CERTIFICATE_BOXES,
  fitFontSize,
  type CertificateBox,
  type CertificateTemplate,
} from "@/lib/certificateTemplate";

// Готовый к печати сертификат: шаблон из src/assets/certificates, поверх его
// пустых рамок вписываем «Кому», «Действителен до» и номер.
//
// Шаблоны лежат не в public: пустой бланк с логотипом школы не должен
// скачиваться по прямой ссылке. На Vercel файлы попадают в функцию через
// outputFileTracingIncludes в next.config.ts.
//
// Каждая страница шаблона это одна картинка без текстового слоя, поэтому
// текст просто рисуется сверху; сам бланк не меняется.

const ASSETS = path.join(process.cwd(), "src/assets/certificates");

// Тёмно-синий заголовков бланка: вписанное выглядит частью шаблона.
const INK = rgb(0.07, 0.15, 0.27);

// Высота заглавных Manrope в долях кегля. По ней центрируем строку в рамке:
// и в имени, и в дате, и в номере глаз выравнивает именно по заглавным/цифрам.
const CAP_HEIGHT = 0.72;
const BOX_PADDING = 24;

export interface CertificatePdfInput {
  template: CertificateTemplate;
  recipient: string | null;
  validUntil: string; // «15.03.2027»
  code: string; // «FG-7K3M-92QD»
}

function drawCentered(
  page: PDFPage,
  font: PDFFont,
  text: string,
  box: CertificateBox,
  maxSize: number,
) {
  const size = fitFontSize(
    (s) => font.widthOfTextAtSize(text, s),
    maxSize,
    box.width - BOX_PADDING * 2,
  );
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - size * CAP_HEIGHT) / 2,
    size,
    font,
    color: INK,
  });
}

export async function buildCertificatePdf(input: CertificatePdfInput): Promise<Uint8Array> {
  const [templateBytes, fontBytes] = await Promise.all([
    readFile(path.join(ASSETS, `${input.template}.pdf`)),
    readFile(path.join(ASSETS, "Manrope-Bold.ttf")),
  ]);

  const doc = await PDFDocument.load(templateBytes);
  doc.registerFontkit(fontkit);
  // subset: в файл уходят только нужные буквы, а не весь шрифт.
  const font = await doc.embedFont(fontBytes, { subset: true });
  const pages = doc.getPages();
  const at = (box: CertificateBox) => pages[box.page];

  const recipient = input.recipient?.trim();
  if (recipient) drawCentered(at(CERTIFICATE_BOXES.recipient), font, recipient, CERTIFICATE_BOXES.recipient, 40);
  drawCentered(at(CERTIFICATE_BOXES.validUntil), font, input.validUntil, CERTIFICATE_BOXES.validUntil, 40);
  drawCentered(at(CERTIFICATE_BOXES.code), font, input.code, CERTIFICATE_BOXES.code, 40);

  doc.setTitle(`Сертификат FlyGuru ${input.code}`);
  doc.setAuthor("FlyGuru");
  // Метаданные шаблона (программа, где его рисовали) нам не нужны.
  doc.setProducer("FlyGuru");
  doc.setCreator("FlyGuru");

  return doc.save();
}
