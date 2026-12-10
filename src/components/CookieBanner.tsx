"use client";

import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import { saveCookieConsent } from "@/lib/cookieConsent";
import { isPublicSitePath } from "./nav";
import { useCookieConsent } from "./useCookieConsent";

// Уведомление о cookie Google Analytics (п. 9.2 Политики, декрет 356/2025).
//
// Показываем, пока гость не выбрал, и снова по ссылке «Настройки cookie».
// «Принять» и «Отказаться» намеренно одинаковые: согласие должно быть
// свободным, а яркая «Принять» рядом с бледной «Отказаться» и есть тот самый
// тёмный паттерн, который закон запрещает.
//
// На телефоне баннер стоит НАД нижней панелью разделов (её высота 3.75rem +
// безопасная зона), чтобы не закрывать оранжевую кнопку записи. На ПК
// полоса во всю ширину снизу: карточку в углу легко не заметить (David,
// 10.12.2026). Модалка записи (z-100) рисуется поверх баннера.
//
// В кабинетах, Mini App и на экранах входа баннера нет, как и самого GA.
const buttonClass =
  "flex-1 rounded-full border-2 border-primary bg-surface px-4 py-2 text-sm font-semibold text-primary-strong transition-colors hover:bg-primary/10 active:scale-95 md:w-40 md:flex-none";

export function CookieBanner() {
  const t = useTranslations("Cookies");
  const pathname = usePathname();
  const { choice, reopened } = useCookieConsent();

  if (!isPublicSitePath(pathname)) return null;
  if (choice === "pending") return null;
  if (choice !== "unset" && !reopened) return null;

  return (
    <div
      role="region"
      aria-label={t("title")}
      className="animate-fade-in fixed inset-x-2 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-50 rounded-2xl border border-line bg-surface p-4 shadow-[0_4px_24px_rgba(15,34,51,0.18)] md:inset-x-0 md:bottom-0 md:rounded-none md:border-x-0 md:border-b-0 md:px-6 md:py-4"
    >
      <div className="md:mx-auto md:flex md:max-w-6xl md:items-center md:gap-8">
        <p className="text-sm md:flex-1">
          {t.rich("text", {
            link: (chunks) => (
              <Link href="/privacy" className="font-semibold text-primary underline underline-offset-2">
                {chunks}
              </Link>
            ),
          })}
        </p>
        <div className="mt-3 flex gap-2 md:mt-0">
          <button type="button" onClick={() => saveCookieConsent("denied")} className={buttonClass}>
            {t("decline")}
          </button>
          <button type="button" onClick={() => saveCookieConsent("granted")} className={buttonClass}>
            {t("accept")}
          </button>
        </div>
      </div>
    </div>
  );
}
