// Поле «Точка» в формах новой записи: занятие, смена, расход, продажа, заявка
// (0077, квест crm-two-locations).
//
// Сотруднику с точкой (инструктор и механик Нячанга или Фукуока) поле не
// показываем вовсе: сервер возьмёт его точку сам (recordLocation в
// lib/locations). Сотрудник без точки выбирает явно. Заранее выбранное
// значение приходит только снаружи: СММщику Нячанг (он почти всегда там).
// Админу в режиме одной точки поле не показываем, запись идёт в неё (fixed).
// Иначе не выбрано ничего, и форма не отправится, пока точку не отметят.
//
// Подсветку выбранного даёт CSS (has-checked), без состояния React, поэтому
// поле работает и в серверных формах. onChange нужен только клиентским
// экранам, где выбор живёт выше формы (экран «Смена»).

import { LOCATION_LABELS, SCHOOL_LOCATIONS, type SchoolLocation } from "@/lib/locations";

export function LocationField({
  staffLocation,
  defaultValue,
  fixed,
  onChange,
}: {
  staffLocation: SchoolLocation | null;
  defaultValue?: SchoolLocation | null;
  /** Точка решена заранее (режим точки у админа, заявка): выбора нет. */
  fixed?: SchoolLocation | null;
  onChange?: (location: SchoolLocation) => void;
}) {
  if (staffLocation) return null;
  if (fixed) {
    // Подпись нужна: запись уходит в точку, выбранную наверху экрана, и
    // админ должен видеть это у самой кнопки, а не вспоминать.
    return (
      <p className="text-xs text-muted">
        <input type="hidden" name="location" value={fixed} />
        📍 Точка: <span className="font-semibold text-ink">{LOCATION_LABELS[fixed]}</span>
      </p>
    );
  }
  return (
    <fieldset>
      <legend className="text-xs text-muted">Точка</legend>
      <div className="mt-1 flex flex-wrap gap-2">
        {SCHOOL_LOCATIONS.map((loc, i) => (
          <label
            key={loc}
            className="relative cursor-pointer rounded-full border border-line px-4 py-1.5 text-sm font-semibold text-muted transition-colors hover:border-primary has-checked:border-primary has-checked:bg-primary/10 has-checked:text-primary has-focus-visible:ring-2 has-focus-visible:ring-primary/40"
          >
            {/* required у одной кнопки делает обязательной всю группу. */}
            <input
              type="radio"
              name="location"
              value={loc}
              defaultChecked={defaultValue === loc}
              required={i === 0}
              onChange={onChange ? () => onChange(loc) : undefined}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
            {LOCATION_LABELS[loc]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
