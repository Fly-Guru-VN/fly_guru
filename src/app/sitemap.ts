import type { MetadataRoute } from "next";
import { HREFLANG, LOCALES, DEFAULT_LOCALE, localePath } from "@/i18n/locales";
import { SITE_URL } from "@/lib/site";
import { shopProducts } from "@/content/shop";
import { getSitemapPosts } from "@/lib/journalData";

// sitemap.xml — список страниц, которые мы САМИ предлагаем поисковику. Next
// отдаёт его по /sitemap.xml, ссылка на него стоит в robots.ts.
//
// Перечисляем только живые публичные страницы: пустая заглушка в выдаче хуже,
// чем её отсутствие. Кабинеты и /thanks закрыты в robots.ts. Магазин попал сюда
// в сентябре 2026, когда в нём появился каталог; карточки товаров берутся из
// справочника, чтобы новый товар не пришлось дописывать сюда руками.
//
// priority — относительная важность внутри нашего же сайта (подсказка, не
// приказ). changeFrequency — как часто содержимое реально меняется.
const PAGES: { path: string; priority: number; changeFrequency: "weekly" | "monthly" }[] = [
  { path: "/", priority: 1, changeFrequency: "weekly" },
  { path: "/training", priority: 0.9, changeFrequency: "monthly" },
  { path: "/tandem", priority: 0.8, changeFrequency: "monthly" },
  { path: "/prices", priority: 0.8, changeFrequency: "weekly" },
  { path: "/club", priority: 0.6, changeFrequency: "monthly" },
  { path: "/reviews", priority: 0.6, changeFrequency: "weekly" },
  { path: "/contacts", priority: 0.5, changeFrequency: "monthly" },
  { path: "/shop", priority: 0.7, changeFrequency: "weekly" },
  // Политика и Правила (10.12.2026): нужны в индексе, чтобы их находили по
  // названию, но важнее любой страницы услуг они не становятся.
  { path: "/privacy", priority: 0.2, changeFrequency: "monthly" },
  { path: "/terms", priority: 0.2, changeFrequency: "monthly" },
  ...shopProducts.map((p) => ({
    path: `/shop/${p.id}`,
    priority: 0.5,
    changeFrequency: "monthly" as const,
  })),
];

// Журнал (0064) живёт в базе: публикация в кабинете сбрасывает кэш карты
// (revalidatePath в admin/journal/actions), revalidate — страховка.
export const revalidate = 3600;

// lastModified НЕ указываем намеренно. Раньше там стояло время сборки, и при
// каждом деплое все страницы «менялись» разом — Google такое быстро замечает и
// перестаёт верить этой дате на сайте совсем. Честной даты правки страницы у
// нас нет, а без поля робот ходит по своему расписанию.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [...staticPages(), ...(await journalPages())];
}

function staticPages(): MetadataRoute.Sitemap {
  // Каждая страница попадает в карту семь раз — по разу на язык. Рядом с
  // каждой перечисляем все её переводы (hreflang): так поисковик понимает, что
  // /training и /de/training — это одна и та же страница на разных языках, а не
  // двойники, и показывает немцу немецкую версию.
  return PAGES.flatMap(({ path, priority, changeFrequency }) => {
    const languages = Object.fromEntries([
      ...LOCALES.map((locale) => [
        HREFLANG[locale],
        `${SITE_URL}${localePath(locale, path)}`,
      ]),
      // Для языков, которых у нас нет вовсе (японец, араб), поисковик должен
      // предложить что-то одно — отдаём версию по умолчанию.
      ["x-default", `${SITE_URL}${localePath(DEFAULT_LOCALE, path)}`],
    ]);

    return LOCALES.map((locale) => ({
      url: `${SITE_URL}${localePath(locale, path)}`,
      changeFrequency,
      priority,
      alternates: { languages },
    }));
  });
}

// Журнал. Посты пока только на русском, поэтому в карте один адрес на пост,
// без языковых двойников и hreflang (у /en/journal/… canonical ведёт сюда же).
//
// lastModified здесь честный, в отличие от страниц выше: это дата публикации
// или последней правки текста, её ставит сама публикация, а не сборка.
async function journalPages(): Promise<MetadataRoute.Sitemap> {
  const posts = await getSitemapPosts();
  return [
    { url: `${SITE_URL}/journal`, changeFrequency: "weekly", priority: 0.6 },
    ...posts.map((post) => ({
      url: `${SITE_URL}/journal/${post.slug}`,
      lastModified: post.lastModified,
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
  ];
}
