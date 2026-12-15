// Печатный бланк подарочного сертификата: какой шаблон у какой услуги и где
// на нём рамки (решение David от 15.12.2026).
//
// Чистые функции без pdf-lib и файлов: их зовёт и экран «Сертификаты» (решить,
// показывать ли кнопку «Скачать PDF»), и тесты. Сам PDF собирает
// lib/certificatePdf.

export type CertificateTemplate = "basic" | "basic-duo" | "tandem";

// Шаблон выбираем по code услуги, а не по названию: названия переименовывают
// на месте (0024), а code вечен. Детские версии печатаются на тех же бланках,
// заголовки там общие. У остальных услуг бланка нет, кнопки тоже.
const TEMPLATE_BY_SERVICE: Record<string, CertificateTemplate> = {
  "basic-adult": "basic",
  "basic-kid": "basic",
  "basic-duo": "basic-duo",
  "tandem-adult": "tandem",
  "tandem-kid": "tandem",
};

export function certificateTemplateFor(
  serviceCode: string | null | undefined,
): CertificateTemplate | null {
  if (!serviceCode) return null;
  return TEMPLATE_BY_SERVICE[serviceCode] ?? null;
}

// Рамки на бланке в пунктах PDF, отсчёт от левого нижнего угла страницы
// (1678 × 937). Сняты по белым прямоугольникам всех трёх шаблонов: стоят
// одинаково, разброс 1–2 пункта. Поменяется дизайн бланка, перемерить.
export interface CertificateBox {
  page: 0 | 1;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const CERTIFICATE_BOXES = {
  recipient: { page: 0, x: 91, y: 282, width: 458, height: 86 },
  validUntil: { page: 0, x: 593, y: 282, width: 457, height: 86 },
  code: { page: 1, x: 602, y: 264, width: 473, height: 72 },
} as const satisfies Record<string, CertificateBox>;

// Размер шрифта, при котором строка влезает в рамку с полями. Длинное имя
// («Александра Константинопольская») уменьшаем, а не обрезаем: обрезанное
// имя на подарке хуже мелкого.
export function fitFontSize(
  widthAtSize: (size: number) => number,
  maxSize: number,
  maxWidth: number,
  minSize = 14,
): number {
  const width = widthAtSize(maxSize);
  if (width <= maxWidth) return maxSize;
  return Math.max(minSize, Math.floor((maxSize * maxWidth) / width));
}

/** Имя файла: certificate-FG-7K3M-92QD.pdf. Номер уже в виде с дефисами. */
export function certificateFileName(formattedCode: string): string {
  const safe = formattedCode.replace(/[^A-Za-z0-9-]/g, "");
  return `certificate-${safe || "flyguru"}.pdf`;
}
