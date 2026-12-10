"use client";

import type { ReactNode } from "react";
import { reopenCookieBanner } from "@/lib/cookieConsent";

// «Настройки cookie»: снова открывает баннер, где гость может передумать
// (п. 9.2 Политики). Стоит в подвале и прямо в тексте политики. Это кнопка, а
// не ссылка: никуда не ведёт, только показывает выбор.
export function CookieSettingsLink({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <button type="button" onClick={reopenCookieBanner} className={className}>
      {children}
    </button>
  );
}
