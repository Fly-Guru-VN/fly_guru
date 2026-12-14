// Какую точку показывают экраны CRM (квест crm-two-locations, этап 3).
//
// Админ переключает «Все / Нячанг / Фукуок» в шапке своего кабинета, выбор
// живёт в cookie этого браузера: у начальника и у админа на пляже он свой.
// Сотрудник с точкой видит только её, без переключателя. У остальных (СММ без
// точки) пока обе точки: кабинеты сотрудников разводим отдельным этапом.
//
// null = «Все». Мусор в cookie тоже считаем «Все», а не ошибкой.

import { cookies } from "next/headers";
import { isAdminLike, type AppRole } from "@/lib/auth";
import { isSchoolLocation, type SchoolLocation } from "@/lib/locations";

export const LOCATION_COOKIE = "fg_location";

export async function adminLocationChoice(): Promise<SchoolLocation | null> {
  const value = (await cookies()).get(LOCATION_COOKIE)?.value;
  return isSchoolLocation(value) ? value : null;
}

export async function viewLocation(
  user: { role: AppRole; location: SchoolLocation | null } | null,
): Promise<SchoolLocation | null> {
  if (!user) return null;
  if (user.location) return user.location;
  return isAdminLike(user.role) ? adminLocationChoice() : null;
}
