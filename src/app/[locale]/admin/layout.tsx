import type { Metadata } from "next";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { monthName, vnCurrentMonth } from "@/lib/dates";
import { vnd } from "@/lib/stats";
import { getFinance } from "@/lib/finance";
import { LOCATION_LABELS } from "@/lib/locations";
import { BookingsBadgeRefresh } from "@/components/BookingsBadgeRefresh";
import { ToastHost } from "@/components/cabinet/Toast";
import { viewLocation } from "@/lib/viewLocation";
import { LocationSwitch } from "./LocationSwitch";
import { Sidebar } from "./Sidebar";

export const metadata: Metadata = {
  title: "Админка",
  robots: { index: false, follow: false },
};

// Кабинет админа: слева боковое меню (на ПК — колонка, на телефоне —
// разворачиваемая плашка), справа — контент активного раздела.
// Доступ: proxy.ts (быстрый рубеж) → requireRole (роль из БД) → RLS.
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireRole("admin", "/admin");

  // Карточка профиля в сайдбаре: деньги школы на руках за месяц. Эту цифру
  // (а не выручку) босс хочет видеть под рукой на всех разделах: тот же
  // расчёт, что во вкладке «Расходы» (пришло − 35% Marina − выданные
  // зарплаты − агентам − траты).
  //
  // Разработчик видит то же самое. До 12.12.2026 у него здесь была своя
  // выданная ЗП, но ЗП разработчику в системе больше не начисляется
  // (решение David), и карточка показывала бы вечный ноль.
  const supabase = await createClient();
  const month = vnCurrentMonth();
  // Точка, выбранная переключателем: красный счётчик новых заявок и деньги
  // на руках считают только её (решение David 15.12: сумма именно точки).
  const location = await viewLocation(user);
  let freshQuery = supabase
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .eq("status", "new");
  if (location) freshQuery = freshQuery.eq("location", location);
  const [money, freshRes] = await Promise.all([
    getFinance(supabase, month, location).then((fin) => fin.cashLeft),
    freshQuery,
  ]);

  const freshCount = freshRes.count ?? 0;

  // Без склонения месяца («в январье», «в майе» — Intl такого не умеет):
  // разделитель вместо предлога, как в остальных подписях кабинета.
  const amountSub = location
    ? `на руках · ${LOCATION_LABELS[location]} · ${monthName(month.fromDay)}`
    : `на руках · ${monthName(month.fromDay)}`;

  return (
    // На ПК — app-shell: область кабинета фиксированной высоты (вьюпорт минус
    // шапка ~4rem), сайдбар и контент скроллятся независимо (крутится та
    // колонка, над которой мышь; левый бар не уезжает). На телефоне — обычный
    // скролл страницы, меню в фиксированной нижней панели (pb-24 под неё).
    // Ширина 7xl вместо 6xl (10.08.2026): в админке половина экранов — таблицы
    // (Статистика, Источники, Расчёт выплат), и на мониторе они жались в
    // колонку с горизонтальной прокруткой, пока справа пустовало поле.
    <div className="mx-auto w-full max-w-7xl px-4 pb-24 pt-6 md:h-[calc(100dvh-4rem)] md:py-0">
      {/* Живой красный бейдж заявок на всех разделах админки */}
      <BookingsBadgeRefresh channel="admin-bookings-badge" />
      {/* Всплывающие уведомления («Фото загружено») — см. кабинет инструктора. */}
      <ToastHost />
      <div className="md:flex md:h-full md:gap-6">
        <Sidebar
          name={user.name}
          photoUrl={user.photo_url}
          amountLabel={vnd(money)}
          amountSub={amountSub}
          freshCount={freshCount}
        />
        <main className="scroll-soft mt-4 min-w-0 md:mt-0 md:flex-1 md:overflow-y-auto md:overscroll-contain md:py-6">
          <LocationSwitch current={location} />
          {children}
        </main>
      </div>
    </div>
  );
}
