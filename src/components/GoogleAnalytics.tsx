"use client";

import { useEffect } from "react";
import Script from "next/script";
import { usePathname } from "@/i18n/navigation";
import { isPublicSitePath } from "./nav";
import { useCookieConsent } from "./useCookieConsent";

// Счётчик Google Analytics 4 (аккаунт flyguru.pro). ID публичный по своей
// природе: он и так виден в исходнике страницы.
const GA_ID = "G-QXK4DXPN3X";

// Флаг отключения, который gtag сам проверяет перед каждой отправкой.
const DISABLE_FLAG = `ga-disable-${GA_ID}`;

// GA ставит cookie _ga и _ga_<поток> на домен второго уровня. Стираем оба
// варианта (с доменом и без), иначе после «Отказаться» они дожили бы свои
// два года.
function dropGaCookies() {
  const host = window.location.hostname;
  const domains = ["", host, `.${host.replace(/^www\./, "")}`];
  for (const raw of document.cookie.split(";")) {
    const name = raw.split("=")[0]?.trim();
    if (!name || !(name === "_ga" || name.startsWith("_ga_"))) continue;
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; path=/${domain ? `; domain=${domain}` : ""}`;
    }
  }
}

// Тег GA4 грузится только после «Принять» в баннере cookie (п. 9.2 Политики).
// До выбора, после отказа, в кабинетах и в Mini App его нет вовсе.
//
// Если гость сначала принял, а потом в «Настройках cookie» отказался, скрипт
// уже в странице и выгрузить его нельзя: выключаем отправку флагом и стираем
// cookie. Тот же флаг глушит счётчик, если с сайта перешли в кабинет без
// перезагрузки (GA считает такие переходы сам, по истории браузера).
//
// enabled приходит из layout: на localhost и в preview-деплоях тег не ставим.
export function GoogleAnalytics({ enabled }: { enabled: boolean }) {
  const pathname = usePathname();
  const { choice } = useCookieConsent();
  const allowed = enabled && choice === "granted" && isPublicSitePath(pathname);

  useEffect(() => {
    if (!enabled) return;
    (window as unknown as Record<string, boolean>)[DISABLE_FLAG] = !allowed;
    if (choice === "denied") dropGaCookies();
  }, [enabled, allowed, choice]);

  if (!allowed) return null;

  // Загрузчик gtag.js и инициализация по инструкции GA4. afterInteractive:
  // Next вставит их после гидрации, счётчик не задерживает первый экран.
  // Переходы между страницами GA4 считает сам (Enhanced measurement, история
  // браузера), отдельного кода не нужно.
  return (
    <>
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`}
        strategy="afterInteractive"
      />
      <Script id="ga4" strategy="afterInteractive">
        {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', '${GA_ID}');`}
      </Script>
    </>
  );
}
