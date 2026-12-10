// Согласие на cookie Google Analytics (п. 9.2 Политики конфиденциальности).
//
// GA4 ставит свои cookie, поэтому грузится только после «Принять» в баннере.
// Выбор живёт в localStorage этого браузера: сервер о нём не знает и знать не
// должен, страницы сайта остаются статическими.
//
// Здесь же второй признак: «баннер открыли заново» ссылкой «Настройки cookie».
// Он не сохраняется: после перезагрузки баннер покажется, только если выбора
// ещё нет.
//
// Читать через useSyncExternalStore (см. useCookieConsent): setState в эффекте
// запрещает линтер, а так баннер, счётчик и подвал видят одно и то же значение.

export type CookieChoice = "granted" | "denied";

// Что видит компонент: выбор гостя, «ещё не выбрал» или «ещё не знаем» (сервер
// и первый проход гидрации: localStorage там недоступен).
export type CookieConsentState = CookieChoice | "unset" | "pending";

const STORAGE_KEY = "fg-cookie-consent";

const listeners = new Set<() => void>();
let reopened = false;
// Запасное место, если хранилище закрыто (приватный режим, запрет cookie):
// выбор продержится до перезагрузки страницы.
let memoryChoice: CookieChoice | null = null;

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeCookieConsent(listener: () => void): () => void {
  listeners.add(listener);
  // Выбор, сделанный в соседней вкладке, применяем и здесь.
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function readCookieConsent(): CookieConsentState {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === "granted" || value === "denied") return value;
  } catch {
    // см. memoryChoice
  }
  return memoryChoice ?? "unset";
}

export function readCookieBannerReopened(): boolean {
  return reopened;
}

export function saveCookieConsent(choice: CookieChoice): void {
  memoryChoice = choice;
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // см. memoryChoice
  }
  reopened = false;
  emit();
}

// Ссылка «Настройки cookie» в подвале и в тексте политики: снова показать выбор.
export function reopenCookieBanner(): void {
  reopened = true;
  emit();
}
