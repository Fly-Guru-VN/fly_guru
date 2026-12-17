"use client";

// Галочка «Съёмка с дрона» в записи и правке занятия (квест drone-commission,
// 0082, правила в lib/drone).
//
// Только Фукуок: если точка занятия известна заранее (сотрудник с точкой,
// режим точки у админа, правка готовой сессии), её передают в location. Если
// точку выбирают в той же форме (LocationField), поле само следит за выбором
// и появляется, когда отмечен Фукуок. На другой точке поле не рисуется вовсе,
// вместе с маркером: сервер тогда дрон не трогает.
//
// Сумму не спрашиваем: её ставит сервер по ставке на дату съёмки. Рядом только
// способ, которым дронщик отдал деньги, по умолчанию «Перевод»: так в обычном
// случае отметка остаётся одним касанием, а касса дня сходится по способам.

import { useEffect, useRef, useState } from "react";
import {
  DRONE_CHECK,
  DRONE_DEFAULT_METHOD,
  DRONE_FIELD,
  DRONE_LOCATION,
  DRONE_METHOD,
  droneFeeOn,
} from "@/lib/drone";
import type { SchoolLocation } from "@/lib/locations";

// Как vnd из lib/stats, но без серверного модуля в бандле браузера.
const vnd = (n: number) => `${Math.round(n).toLocaleString("ru-RU")} ₫`;

interface Method {
  id: string;
  name: string;
}

export function DroneField({
  methods,
  location,
  date,
  currentFee = null,
  currentMethodId = null,
  currentMethodName = null,
  variant = "cabinet",
  className = "",
}: {
  methods: Method[];
  /** Точка известна заранее; undefined = следить за полем location формы. */
  location?: SchoolLocation | null;
  /** Дата съёмки для подписи суммы (сервер всё равно считает сам). */
  date: string;
  /** Что уже стоит в сессии (правка). */
  currentFee?: number | null;
  currentMethodId?: string | null;
  currentMethodName?: string | null;
  variant?: "cabinet" | "compact";
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [watched, setWatched] = useState<string | null>(null);
  const [checked, setChecked] = useState(Number(currentFee ?? 0) > 0);

  // Точку выбирают в этой же форме: читаем радиокнопки location.
  useEffect(() => {
    if (location !== undefined) return;
    const form = ref.current?.closest("form");
    if (!form) return;
    const read = () => {
      const field = form.elements.namedItem("location") as RadioNodeList | HTMLInputElement | null;
      setWatched(field ? field.value || null : null);
    };
    read();
    form.addEventListener("change", read);
    return () => form.removeEventListener("change", read);
  }, [location]);

  const at = location !== undefined ? location : watched;
  const fee = Number(currentFee ?? 0) > 0 ? Number(currentFee) : droneFeeOn(date);
  const fallback =
    methods.find((m) => m.name.trim().toLowerCase() === DRONE_DEFAULT_METHOD.toLowerCase())?.id ??
    methods[0]?.id ??
    "";
  // Способ мог быть скрыт в справочнике после отметки: держим его в списке.
  const missing = Boolean(currentMethodId) && !methods.some((m) => m.id === currentMethodId);
  const small = variant === "compact";

  return (
    <div ref={ref} className={className}>
      {at === DRONE_LOCATION && (
        <div
          className={`rounded-xl border px-3 ${small ? "py-2" : "py-3"} transition-colors ${
            checked ? "border-primary bg-primary/5" : "border-line"
          }`}
        >
          <input type="hidden" name={DRONE_FIELD} value="1" />
          <label className="flex cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              name={DRONE_CHECK}
              value="1"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className={`${small ? "h-4 w-4" : "h-5 w-5"} shrink-0 cursor-pointer accent-primary`}
            />
            <span className={small ? "text-xs" : "text-sm"}>
              <span className="font-semibold">🚁 Съёмка с дрона</span>
              <span className="text-muted"> · +{vnd(fee)} школе от дронщика</span>
            </span>
          </label>
          {checked && (
            <label className={`mt-2 flex items-center gap-2 ${small ? "text-[11px]" : "text-xs"} text-muted`}>
              <span className="shrink-0">Дронщик отдал:</span>
              <select
                name={DRONE_METHOD}
                required
                defaultValue={currentMethodId ?? fallback}
                className={`min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 ${
                  small ? "py-1 text-xs" : "py-1.5 text-sm"
                } text-ink`}
              >
                {methods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
                {missing && (
                  <option value={currentMethodId!}>{currentMethodName ?? "прежний способ"}</option>
                )}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
