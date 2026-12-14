"use client";

import { useActionState } from "react";
import { addEquipmentAction, toggleEquipmentAction } from "../actions";
import type { EquipmentItem, EquipmentKind } from "@/lib/equipment";
import { Spinner } from "@/components/Spinner";
import { LocationField } from "@/components/cabinet/LocationField";
import { LOCATION_LABELS, SCHOOL_LOCATIONS, type SchoolLocation } from "@/lib/locations";

// Управление инвентарём (пак C): один блок на вид — «Доски» или «Крылья».
// Как DictionaryManager, но с привязкой к kind. Скрытые единицы показываем
// блёклыми с кнопкой «Вернуть»: админ должен видеть, что доска существует,
// иначе заведёт её заново и упрётся в «уже есть».

const inputClass =
  "w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-primary";

export function EquipmentManager({
  kind,
  title,
  hint,
  placeholder,
  items,
  staffLocation,
}: {
  kind: EquipmentKind;
  title: string;
  hint: string;
  placeholder: string;
  items: EquipmentItem[];
  // Точка того, кто добавляет (0077). У админа её нет: точку выбирают в форме.
  staffLocation: SchoolLocation | null;
}) {
  const [state, formAction, pending] = useActionState(addEquipmentAction, {
    error: null,
  });

  const mine = items.filter((i) => i.kind === kind);
  // Доски и крылья у каждой точки свои (0077): список по точкам, сначала
  // рабочие единицы, скрытые следом.
  const groups = SCHOOL_LOCATIONS.map((loc) => {
    const here = mine.filter((i) => i.location === loc);
    return { loc, items: [...here.filter((i) => i.active), ...here.filter((i) => !i.active)] };
  }).filter((g) => g.items.length > 0);

  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h2 className="font-bold">{title}</h2>
      <p className="mt-1 text-xs text-muted">{hint}</p>

      {mine.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Пока пусто — добавьте первую единицу.</p>
      ) : (
        groups.map((g) => (
          <div key={g.loc} className="mt-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
              {LOCATION_LABELS[g.loc]}
            </h3>
            <ul className="mt-1 space-y-1">
              {g.items.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 odd:bg-line/20"
                >
                  <span
                    className={`min-w-0 truncate text-sm ${
                      item.active ? "font-semibold" : "text-muted line-through"
                    }`}
                  >
                    {item.name}
                  </span>
                  <form action={toggleEquipmentAction} className="shrink-0">
                    <input type="hidden" name="id" value={item.id} />
                    <input
                      type="hidden"
                      name="active"
                      value={item.active ? "false" : "true"}
                    />
                    <button
                      type="submit"
                      className="text-xs font-semibold text-muted transition-colors hover:text-primary"
                    >
                      {item.active ? "Скрыть" : "Вернуть"}
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}

      <form action={formAction} className="mt-4 space-y-3 border-t border-line pt-4">
        <input type="hidden" name="kind" value={kind} />
        <LocationField staffLocation={staffLocation} />
        <div className="flex items-start gap-2">
          <label className="min-w-0 flex-1 text-xs text-muted">
            Новая единица
            <input
              type="text"
              name="name"
              required
              placeholder={placeholder}
              className={`mt-1 ${inputClass}`}
            />
          </label>
          <button
            type="submit"
            disabled={pending}
            className="inline-flex items-center justify-center gap-2 mt-[1.15rem] shrink-0 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-60"
          >
            {pending ? <Spinner className="h-4 w-4" /> : "Добавить"}
          </button>
        </div>
        {state.error && <p className="mt-2 text-sm text-red-600">{state.error}</p>}
      </form>
    </section>
  );
}
