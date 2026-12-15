import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAppUser, isPointSenior } from "@/lib/auth";
import { BookingsScreen } from "../../admin/bookings/BookingsScreen";

export const metadata: Metadata = { title: "Инструктор · Заявки точки" };

// «Заявки точки» старшего инструктора (0079, квест senior-instructor). На
// Фукуоке нет админа, поэтому старший ведёт заявки своей точки сам: видит
// новые, подтверждает дату и время, правит, отменяет. Экран тот же, что у
// админа, без формы новой заявки и без смены точки. Права проверяет каждое
// действие на сервере (admin/actions → requireBookingEditor).
export default async function InstructorRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const user = await getAppUser();
  if (!isPointSenior(user)) redirect("/instructor/bookings");
  return <BookingsScreen searchParams={searchParams} base="/instructor" />;
}
