import type { createAdminClient } from "@/lib/supabase/admin";
import { vnShiftDays } from "@/lib/dates";

// Ручное восстановление истёкшего абонемента (0076, решение David 12.12.2026).
//
// Админ выбирает новую дату окончания и обязательно пишет причину. Статус
// (active / used_up по остатку минут), блокировку строки и запись в журнал
// subscription_term_changes делает SQL-функция restore_subscription. Здесь
// только границы даты для формы и разбор ввода: те же пределы проверяет база.

// По умолчанию — сегодня + 1 месяц по Нячангу.
export const RESTORE_DEFAULT_MONTHS = 1;
// Не позже чем через 12 месяцев: защита от опечатки в годе (то же в SQL).
export const RESTORE_MAX_MONTHS = 12;
export const RESTORE_REASON_MAX = 500;

// 'YYYY-MM-DD' + n месяцев. Число, которого нет в месяце, прижимаем к его
// последнему дню (31.01 + 1 → 28.02), как делает Postgres, а не переносим
// в следующий месяц, как Date.setUTCMonth (31.01 + 1 → 03.03).
export function addMonthsToDay(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

export function restoreDateBounds(today: string) {
  return {
    min: vnShiftDays(today, 1),
    max: addMonthsToDay(today, RESTORE_MAX_MONTHS),
    byDefault: addMonthsToDay(today, RESTORE_DEFAULT_MONTHS),
  };
}

// Абонемент действует до конца выбранного дня по Нячангу. В UTC это 16:59
// того же дня, поэтому и срез даты из ISO (Mini App) показывает выбранный день.
export function restoreExpiryIso(day: string): string {
  return new Date(`${day}T23:59:59+07:00`).toISOString();
}

export function parseRestoreInput(
  input: { day: string; reason: string },
  today: string,
): { expiresAt: string; reason: string; error: null } | { error: string } {
  const day = input.day.trim();
  const reason = input.reason.trim();
  // Регулярка пропускает «2026-13-99»: сверяем ещё и обратным разбором.
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ||
    new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day
  ) {
    return { error: "Укажите новую дату окончания." };
  }
  const { min, max } = restoreDateBounds(today);
  if (day < min) return { error: "Новая дата окончания: не раньше завтра." };
  if (day > max) {
    return { error: `Новая дата окончания: не позже чем через ${RESTORE_MAX_MONTHS} месяцев.` };
  }
  if (!reason) return { error: "Напишите причину восстановления." };
  if (reason.length > RESTORE_REASON_MAX) {
    return { error: `Причина длиннее ${RESTORE_REASON_MAX} символов.` };
  }
  return { expiresAt: restoreExpiryIso(day), reason, error: null };
}

// Вызывать только после проверки активного админа; actorId — из сессии.
export async function restoreSubscription(
  admin: ReturnType<typeof createAdminClient>,
  input: { subscriptionId: string; expiresAt: string; reason: string; actorId: string },
): Promise<{ status: string; error: null } | { error: string }> {
  const { data, error } = await admin.rpc("restore_subscription", {
    p_subscription_id: input.subscriptionId,
    p_expires_at: input.expiresAt,
    p_reason: input.reason,
    p_actor_id: input.actorId,
  });
  if (error) return { error: `Не удалось восстановить: ${error.message}` };
  if (typeof data !== "string") {
    throw new Error("База не подтвердила восстановление. Проверьте срок абонемента перед повтором.");
  }
  return { status: data, error: null };
}
