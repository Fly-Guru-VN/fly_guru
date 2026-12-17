"use client";

import { useActionState, useState } from "react";
import { recordClientAction, type ActionState } from "../actions";
import { agentDiscountFor, DEFAULT_AGENT_PLAN, type AgentPlan } from "@/lib/agentTerms";
import { vnd } from "@/lib/stats";
import { BONUS_SERVICE_CODE } from "@/lib/referralTerms";
import { PhoneField } from "@/components/cabinet/PhoneField";
import { PaymentMethodField } from "@/components/cabinet/PaymentMethodField";
import { ChannelField } from "@/components/cabinet/ChannelField";
import { NATIVE_PICKER } from "@/components/cabinet/fieldClasses";
import { recordDateBounds } from "@/lib/recordDate";
import { Spinner } from "@/components/Spinner";
import { LocationField } from "@/components/cabinet/LocationField";
import { DroneField } from "@/components/cabinet/DroneField";
import type { LocationFieldValue, SchoolLocation } from "@/lib/locations";
import { TourFields } from "@/components/cabinet/TourFields";
import { isTour } from "@/lib/tours";

const inputClass =
  "w-full rounded-xl border border-line bg-surface px-4 py-3 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

export interface RecordPrefill {
  bookingId?: string;
  location?: SchoolLocation; // точка заявки (0077)
  name?: string;
  phone?: string;
  serviceId?: string;
  refCode?: string | null;
  refIsAgent?: boolean; // код агента (скидка) или инструктора (без скидки)
  // Код клиента — члена клуба (0063): за нового гостя рефу бонусные минуты.
  refIsClient?: boolean;
  // Положена ли скидка ЭТОМУ гостю: она даётся за первое базовое обучение,
  // и повторному клиенту по той же ссылке её уже не будет.
  refDiscount?: boolean;
  // Тариф агента (agents.terms_plan): у разных агентов разные условия.
  refPlan?: AgentPlan;
  telegram?: string | null;
  paymentMethodId?: string | null; // способ оплаты, выбранный админом в заявке
  paymentMethodName?: string | null;
  city?: string | null; // город из заявки
  channel?: string | null; // канал записи из заявки (bookings.src)
}

interface RecordFormProps {
  // code — по нему видно, есть ли на услуге агентская скидка и какая;
  // price — чтобы посчитать процентную скидку в донгах.
  services: {
    id: string;
    name: string;
    code?: string | null;
    price?: number | null;
    category?: string | null;
  }[];
  today: string; // 'YYYY-MM-DD' по Вьетнаму — с сервера, чтобы не зависеть от часов телефона
  paymentMethods: { id: string; name: string }[];
  channels: string[]; // справочник каналов записи (0041)
  prefill?: RecordPrefill;
  // Поле «Точка» (0077): у инструктора скрыто, админ в его кабинете выбирает.
  location: LocationFieldValue;
}

export function RecordForm({
  services,
  today,
  paymentMethods,
  channels,
  prefill,
  location,
}: RecordFormProps) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    recordClientAction,
    { error: null },
  );

  // Окно дат считаем от даты, пришедшей с сервера: часы телефона могут врать, а
  // от даты занятия зависят ЗП инструктора и статистика месяца.
  const { min, max } = recordDateBounds(today);

  // Выбранная услуга — чтобы подпись про скидку называла её настоящий размер:
  // он разный у базового и парного, зависит от тарифа агента (у процентного
  // считается от цены услуги), а на остальных услугах скидки нет вовсе.
  const [serviceId, setServiceId] = useState(
    prefill?.serviceId ?? services[0]?.id ?? "",
  );
  const chosen = services.find((s) => s.id === serviceId);
  const refDiscount = agentDiscountFor(
    chosen?.code,
    chosen?.price,
    prefill?.refPlan ?? DEFAULT_AGENT_PLAN,
  );
  // «Бонусные минуты» (0063): клиент катается за минуты от приглашённых
  // друзей. Чека нет — вместо оплаты, города и канала спрашиваем минуты.
  const isBonus = chosen?.code === BONUS_SERVICE_CODE;
  // Экскурсия или сафари: сколько человек и кто ещё ехал (lib/tours).
  const tour = isTour(chosen?.category);
  const [people, setPeople] = useState(1);

  return (
    <form action={formAction} className="space-y-4">
      {prefill?.bookingId && (
        <input type="hidden" name="bookingId" value={prefill.bookingId} />
      )}
      <LocationField
        {...location}
        defaultValue={prefill?.location ?? location.defaultValue}
      />

      {prefill?.refCode &&
        (prefill.refIsAgent ? (
          prefill.refDiscount === false ? (
            // Гость уже проходил у нас базовое обучение — скидка положена
            // только за первое, и второй раз система её не даст. Раньше
            // подпись обещала её всё равно (пачка №6, п.5 — хвост по тексту).
            <p className="rounded-xl bg-line/40 px-4 py-3 text-sm text-muted">
              Заявка по агентской ссылке «{prefill.refCode}». Скидки нет — клиент
              уже проходил обучение, она даётся только за первое.
            </p>
          ) : refDiscount > 0 ? (
            <p className="rounded-xl bg-accent/10 px-4 py-3 text-sm font-medium text-accent-strong">
              Заявка по агентской ссылке «{prefill.refCode}» — на первое базовое
              обучение автоматически применится скидка {vnd(refDiscount)}.
            </p>
          ) : (
            // Услуга без агентских условий (детское базовое, тандем, прокат):
            // записать по ссылке можно, но по обычной цене.
            <p className="rounded-xl bg-line/40 px-4 py-3 text-sm text-muted">
              Заявка по агентской ссылке «{prefill.refCode}». На выбранную услугу
              скидки нет — она только на базовое и парное обучение.
            </p>
          )
        ) : prefill.refIsClient ? (
          <p className="rounded-xl bg-accent/10 px-4 py-3 text-sm font-medium text-accent-strong">
            Гостя пригласил член клуба. Если человек у нас впервые и берёт
            взрослое базовое или взрослый тандем — пригласившему система сама
            начислит бонусные минуты. Скидки на занятия по этой ссылке нет.
          </p>
        ) : (
          <p className="rounded-xl bg-line/40 px-4 py-3 text-sm text-muted">
            Заявка по реф-ссылке «{prefill.refCode}». Скидки нет — она действует
            только по агентским ссылкам.
          </p>
        ))}

      <div>
        <label htmlFor="name" className="mb-1 block text-sm font-medium">
          Имя клиента *
        </label>
        <input
          id="name"
          name="name"
          type="text"
          required
          defaultValue={prefill?.name ?? ""}
          className={inputClass}
        />
      </div>

      {/* Телефон + подсказка «клиент уже в базе» + ник в телеге (пак B). */}
      <PhoneField
        defaultValue={prefill?.phone ?? ""}
        telegramDefault={prefill?.telegram ?? ""}
        className={inputClass}
      />

      {/* Город обязателен (пачка №20). У нового клиента он ляжет в карточку,
          у существующего заполнит пустое поле — уже вписанный город не
          перетирается. Из заявки приезжает заполненным. */}
      {!isBonus && (
        <div>
          <label htmlFor="city" className="mb-1 block text-sm font-medium">
            Город *
          </label>
          <input
            id="city"
            name="city"
            type="text"
            required
            defaultValue={prefill?.city ?? ""}
            placeholder="Nha Trang"
            className={inputClass}
          />
        </div>
      )}

      {/* Канал записи: список из справочника (0041), по умолчанию «Пляжи»,
          любой свой — через «Другой…». */}
      {!isBonus && (
        <ChannelField
          className={inputClass}
          channels={channels}
          defaultValue={prefill?.channel}
        />
      )}

      <div>
        <label htmlFor="serviceId" className="mb-1 block text-sm font-medium">
          Услуга *
        </label>
        <select
          id="serviceId"
          name="serviceId"
          required
          value={serviceId}
          onChange={(e) => setServiceId(e.target.value)}
          className={inputClass}
        >
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>

      {/* Формат оплаты (пак A, пункт 6) — обязателен: занятие уже проведено и
          оплачено, так что «чем платили» известно всегда. Если запись открыли из
          заявки, способ приезжает уже выбранным — его указал админ. */}
      {isBonus ? (
        <div>
          <label htmlFor="bonusMinutes" className="mb-1 block text-sm font-medium">
            Сколько минут списать *
          </label>
          <input
            id="bonusMinutes"
            name="bonusMinutes"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            required
            placeholder="30"
            className={inputClass}
          />
          <p className="mt-1 text-xs text-muted">
            Спишется с бонусного баланса клиента — минут за приглашённых друзей.
            Не хватит минут — система не даст записать. Катались вдвоём —
            впишите сумму на двоих.
          </p>
        </div>
      ) : (
        <PaymentMethodField
          methods={paymentMethods}
          selectedId={prefill?.paymentMethodId}
          selectedName={prefill?.paymentMethodName}
          className={inputClass}
        />
      )}

      {/* Съёмка с дрона (0082): только Фукуок, сумму ставит сервер. У
          бонусных минут, как у списания с абонемента, отмечают потом в
          «Сессиях»: запись идёт функцией базы. */}
      {!isBonus && (
        <DroneField
          methods={paymentMethods}
          location={location.staffLocation ?? location.fixed ?? undefined}
          date={today}
        />
      )}

      {tour && (
        <TourFields
          code={chosen?.code}
          listPrice={Number(chosen?.price ?? 0)}
          people={people}
          onPeopleChange={setPeople}
          inputClass={inputClass}
          labelClass="block text-sm font-medium"
        />
      )}

      {/* Примечание к занятию (пачка №9, пак 3): то же поле, что у админа.
          Инструктору есть что сказать про занятие — «катал с сыном», «доска
          №2», «обещали вернуться в пятницу», — и раньше это оседало только в
          голове. Необязательное: заставлять писать по строчке к каждой записи
          на пляже никто не будет. */}
      <div>
        <label htmlFor="note" className="mb-1 block text-sm font-medium">
          Примечание
        </label>
        <textarea
          id="note"
          name="note"
          rows={2}
          placeholder="Например: доска №2, обещал вернуться в пятницу"
          className={inputClass}
        />
      </div>

      {/* Дата занятия. По умолчанию сегодня — это главный сценарий, «оформить
          человека на пляже сразу после занятия». Но менять её можно в пределах
          недели в обе стороны: забыл записать вчерашнего клиента, или клиент
          заплатил сегодня, а катается завтра (пачка №10, п.2). Границы считаем
          от серверной даты — см. lib/recordDate. */}
      <div>
        <label htmlFor="date" className="mb-1 block text-sm font-medium">
          Дата занятия *
        </label>
        <input
          id="date"
          name="date"
          type="date"
          required
          defaultValue={today}
          min={min}
          max={max}
          className={`${NATIVE_PICKER} ${inputClass}`}
        />
        <p className="mt-1 text-xs text-muted">
          По умолчанию сегодня. Можно сдвинуть на неделю в любую сторону —
          дальше запись оформляет админ.
        </p>
      </div>

      <button
        type="submit"
        disabled={pending}
        className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-accent px-7 py-4 text-base font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-60"
      >
        {pending && <Spinner />}
        {pending ? "Записываем…" : "Записать"}
      </button>

      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
    </form>
  );
}
