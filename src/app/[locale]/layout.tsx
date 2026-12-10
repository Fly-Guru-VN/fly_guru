import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { Manrope } from "next/font/google";
import { notFound } from "next/navigation";
import { NextIntlClientProvider, hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { DEFAULT_LOCALE } from "@/i18n/locales";
import { SiteHeader } from "@/components/SiteHeader";
import { PageTransition } from "@/components/PageTransition";
import { SiteFooter } from "@/components/SiteFooter";
import { MobileTabBar } from "@/components/MobileTabBar";
import { SwipeNav } from "@/components/SwipeNav";
import { Attribution } from "@/components/Attribution";
import { BookingProvider } from "@/components/BookingProvider";
import { HideInMiniApp } from "@/components/HideInMiniApp";
import { CookieBanner } from "@/components/CookieBanner";
import { GoogleAnalytics } from "@/components/GoogleAnalytics";
import { getActiveServices } from "@/lib/services";
import { SITE_URL } from "@/lib/site";
import { ogMeta } from "@/lib/og";
import "../globals.css";

// Self-hosted шрифт (грузится с нашего домена, без обращения к Google на клиенте).
const font = Manrope({
  subsets: ["latin", "cyrillic"],
  variable: "--font-app",
});

// Google Analytics 4 (компонент GoogleAnalytics) грузится только после
// «Принять» в баннере cookie и только на публичных страницах (п. 9.2
// Политики, решение David 10.12.2026). Здесь решаем одно: можно ли ему
// вообще работать в этой сборке.
//
// Тег ставим только на бою. На localhost NODE_ENV === "development", и без этой
// проверки каждая наша отладка попадала бы в отчёты как визит клиента.
// Preview-деплои Vercel отсекаем отдельно: если системная переменная не
// прокинута в сборку, условие остаётся истинным — лучше лишний preview в
// статистике, чем молча потерянный счётчик на проде.
const GA_ENABLED =
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PUBLIC_VERCEL_ENV !== "preview";

// Метаданные собираются на каждый язык отдельно: страница обязана честно
// сказать мессенджеру и поисковику, на каком она языке (og:locale). Тексты
// заголовка и описания пока русские — они переедут в messages на этапе
// переводов.
//
// Сами canonical и hreflang здесь НЕ проставляем: alternates в layout
// унаследовались бы всеми страницами разом, и у /training canonical стал бы
// адресом главной. Их ставит каждая страница через localeAlternates, плюс
// sitemap.xml.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const appLocale = hasLocale(routing.locales, locale) ? locale : DEFAULT_LOCALE;
  const t = await getTranslations({ locale: appLocale, namespace: "Meta" });
  const title = t("title");
  const description = t("description");

  return {
  // metadataBase превращает относительные пути ниже (/og/ru.jpg) в абсолютные.
  // Без него Next не может собрать og:image, а мессенджеры показывают ссылку
  // голым текстом — именно так flyguru.pro и уходила клиентам в WhatsApp.
  metadataBase: new URL(SITE_URL),
  title: {
    default: title,
    template: "%s · FlyGuru",
  },
  description,
  // Превью ссылки — карточка главной на языке страницы (см. lib/og). Страницы
  // разделов и товаров задают свою.
  ...ogMeta({ locale: appLocale, title, description }),
  };
}

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  setRequestLocale(locale);

  // Все активные услуги (любой формат проката) — для единой модалки записи.
  // Грузим один раз здесь, раздаём через BookingProvider всем кнопкам сайта.
  const services = await getActiveServices();

  return (
    // data-scroll-behavior — обязательная пара к `html { scroll-behavior: smooth }`
    // из globals.css. По этому атрибуту Next на переходе между страницами
    // временно гасит плавную прокрутку. Без него его собственная прокрутка
    // наверх уезжала плавно, Next тут же мерил ещё старую позицию, решал, что
    // верх страницы не в кадре, и добивал scrollIntoView — новая страница
    // открывалась прокрученной на высоту шапки, с обрезанным первым экраном.
    <html
      lang={locale}
      data-scroll-behavior="smooth"
      className={`${font.variable} h-full`}
    >
      <body className="flex min-h-full flex-col">
        <NextIntlClientProvider>
          {/* Невидимая «ловушка меток» источника — работает на всех страницах. */}
          <Attribution />
          <BookingProvider services={services}>
            <HideInMiniApp>
              <SiteHeader />
            </HideInMiniApp>
            <main className="flex-1">
              {/* SwipeNav снаружи PageTransition: пролистывание пальцем двигает
                  всё содержимое страницы разом, а появление после перехода
                  остаётся на PageTransition — он для этого и заведён. */}
              <SwipeNav>
                <PageTransition>{children}</PageTransition>
              </SwipeNav>
            </main>
            <HideInMiniApp>
              <SiteFooter />
            </HideInMiniApp>
            {/* Нижняя панель разделов на телефоне. Стоит последней, потому что
                рисуется поверх всего и сама же добавляет подвалу нижнее поле
                под свою высоту (в кабинетах её нет — там панель своя). */}
            <MobileTabBar />
            {/* Уведомление о cookie: над нижней панелью, в кабинетах и Mini
                App его нет. Внутри провайдера переводов: тексты на 7 языках. */}
            <CookieBanner />
            {/* GA4: только с согласия на cookie, см. GoogleAnalytics. */}
            <GoogleAnalytics enabled={GA_ENABLED} />
          </BookingProvider>
        </NextIntlClientProvider>
        {/* Счётчик посещений Vercel: считает визиты и просмотры страниц БЕЗ
            cookie и без личных данных, поэтому баннер согласия не нужен.
            Данные — во вкладке Analytics проекта на Vercel. */}
        <Analytics />
      </body>
    </html>
  );
}
