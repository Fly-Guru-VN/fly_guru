import type { Metadata } from "next";
import type { ReactNode } from "react";
import { cache } from "react";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { DEFAULT_LOCALE } from "@/i18n/locales";
import { createAdminClient } from "@/lib/supabase/admin";
import { LINK_TAG_RE, normChannel } from "@/lib/channels";
import {
  DEFAULT_BOOK_SERVICE,
  resolveLinkTarget,
  type LinkPageKey,
} from "@/lib/materialLinks";
import { getActiveServices } from "@/lib/services";
import { LinkMark } from "@/components/LinkMark";
import { BookingForm } from "@/components/BookingForm";
import { Container, Section } from "@/components/ui";
import * as Home from "../page";
import * as Training from "../training/page";
import * as Tandem from "../tandem/page";
import * as Club from "../club/page";
import * as Prices from "../prices/page";
import * as Reviews from "../reviews/page";
import * as Contacts from "../contacts/page";
import * as Shop from "../shop/page";
import * as Journal from "../journal/page";

// Короткие ссылки каналов: /i/<метка> и /b/<метка> (08.12.2026).
//
// Раньше /i всегда показывала главную, а /b форму записи. Теперь у канала в
// «Материалах» есть настройка «куда ведёт» (materials.target, 0073), и обе
// ссылки открывают выбранное. Каналы без настройки работают по-старому (см.
// resolveLinkTarget): ссылки, раскиданные по профилям и напечатанные на
// баннерах, не меняются.
//
// Страница открывается прямо по короткому адресу, без редиректа: гостю с QR
// лишний переход ни к чему. Компоненты страниц те же, что у самого сайта,
// второй копии, которая начнёт отставать, нет.

type PageParams = { params: Promise<{ locale: string }> };
type PageModule = {
  default: (props: PageParams) => Promise<ReactNode>;
  generateMetadata?: (props: PageParams) => Promise<Metadata>;
};

const PAGES: Record<LinkPageKey, PageModule> = {
  home: Home,
  training: Training,
  tandem: Tandem,
  club: Club,
  prices: Prices,
  reviews: Reviews,
  contacts: Contacts,
  shop: Shop,
  journal: Journal,
};

type Props = { params: Promise<{ locale: string; src: string }> };

// Куда ведёт канал. Таблица materials закрыта RLS (её читают только офис),
// поэтому читаем служебным ключом и только одно поле. Не прочиталось (сбой
// базы, 0073 ещё не накатана) — ссылка ведёт себя по-старому, а не падает:
// гость с баннера должен попасть хоть куда-то. cache: метаданные и сама
// страница спрашивают одно и то же в одном запросе.
const loadTarget = cache(async (src: string): Promise<string | null> => {
  const { data, error } = await createAdminClient()
    .from("materials")
    .select("target")
    .eq("src", normChannel(src))
    .maybeSingle();
  if (error) {
    console.error("[tagged-link] не прочитан канал:", error.message);
    return null;
  }
  return (data?.target as string | null | undefined) ?? null;
});

// Адрес страницы на языке гостя: у русского префикса нет (as-needed).
function localePath(locale: string, path: string): string {
  if (locale === DEFAULT_LOCALE) return path;
  return path === "/" ? `/${locale}` : `/${locale}${path}`;
}

export async function taggedLinkMetadata(
  { params }: Props,
  via: "i" | "b",
): Promise<Metadata> {
  const { locale, src } = await params;
  // Посадочная под рекламу: гость приходит по ссылке, а не из поиска.
  const robots = { index: false, follow: true };
  if (!LINK_TAG_RE.test(src)) return { robots };

  const target = resolveLinkTarget(await loadTarget(src), via);
  if (target.kind === "book") {
    const t = await getTranslations({ locale, namespace: "BookingLanding" });
    // Без «· FlyGuru» в строке: шаблон заголовка из layout допишет его сам.
    return { robots, title: t("metaTitle"), description: t("metaDescription") };
  }
  const page = PAGES[target.page];
  const meta = page.generateMetadata
    ? await page.generateMetadata({ params: Promise.resolve({ locale }) })
    : {};
  return { ...meta, robots };
}

export async function renderTaggedLink({ params }: Props, via: "i" | "b") {
  const { locale, src } = await params;
  setRequestLocale(locale);

  // Метку подставить можно любую, не только заведённую в «Материалах»:
  // незнакомую видно во вкладке «Источники» отдельной строкой. Формат при
  // этом проверяем: в адрес можно вписать что угодно, а метка уходит в базу.
  if (!LINK_TAG_RE.test(src)) notFound();

  const target = resolveLinkTarget(await loadTarget(src), via);

  if (target.kind === "page") {
    const Page = PAGES[target.page].default;
    return (
      <>
        {/* Служебный адрес стираем: гость видит обычный адрес страницы. */}
        <LinkMark src={src} via={via} cleanTo={localePath(locale, target.path)} />
        <Page params={Promise.resolve({ locale })} />
      </>
    );
  }

  return <TaggedBookingLanding src={src} via={via} serviceCode={target.serviceCode} />;
}

// Форма записи по ссылке канала (бывшая страница /b, 12.08.2026): короткая
// ссылка сразу к полям, без главной и прокрутки. Адрес здесь НЕ чистим: он
// короткий, человеческий и ведёт именно туда, где гость стоит. Заявка увезёт
// метку сама: форма читает её из браузера (lib/attribution).
async function TaggedBookingLanding({
  src,
  via,
  serviceCode,
}: {
  src: string;
  via: "i" | "b";
  serviceCode: string;
}) {
  const t = await getTranslations("BookingLanding");
  const services = await getActiveServices();
  // Ищем по code, а не по названию: названия услуг переводятся и правятся в
  // админке. Услугу из настройки канала скрыли или удалили: ставим базовое
  // обучение, как у ссылок без настройки.
  const defaultServiceId = (
    services.find((s) => s.code === serviceCode) ??
    services.find((s) => s.code === DEFAULT_BOOK_SERVICE)
  )?.id;

  return (
    <>
      <LinkMark src={src} via={via} />

      <Section className="pt-10 sm:pt-14">
        <Container>
          <div className="mx-auto max-w-lg">
            <h1 className="text-3xl font-bold leading-tight sm:text-4xl">
              {t("title")}
            </h1>
            <p className="mt-3 text-lg text-muted">{t("text")}</p>
            <div className="mt-8 rounded-3xl border border-line bg-surface p-6 shadow-sm sm:p-8">
              <BookingForm services={services} defaultServiceId={defaultServiceId} />
            </div>
          </div>
        </Container>
      </Section>
    </>
  );
}
