"use client";

import { useTransition } from "react";
import { Spinner } from "@/components/Spinner";
import { LOCATION_LABELS, SCHOOL_LOCATIONS, type SchoolLocation } from "@/lib/locations";
import { setAdminLocationAction } from "./actions";

// Переключатель точки и плашка «какую точку я сейчас смотрю» одним блоком над
// каждым разделом админки (квест crm-two-locations, этап 3). В режиме одной
// точки блок залит её цветом (Нячанг синий, Фукуок оранжевый, решение David
// 14.12.2026): списки и формы тогда про одну точку, и это должно быть видно
// издалека, чтобы занятие Фукуока не записали, глядя на Нячанг.
const TONE: Record<SchoolLocation, { band: string; active: string }> = {
  nhatrang: { band: "border-sky-500/40 bg-sky-500/10", active: "bg-sky-600 text-white" },
  phuquoc: { band: "border-orange-500/40 bg-orange-500/10", active: "bg-orange-500 text-white" },
};

const OPTIONS: { value: SchoolLocation | ""; label: string }[] = [
  { value: "", label: "Все" },
  ...SCHOOL_LOCATIONS.map((loc) => ({ value: loc, label: LOCATION_LABELS[loc] })),
];

export function LocationSwitch({ current }: { current: SchoolLocation | null }) {
  const [pending, startTransition] = useTransition();
  const tone = current ? TONE[current] : null;

  return (
    <div
      className={`mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border px-3 py-2 ${
        tone ? tone.band : "border-line bg-surface"
      }`}
    >
      <p className="flex items-center gap-1.5 text-sm font-bold">
        <span aria-hidden>📍</span>
        {current ? LOCATION_LABELS[current] : "Обе точки"}
        {pending && <Spinner className="h-3.5 w-3.5 text-primary" />}
      </p>
      <div role="group" aria-label="Точка" className="ml-auto flex gap-1">
        {OPTIONS.map((o) => {
          const active = (current ?? "") === o.value;
          return (
            <button
              key={o.value || "all"}
              type="button"
              aria-pressed={active}
              disabled={pending}
              onClick={() => {
                if (!active) startTransition(() => setAdminLocationAction(o.value));
              }}
              className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
                active
                  ? o.value
                    ? TONE[o.value].active
                    : "bg-primary text-white"
                  : "text-ink hover:bg-line/50"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
