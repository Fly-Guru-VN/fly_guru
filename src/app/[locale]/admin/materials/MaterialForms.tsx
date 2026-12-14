"use client";

import { useActionState, useState } from "react";
import { createMaterialAction, updateMaterialAction } from "../actions";
import { Spinner } from "@/components/Spinner";
import {
  BOOK_TARGET,
  DEFAULT_BOOK_SERVICE,
  LINK_PAGES,
  parseLinkTarget,
  tagSuffix,
} from "@/lib/materialLinks";
import { LOCATION_LABELS, locationOfTag, type SchoolLocation } from "@/lib/locations";

// Формы каналов: клиентские компоненты ради ошибок валидации без перезагрузки
// (useActionState) — метка может оказаться занятой или с недопустимыми знаками.

const inputClass =
  "w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-primary";

/** Услуга, которую можно выбрать заранее на форме записи. */
export interface MaterialServiceOption {
  code: string;
  name: string;
}

interface MaterialDefaults {
  label: string;
  hint: string | null;
  src: string;
  target: string | null;
}

function MaterialFields({
  defaults,
  location,
  services,
}: {
  defaults?: MaterialDefaults;
  location: SchoolLocation;
  services: MaterialServiceOption[];
}) {
  const parsed = parseLinkTarget(defaults?.target);
  // Новый канал по умолчанию ведёт на главную; у старого без настройки
  // выбрано «как раньше».
  const [page, setPage] = useState<string>(
    defaults ? (parsed ? (parsed.kind === "book" ? BOOK_TARGET : parsed.page) : "") : "home",
  );
  const serviceDefault =
    parsed?.kind === "book" ? parsed.serviceCode : DEFAULT_BOOK_SERVICE;

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-muted">
          Название
          <input
            type="text"
            name="label"
            required
            defaultValue={defaults?.label}
            placeholder={location === "phuquoc" ? "Баннер, Фукуок" : "Баннер на пляже"}
            className={`mt-1 ${inputClass}`}
          />
        </label>
        <label className="text-xs text-muted">
          Метка в ссылке
          {/* У Фукуока префикс phuquoc- дописывает сервер: по нему CRM узнаёт
              заявки этой точки. Вписывать его руками не нужно. */}
          <span className="mt-1 flex items-center gap-1">
            {location === "phuquoc" && (
              <span className="shrink-0 text-sm font-semibold text-ink">phuquoc-</span>
            )}
            <input
              type="text"
              name="src"
              required
              defaultValue={defaults ? tagSuffix(defaults.src) : undefined}
              placeholder={location === "phuquoc" ? "flyer" : "beach-banner"}
              pattern="[a-zA-Z0-9_\-]{1,30}"
              title="Латиница, цифры, дефис"
              className={inputClass}
            />
          </span>
        </label>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="text-xs text-muted">
          Куда ведёт ссылка
          <select
            name="target"
            value={page}
            onChange={(e) => setPage(e.target.value)}
            className={`mt-1 ${inputClass}`}
          >
            {/* Только у каналов, заведённых до 08.12.2026: их ссылки уже
                раскиданы, и молча менять им страницу нельзя. */}
            {defaults && !parsed && (
              <option value="">Как раньше: /i главная, /b форма</option>
            )}
            {LINK_PAGES.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
            <option value={BOOK_TARGET}>Форма записи</option>
          </select>
        </label>
        {page === BOOK_TARGET && (
          <label className="text-xs text-muted">
            Услуга на форме
            <select
              name="serviceCode"
              defaultValue={serviceDefault}
              className={`mt-1 ${inputClass}`}
            >
              {services.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <label className="mt-2 block text-xs text-muted">
        Подсказка, где использовать
        <input
          type="text"
          name="hint"
          defaultValue={defaults?.hint ?? ""}
          placeholder="QR на стойке у входа"
          className={`mt-1 ${inputClass}`}
        />
      </label>
    </>
  );
}

export function MaterialCreateForm({ services }: { services: MaterialServiceOption[] }) {
  const [state, formAction, pending] = useActionState(createMaterialAction, {
    error: null,
  });
  const [location, setLocation] = useState<SchoolLocation>("nhatrang");

  return (
    <form action={formAction}>
      {/* Точку выбирают один раз, при создании: потом её не поменять. */}
      <fieldset className="mb-3">
        <legend className="text-xs text-muted">Для какой точки</legend>
        <div className="mt-1 flex gap-2">
          {(Object.keys(LOCATION_LABELS) as SchoolLocation[]).map((loc) => (
            <label
              key={loc}
              className={`cursor-pointer rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors ${
                location === loc
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-line text-muted hover:border-primary"
              }`}
            >
              <input
                type="radio"
                name="location"
                value={loc}
                checked={location === loc}
                onChange={() => setLocation(loc)}
                className="sr-only"
              />
              {LOCATION_LABELS[loc]}
            </label>
          ))}
        </div>
      </fieldset>
      <MaterialFields location={location} services={services} />
      {state.error && <p className="mt-2 text-sm text-red-600">{state.error}</p>}
      <button
        type="submit"
        disabled={pending}
        className="inline-flex items-center justify-center gap-2 mt-3 rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-60"
      >
        {pending && <Spinner />}
        {pending ? "Создаём…" : "Добавить канал"}
      </button>
    </form>
  );
}

export function MaterialEditForm({
  material,
  services,
}: {
  material: { id: string } & MaterialDefaults;
  services: MaterialServiceOption[];
}) {
  const [state, formAction, pending] = useActionState(updateMaterialAction, {
    error: null,
  });
  const location = locationOfTag(material.src);

  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={material.id} />
      <p className="mb-2 text-xs text-muted">
        Точка: <span className="font-semibold text-ink">{LOCATION_LABELS[location]}</span>
        {" "}(не меняется). Смена метки уводит старую ссылку с канала: уже
        напечатанное перестанет считаться здесь.
      </p>
      <MaterialFields defaults={material} location={location} services={services} />
      {state.error && <p className="mt-2 text-sm text-red-600">{state.error}</p>}
      <button
        type="submit"
        disabled={pending}
        className="inline-flex items-center justify-center gap-2 mt-3 rounded-full border border-line px-4 py-2 text-xs font-semibold text-muted transition-colors hover:border-primary hover:text-primary disabled:opacity-60"
      >
        {pending && <Spinner />}
        {pending ? "Сохраняем…" : "Сохранить"}
      </button>
    </form>
  );
}
