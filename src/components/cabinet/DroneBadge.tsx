// Пометка в списках сессий: на этом занятии снимал дронщик, школе пришла его
// комиссия (0082, lib/drone). Сумма своя у каждой сессии: её запомнили по
// ставке на дату съёмки.

import { vnd } from "@/lib/stats";

export function DroneBadge({ fee, method }: { fee: number | null | undefined; method?: string | null }) {
  if (!fee || fee <= 0) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-lg bg-sky-500/10 px-2 py-0.5 text-xs font-bold text-sky-700">
      <span aria-hidden>🚁</span>
      Дрон {vnd(fee)}
      {method ? ` · ${method}` : ""}
    </span>
  );
}
