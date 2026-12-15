import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { getAppUser, type AppRole } from "@/lib/auth";
import { dayWithWeekday, vnToday } from "@/lib/dates";
import { inShiftCrew } from "@/lib/staff";
import {
  getMonthCalendar,
  loadShiftPhotos,
  type ShiftPhoto,
} from "@/lib/shifts";
import { MonthGrid } from "@/components/cabinet/MonthGrid";
import { CalendarDayCell } from "@/components/cabinet/CalendarDayCell";
import { CalMonthNav, resolveCalYm } from "@/components/cabinet/CalMonthNav";
import { DayModal } from "@/components/cabinet/DayModal";
import { PhuQuocBadge } from "@/components/cabinet/PhuQuocBadge";
import { viewLocation } from "@/lib/viewLocation";
import { ShiftBonus } from "@/components/cabinet/ShiftBonus";
import { ShiftPhotos } from "@/components/cabinet/ShiftPhotos";
import { ShiftTimes } from "@/components/cabinet/ShiftTimes";
import { PageHeader } from "@/components/cabinet/PageHeader";

export const metadata: Metadata = { title: "Механик · Календарь" };

// Календарь механика — то же, что видит админ, но смены он не ставит и не
// убирает (это дело админа) и своей ЗП здесь нет. Что осталось от админского
// экрана: все смены дня с временем, комментариями и ВСЕМИ фотографиями, записи
// клиентов и премия за выход. Премию механик снимает наравне с админом: он
// первым видит, в каком состоянии вернули доски, и именно ему потом чинить.


export default async function MechanicCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string; d?: string }>;
}) {
  const { m, d } = await searchParams;
  const ym = resolveCalYm(m);
  const today = vnToday();

  const user = await getAppUser();
  if (!user) return null; // layout уже средиректил бы; страховка для типов

  const supabase = await createClient();
  // Сотрудник с точкой видит смены и заявки только своей точки; без точки — обе.
  const view = await viewLocation(user);
  const cal = await getMonthCalendar(supabase, ym, view);

  const selected =
    d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d.startsWith(ym) ? d : undefined;
  const dayData = selected ? cal.days.get(selected) : undefined;

  // Роль владельца смены: у инструктора работает регламент 9:00/18:00 и премия,
  // у механика — нет (см. ShiftTimes).
  const roleById = new Map(cal.staff.map((s) => [s.id, s.role]));

  // Фото всех смен выбранного дня — одним запросом.
  const photosByShift: Map<string, ShiftPhoto[]> = selected
    ? await loadShiftPhotos(supabase, (dayData?.shifts ?? []).map((s) => s.id))
    : new Map();

  return (
    <div>
      {/* Переключатель месяца — в строке заголовка на ПК; на телефоне остаётся
          широкой полосой под шапкой. */}
      <PageHeader
        title="Календарь"
        hint="Кто на смене и какие записи по дням. Клик по дню — детали."
        action={
          <div className="hidden sm:block">
            <CalMonthNav ym={ym} basePath="/mechanic/calendar" className="mt-0" />
          </div>
        }
      />

      <div className="sm:hidden">
        <CalMonthNav ym={ym} basePath="/mechanic/calendar" />
      </div>

      <div className="mt-3">
        <MonthGrid
          ym={ym}
          today={today}
          selected={selected}
          hrefFor={(date) => `/mechanic/calendar?m=${ym}&d=${date}`}
          renderCell={(date) => {
            const entry = cal.days.get(date);
            if (!entry) return null;
            return (
              <CalendarDayCell
                shifts={entry.shifts.map((s) => ({
                  id: s.id,
                  name: s.name,
                  role: s.role,
                  mine: s.instructorId === user.id,
                }))}
                bookings={entry.bookings.length}
              />
            );
          }}
        />
      </div>

      {/* Карточка дня поверх календаря */}
      {selected && (
        <DayModal
          title={dayWithWeekday(selected)}
          closeHref={`/mechanic/calendar?m=${ym}`}
        >
          <h3 className="text-sm font-bold text-muted">На смене</h3>
          {dayData && dayData.shifts.length > 0 ? (
            <div className="mt-2 space-y-2">
              {dayData.shifts.map((s) => {
                const mine = s.instructorId === user.id;
                const role = roleById.get(s.instructorId);
                return (
                  <div
                    key={s.id}
                    className="rounded-xl border border-line/70 px-3 py-2.5"
                  >
                    <p className="text-sm font-semibold">
                      {mine && <span className="text-primary">🔧 </span>}
                      {s.name}
                      {mine && <span className="font-normal text-muted"> · вы</span>}
                      {s.note && (
                        <span className="font-normal text-muted"> · {s.note}</span>
                      )}
                    </p>

                    <ShiftTimes
                      openedAt={s.openedAt}
                      closedAt={s.closedAt}
                      strict={role !== "mechanic"}
                    />

                    {(s.openComment || s.closeComment) && (
                      <p className="mt-1.5 text-xs text-muted">
                        {s.openComment && <>Открытие: {s.openComment}. </>}
                        {s.closeComment && <>Закрытие: {s.closeComment}.</>}
                      </p>
                    )}

                    {/* Премия — только у полевого состава: у админа её нет,
                        у механика своя схема оплаты (оклад за месяц). */}
                    {role !== undefined && inShiftCrew(role as AppRole) && (
                      <ShiftBonus
                        shift={s}
                        date={selected}
                        instructorId={s.instructorId}
                      />
                    )}

                    <ShiftPhotos photos={photosByShift.get(s.id) ?? []} />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">Смен на этот день нет.</p>
          )}

          <h3 className="mt-5 text-sm font-bold text-muted">Записи клиентов</h3>
          {dayData && dayData.bookings.length > 0 ? (
            <div className="mt-2 space-y-2">
              {dayData.bookings.map((b) => (
                <div
                  key={b.id}
                  className="rounded-xl border border-line/70 px-3 py-2 text-sm"
                >
                  <p className="flex items-center gap-2 font-semibold">
                    <span className="min-w-0">
                      {b.time ?? "—"} · {b.clientName}
                    </span>
                    {!view && b.phuQuoc && <PhuQuocBadge />}
                  </p>
                  {(b.serviceName || b.acceptedName) && (
                    <p className="text-xs text-muted">
                      {[b.serviceName, b.acceptedName && `принял ${b.acceptedName}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">Записей на этот день нет.</p>
          )}
        </DayModal>
      )}
    </div>
  );
}
