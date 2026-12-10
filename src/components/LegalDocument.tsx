import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Container } from "@/components/ui";
import { CookieSettingsLink } from "@/components/CookieSettingsLink";
import { localeAlternates } from "@/lib/alternates";
import { ogMeta } from "@/lib/og";
import {
  fillLegalPlaceholders,
  legalDocLocale,
  type LegalDoc,
} from "@/lib/legal";
import { parseLegalMarkdown, type Block, type Inline } from "@/lib/legalMarkdown";

// Страницы /privacy и /terms: утверждённый текст из src/content/legal.
//
// Файл читается при сборке: страницы статические (force-static), на каждый
// язык сайта собирается своя копия. На ru русский текст, на остальных шести
// английский, пока нет переводов.

function loadDocument(doc: LegalDoc, siteLocale: string) {
  const docLocale = legalDocLocale(siteLocale);
  const source = readFileSync(
    path.join(process.cwd(), "src/content/legal", `${doc}-${docLocale}.md`),
    "utf8",
  );
  const blocks = parseLegalMarkdown(fillLegalPlaceholders(source, docLocale));
  return { docLocale, blocks };
}

function inlineText(content: Inline[]): string {
  return content.map((x) => (x.kind === "br" ? " " : x.text)).join("");
}

export async function legalMetadata(doc: LegalDoc, locale: string): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: "Legal" });
  const { blocks } = loadDocument(doc, locale);
  const h1 = blocks.find((b) => b.type === "heading" && b.level === 1);
  // В заголовке документа уже есть «FlyGuru»: без absolute шаблон layout
  // дописал бы его второй раз.
  const title = h1 && h1.type === "heading" ? inlineText(h1.content) : "FlyGuru";
  const description = t(doc === "privacy" ? "privacyDescription" : "termsDescription");
  return {
    title: { absolute: title },
    description,
    alternates: localeAlternates(locale, `/${doc}`),
    ...ogMeta({ locale, title, description }),
  };
}

function renderInline(content: Inline[]) {
  return content.map((x, i) => {
    if (x.kind === "br") return <br key={i} />;
    if (x.kind === "bold") return <strong key={i} className="font-semibold">{x.text}</strong>;
    if (x.kind === "cookieSettings")
      return (
        <CookieSettingsLink key={i} className="font-semibold text-primary underline underline-offset-2 hover:text-primary-strong">
          {x.text}
        </CookieSettingsLink>
      );
    return x.text;
  });
}

function renderBlock(block: Block, i: number) {
  switch (block.type) {
    case "heading":
      if (block.level === 1)
        return (
          <h1 key={i} className="text-3xl font-bold tracking-tight sm:text-4xl">
            {renderInline(block.content)}
          </h1>
        );
      return (
        <h2 key={i} className="mt-10 text-xl font-bold sm:text-2xl">
          {renderInline(block.content)}
        </h2>
      );
    case "paragraph":
      return (
        <p key={i} className="mt-4">
          {renderInline(block.content)}
        </p>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag key={i} className={`mt-2 space-y-1 pl-6 ${block.ordered ? "list-decimal" : "list-disc"}`}>
          {block.items.map((item, j) => (
            <li key={j}>{renderInline(item)}</li>
          ))}
        </Tag>
      );
    }
    case "table":
      return (
        <div key={i} className="mt-4 overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-primary/5">
              <tr>
                {block.head.map((cell, j) => (
                  <th key={j} className="px-3 py-2 font-semibold">
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-t border-line">
                  {row.map((cell, j) => (
                    // Возраст и вес короткие и не рвутся («до 60 / кг»),
                    // переносится только название программы.
                    <td key={j} className={`px-3 py-2 ${j > 0 ? "whitespace-nowrap" : ""}`}>
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export function LegalDocument({ doc, locale }: { doc: LegalDoc; locale: string }) {
  const { docLocale, blocks } = loadDocument(doc, locale);
  return (
    <Container className="py-12 sm:py-16">
      {/* lang у самого текста: на de/es/… документ английский, и читалке
          экрана и переносам нужен его настоящий язык, а не язык сайта. */}
      <article lang={docLocale} className="mx-auto max-w-3xl leading-relaxed text-ink">
        {blocks.map(renderBlock)}
      </article>
    </Container>
  );
}
