"use client";

import { useSyncExternalStore } from "react";
import {
  readCookieBannerReopened,
  readCookieConsent,
  subscribeCookieConsent,
  type CookieConsentState,
} from "@/lib/cookieConsent";

// Выбор гостя по cookie и «баннер открыли заново». На сервере и в первом
// проходе гидрации выбор неизвестен ("pending"): баннер в этот момент не
// рисуем, иначе вернувшийся гость видел бы его мельком на каждой странице.
export function useCookieConsent(): {
  choice: CookieConsentState;
  reopened: boolean;
} {
  const choice = useSyncExternalStore(
    subscribeCookieConsent,
    readCookieConsent,
    () => "pending" as const,
  );
  const reopened = useSyncExternalStore(
    subscribeCookieConsent,
    readCookieBannerReopened,
    () => false,
  );
  return { choice, reopened };
}
