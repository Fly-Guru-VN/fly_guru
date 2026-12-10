import { COOKIE_SETTINGS_PLACEHOLDERS } from "@/lib/legal";

// Разбор текстов Политики и Правил (src/content/legal/*.md) для страниц
// /privacy и /terms.
//
// Почему свой разбор, а не библиотека markdown: в двух документах ровно пять
// приёмов (заголовки, абзацы с переносом «\», **жирный**, списки, одна
// таблица), и ради них тащить зависимость с собственным HTML незачем. Всё,
// чего здесь нет, в документах не встречается; тест сверяет, что ни одна
// строка текста при разборе не теряется.

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "br" }
  // «Настройки cookie» в п. 9.2 Политики: кнопка, снова открывающая выбор.
  | { kind: "cookieSettings"; text: string };

export type Block =
  | { type: "heading"; level: 1 | 2 | 3; content: Inline[] }
  | { type: "paragraph"; content: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "table"; head: Inline[][]; rows: Inline[][][] };

const LIST_ITEM = /^(-|\d+\.) /;

// Строки → инлайн: **жирный**, плейсхолдер «Настройки cookie», а между
// строками пробел или перенос (строка, кончающаяся на «\»).
export function parseInline(lines: string[]): Inline[] {
  const out: Inline[] = [];
  lines.forEach((raw, i) => {
    const hardBreak = raw.endsWith("\\");
    const line = hardBreak ? raw.slice(0, -1) : raw;
    out.push(...parseSpans(line));
    if (i < lines.length - 1) out.push(hardBreak ? { kind: "br" } : { kind: "text", text: " " });
  });
  return merge(out);
}

function parseSpans(line: string): Inline[] {
  const out: Inline[] = [];
  line.split(/\*\*(.+?)\*\*/).forEach((part, i) => {
    if (!part) return;
    if (i % 2 === 1) {
      out.push({ kind: "bold", text: part });
      return;
    }
    let rest = part;
    while (rest) {
      const hit = COOKIE_SETTINGS_PLACEHOLDERS.map((p) => ({ p, at: rest.indexOf(p) }))
        .filter((h) => h.at >= 0)
        .sort((a, b) => a.at - b.at)[0];
      if (!hit) {
        out.push({ kind: "text", text: rest });
        break;
      }
      if (hit.at > 0) out.push({ kind: "text", text: rest.slice(0, hit.at) });
      // Квадратные скобки убираем, кавычки оставляем: так написано в тексте.
      out.push({ kind: "cookieSettings", text: hit.p.slice(1, -1) });
      rest = rest.slice(hit.at + hit.p.length);
    }
  });
  return out;
}

// Соседние куски простого текста склеиваем: меньше узлов в разметке.
function merge(items: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const item of items) {
    const prev = out[out.length - 1];
    if (item.kind === "text" && prev?.kind === "text") prev.text += item.text;
    else out.push({ ...item });
  }
  return out;
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

export function parseLegalMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const heading = /^(#{1,3}) (.*)$/.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3,
        content: parseInline([heading[2]]),
      });
      i++;
      continue;
    }

    if (line.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith("|")) {
        rows.push(tableCells(lines[i]));
        i++;
      }
      // Вторая строка таблицы markdown — разделитель |---|---|.
      const [head, , ...body] = rows;
      blocks.push({
        type: "table",
        head: head.map((c) => parseInline([c])),
        rows: body.map((r) => r.map((c) => parseInline([c]))),
      });
      continue;
    }

    const listStart = LIST_ITEM.exec(line);
    if (listStart) {
      const ordered = listStart[1] !== "-";
      const items: Inline[][] = [];
      // Пункт списка: первая строка с маркером, дальше строки с отступом.
      while (i < lines.length) {
        const marker = LIST_ITEM.exec(lines[i]);
        if (!marker || (marker[1] !== "-") !== ordered) break;
        const itemLines = [lines[i].slice(marker[0].length)];
        i++;
        while (i < lines.length && /^\s+\S/.test(lines[i])) {
          itemLines.push(lines[i].trim());
          i++;
        }
        items.push(parseInline(itemLines));
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Абзац: до пустой строки, заголовка, таблицы или начала списка (в
    // документах список идёт сразу под строкой «…:» без пустой строки).
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !LIST_ITEM.test(lines[i]) &&
      !lines[i].startsWith("|") &&
      !/^#{1,3} /.test(lines[i])
    ) {
      paragraph.push(lines[i]);
      i++;
    }
    blocks.push({ type: "paragraph", content: parseInline(paragraph) });
  }

  return blocks;
}

// Весь текст блоков подряд: для теста «ничего не потерялось».
export function blocksPlainText(blocks: Block[]): string {
  const inline = (c: Inline[]) => c.map((x) => (x.kind === "br" ? " " : x.text)).join("");
  return blocks
    .map((b) => {
      if (b.type === "heading" || b.type === "paragraph") return inline(b.content);
      if (b.type === "list") return b.items.map(inline).join(" ");
      return [b.head, ...b.rows].map((r) => r.map(inline).join(" ")).join(" ");
    })
    .join(" ");
}
