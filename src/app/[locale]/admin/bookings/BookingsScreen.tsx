// Экран «Актуальные заявки» — общий для админа и СММщика (кабинет /smm):
// поток заявок они ведут вдвоём. Базовый путь для ссылок приходит параметром.
import Link from "next/link";
import { ClientLocale } from "@/components/cabinet/ClientLocale";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { dayLabel, vnToday } from "@/lib/dates";
import {
  confirmBookingAction,
  saveBookingAction,
  setStatusAction,
  coverBookingAction,
} from "../actions";
import { vnd } from "@/lib/stats";
import { channelNaming } from "@/lib/channels";
import { PhuQuocBadge } from "@/components/cabinet/PhuQuocBadge";
import { resolveRefOwners, refOwnerLabel, type RefOwner } from "@/lib/refOwner";
import { firstBasicTrainingByPhone } from "@/lib/agentReward";
import { SaveForm } from "../SaveForm";
import { getActiveDict, getChannelNames } from "@/lib/dictionaries";
import { BookingCreateForm } from "./BookingCreateForm";
import { PaidFields } from "./PaidFields";
import { PageHeader } from "@/components/cabinet/PageHeader";
import { MemberLinkBar } from "@/components/cabinet/MemberLinkBar";
import { NATIVE_PICKER } from "@/components/cabinet/fieldClasses";
import { sortServicesByType } from "@/lib/serviceOrder";
import { failIfReadError } from "@/lib/dbError";
import { getAppUser, isPointSenior } from "@/lib/auth";
import { viewLocation } from "@/lib/viewLocation";
import {
  LOCATION_LABELS,
  SCHOOL_LOCATIONS,
  locationFieldProps,
  type SchoolLocation,
} from "@/lib/locations";

// Лента «Актуальные заявки»: полный цикл new → contacted → confirmed →
// done/cancelled/archived. «Ожидает оплату» — не отдельный статус, а
// подтверждённая запись, которую уже принял инструктор (accepted_by).
// «Перенесена» — бейдж по rescheduled_at, статус при этом живёт дальше.
//
// Галочка «Клиент уже оплатил» (paid, 0036) отменяет «Ожидает оплату»: деньги
// у школы, ждём только занятия. Раньше бейдж считался по одному accepted_by, и
// оплаченная заявка после принятия инструктором всё равно писала «Ожидает
// оплату» — админ видел в ленте долг, которого нет.

interface BookingRow {
  id: string;
  booking_no: number | null;
  client_name: string;
  phone: string;
  telegram_username: string | null;
  preferred_date: string | null;
  scheduled_time: string | null;
  age: number | null;
  weight: number | null;
  status: string;
  pinned: boolean;
  ref_code: string | null;
  src: string | null;
  location: SchoolLocation;
  city: string | null;
  locale: string | null;
  utm: Record<string, string> | null;
  internal_note: string | null;
  client_id: string | null;
  rescheduled_at: string | null;
  created_at: string;
  services: { name: string; category: string } | null;
  accepted: { name: string } | null;
  payment_method_id: string | null;
  payment: { name: string } | null;
  paid: boolean | null; // деньги получены до занятия (0036)
  paid_on: string | null; // когда именно заплатили, если не в день занятия (0042)
  // Чем закрыта заявка (0038): занятием или продажей абонемента. null у всех
  // заявок, закрытых до этой миграции, и у закрытых кнопкой «Выполнена».
  subscription_id: string | null;
  session: SessionLink | null;
}

// Занятие, которым закрыта заявка. Одно занятие может закрывать несколько
// заявок — парное обучение записывают одной сессией на двоих.
interface SessionLink {
  id: string;
  date: string;
  amount: number | null;
  services: { name: string } | null;
  instructor: { name: string } | null;
  clients?: { name: string } | null;
}

const TERMINAL = ["done", "cancelled", "archived"];

// Заявка, которая закончилась занятием (а не отказом). У «выполнена» это видно
// по статусу; в архиве статус уже общий для всех закрытых, поэтому смотрим на
// клиента: его привязывает оформление занятия, у отменённых заявок его нет.
// Нужно, чтобы не пугать «оплата не указана» там, где клиент просто не пришёл.
function isClosedDeal(b: BookingRow): boolean {
  return b.status === "done" || (b.status === "archived" && b.client_id !== null);
}

// Заявка закрыта, а чем — неизвестно: занятия нет, абонемента нет (0038).
// Так выглядят заявки, закрытые кнопкой «Выполнена» мимо «Записать клиента»:
// клиент откатал, а в выручке, статистике и ЗП инструктора этого нет.
//
// Заявки, закрытые до 0038, остались без связи и после неё — их привязывают
// руками один раз, кнопкой «Клиент учтён в другом занятии»; поэтому
// формулировка нейтральная («не привязано»), а не обвинительная.
function isDealWithoutSession(b: BookingRow): boolean {
  return isClosedDeal(b) && !b.session && !b.subscription_id;
}

// Заявка принята инструктором и ждёт занятия. Именно здесь бейдж говорит про
// деньги — поэтому здесь же учитывается отметка «уже оплатил».
function isAwaiting(b: BookingRow): boolean {
  return b.status === "confirmed" && Boolean(b.accepted);
}

// Подпись и цвет бейджа. «Ожидает оплату» вычисляем из accepted.
function statusBadge(b: BookingRow): { label: string; cls: string } {
  if (isAwaiting(b))
    return b.paid
      ? { label: "Оплачена", cls: "bg-emerald-500/10 text-emerald-600" }
      : { label: "Ожидает оплату", cls: "bg-purple-500/10 text-purple-600" };
  const map: Record<string, { label: string; cls: string }> = {
    // Залитый бейдж, а не бледная плашка: новая заявка — единственный статус,
    // требующий действия прямо сейчас, и на телефоне её видно первой.
    new: { label: "Новая", cls: "bg-red-500 text-white" },
    contacted: { label: "В обработке", cls: "bg-amber-500/10 text-amber-600" },
    confirmed: { label: "Подтверждена", cls: "bg-primary/10 text-primary" },
    done: { label: "Выполнена", cls: "bg-emerald-500/10 text-emerald-600" },
    cancelled: { label: "Отменена", cls: "bg-line text-muted" },
    archived: { label: "Архив", cls: "bg-line text-muted" },
  };
  return map[b.status] ?? { label: b.status, cls: "bg-line text-muted" };
}

// Приоритет в ленте: закреплённые → новые → в обработке → подтверждённые →
// ожидающие оплату; выполненные/отменённые всегда внизу.
function rank(b: BookingRow): number {
  if (TERMINAL.includes(b.status)) return 100;
  if (b.pinned) return 0;
  if (b.status === "new") return 1;
  // «В обработке» (contacted) из ленты убран 16.11.2026; старые такие
  // заявки стоят рядом с новыми — им нужно то же действие.
  if (b.status === "contacted") return 1;
  if (b.status === "confirmed" && !b.accepted) return 3;
  return 4;
}

const inputClass =
  "w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-primary";
const btnGhost =
  "rounded-full border border-line px-4 py-2 text-xs font-semibold text-muted transition-colors hover:border-primary hover:text-primary";
const btnAccent =
  "rounded-full bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-strong";

// Карточка заявки: свёрнута — одна строка, тап раскрывает детали и действия.
function BookingCard({
  b,
  today,
  refOwner,
  refDiscount,
  paymentMethods,
  coverCandidates,
  paths,
  srcLabel,
  showLocation,
  canMoveLocation,
}: {
  b: BookingRow;
  today: string;
  // Владелец реф-ссылки заявки: агент (скидка + награда) или инструктор
  // (просто «записался к нему»). undefined — код есть, а владельца не нашли.
  refOwner: RefOwner | undefined;
  // Положена ли скидка этому гостю на самом деле; undefined — не проверяли.
  refDiscount?: boolean;
  paymentMethods: { id: string; name: string }[];
  // Занятия, к которым эту заявку можно привязать: соседние по дате, чтобы в
  // списке не оказалась вся история школы.
  coverCandidates: SessionLink[];
  /** Куда ведут ссылки карточки: в кабинет того, кто открыл ленту. */
  paths: BookingPaths;
  // Подпись канала: у рекламной метки название из «Материалов» («Баннер,
  // Фукуок» вместо phuquoc-banner), у ручного канала как записано.
  srcLabel: string | null;
  // Экран показывает обе точки: тогда заявку Фукуока метим бейджем. В режиме
  // одной точки он лишний, вся лента и так про неё.
  showLocation: boolean;
  // Сменить точку заявки может только офис; старший ведёт свою точку (0079).
  canMoveLocation: boolean;
}) {
  const badge = statusBadge(b);
  const terminal = TERMINAL.includes(b.status);
  const utmEntries = Object.entries(b.utm ?? {});

  return (
    <details
      className={`group rounded-2xl border bg-surface ${
        b.pinned && !terminal
          ? "border-red-400 shadow-[0_0_14px_rgba(248,113,113,0.35)]"
          : b.status === "new"
            ? // Необработанная заявка выделяется и самой карточкой: в длинной
              // ленте бейдж в правом краю строки взгляд проскакивал.
              "border-red-300"
            : "border-line"
      }`}
    >
      {/* Свёрнутая строка */}
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1">
          <p className={`truncate font-bold ${terminal ? "text-muted" : ""}`}>
            {b.pinned && !terminal && <span title="Закреплена">📌 </span>}
            {b.booking_no != null && (
              <span className="text-muted">#{b.booking_no} </span>
            )}
            {b.client_name}
          </p>
          {/* Услуга — своей строкой и заметно: раньше она шла мелким серым
              текстом вперемешку с датой и терялась (prompts 3, п.2). */}
          <p
            className={`truncate text-sm font-semibold ${terminal ? "text-muted" : "text-ink"}`}
          >
            {b.services?.name ?? "Услуга не указана"}
          </p>
          <p className="truncate text-xs text-muted">
            {[b.preferred_date === today ? "Сегодня" : b.preferred_date, b.scheduled_time]
              .filter(Boolean)
              .join(" · ") || "Детали не заполнены"}
          </p>
        </div>
        {/* Вторая точка школы (08.12.2026): заявку с Фукуока видно прямо в
            свёрнутой строке, чтобы её не взяли в работу как нячангскую. С
            этапа 3 по точке самой заявки (её можно поменять), а не по метке. */}
        {showLocation && b.location === "phuquoc" && <PhuQuocBadge />}
        {b.rescheduled_at && !terminal && (
          <span className="rounded-full bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-600">
            Перенесена
          </span>
        )}
        {/* Деньги уже у школы, а бейдж статуса про это не говорит (заявка ещё
            новая, в обработке или её не принял инструктор). Плашка нужна прямо
            в свёрнутой строке: раньше отметку было видно только внутри
            раскрытой карточки, и в ленте оплаченная заявка ничем не
            отличалась от неоплаченной. */}
        {b.paid && !terminal && !isAwaiting(b) && (
          <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-600">
            ✅ Оплачена
          </span>
        )}
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${badge.cls}`}>
          {badge.label}
        </span>
        <span className="text-muted transition-transform group-open:rotate-180">▾</span>
      </summary>

      {/* Раскрытая карточка */}
      <div className="border-t border-line/70 p-4 pt-3">
        <div className="space-y-0.5 text-sm">
          <a href={`tel:${b.phone}`} className="text-primary underline">
            {b.phone}
          </a>
          {/* Ник в телеге приходит с сайта (0018) — второй способ достучаться,
              когда номер не отвечает. */}
          {b.telegram_username && (
            <a
              href={`https://t.me/${b.telegram_username}`}
              target="_blank"
              rel="noreferrer"
              className="block text-primary underline"
            >
              @{b.telegram_username}
            </a>
          )}
          {b.accepted && (
            <p className="text-muted">
              Принял: <span className="text-primary">{b.accepted.name}</span>
            </p>
          )}
        </div>

        {/* Чем платят. Отдельной заметной плашкой, а не строчкой в общем
            списке: способ оплаты ищут глазами (пачка №5, чек-лист админки).
            Проставляется сам, когда заявку доводят до занятия. */}
        {/* «Уже оплачено» (0036) — про то, что деньги УЖЕ у школы, а не про то,
            чем платят. Живой случай: написал в инстаграм, сразу перевёл,
            катается послезавтра. Отдельной плашкой, чтобы инструктор увидел её
            на пляже и не спросил деньги второй раз. */}
        {b.paid && (
          <p className="mt-2 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-bold text-emerald-600">
            <span aria-hidden>✅</span>
            Клиент уже оплатил{b.payment ? ` · ${b.payment.name}` : ""}
            {b.paid_on ? ` · оплачено ${dayLabel(b.paid_on)}` : ""}
          </p>
        )}

        {!b.paid && b.payment ? (
          <p className="mt-2 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-bold text-emerald-600">
            <span aria-hidden>💵</span>
            Оплата: {b.payment.name}
          </p>
        ) : !b.paid && (
          // Заявку довели до занятия, а чем расплатились — не записано. Так
          // бывает, когда её закрыли кнопкой «Выполнена» вручную, минуя
          // «Записать клиента»: способ оплаты там никто не спрашивает. Раньше
          // в этом случае не было видно НИЧЕГО, и пустота читалась как «такого
          // поля нет». Теперь видно, что данные не внесли, — а поправить можно
          // в поле «Чем оплатил» ниже.
          isClosedDeal(b) && (
            <p className="mt-2 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm font-bold text-amber-600">
              <span aria-hidden>💵</span>
              Оплата: не указана
            </p>
          )
        )}

        {/* Чем закрыта заявка (0038). Раньше между заявкой и занятием не было
            связи вообще: по «Выполнена» нельзя было сказать, состоялось ли
            занятие и на какую сумму, — приходилось искать клиента в «Сессиях»
            руками. */}
        {b.session && (
          <Link
            href={paths.sessions}
            className="mt-2 flex items-center gap-2 rounded-xl border border-line bg-line/20 px-3 py-2 text-sm text-muted transition-colors hover:border-primary"
          >
            <span aria-hidden>🏄</span>
            <span className="min-w-0">
              Занятие:{" "}
              <span className="font-semibold text-ink">
                {b.session.services?.name ?? "услуга не указана"}
              </span>{" "}
              · {b.session.date} · {vnd(b.session.amount ?? 0)}
              {b.session.instructor?.name ? ` · ${b.session.instructor.name}` : ""}
            </span>
          </Link>
        )}

        {b.subscription_id && !b.session && (
          <p className="mt-2 flex items-center gap-2 rounded-xl border border-line bg-line/20 px-3 py-2 text-sm text-muted">
            <span aria-hidden>🎟️</span>
            Закрыта продажей абонемента
          </p>
        )}

        {/* Закрыта, а занятия за ней не числится. */}
        {isDealWithoutSession(b) && (
          <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
            <span className="font-bold">Занятие не привязано.</span> Заявка
            закрыта, но занятия за ней в базе нет — значит, выручка и 15%
            инструктору по ней не посчитаны. Если клиент катался, проведите её
            через «Записать клиента» или укажите занятие, в котором он учтён.
          </p>
        )}

        {/* Язык гостя (0060): на каком языке он читал сайт, когда записывался.
            Стоит НАД атрибуцией и плашкой, а не строчкой в сером блоке: это не
            статистика, а то, что нужно знать до звонка. */}
        <ClientLocale locale={b.locale} className="mt-2" />

        {/* Атрибуция: откуда пришёл клиент */}
        {(b.src || b.city || b.ref_code || utmEntries.length > 0) && (
          // break-all: метки рекламы (fbclid и т.п.) — строки без пробелов до
          // ~1000 px, на телефоне они распирали страницу вбок.
          <div className="mt-2 space-y-0.5 break-all rounded-xl bg-line/30 px-3 py-2 text-xs text-muted">
            {b.src && <p>Канал записи: {srcLabel}</p>}
            {/* Города нет у заявок с сайта и у всех старых — там строки просто
                не будет, а вписать город можно в полях ниже. */}
            {b.city && <p>Город: {b.city}</p>}
            {/* Вместо сырого кода — имя того, кто привёл гостя, и правда про
                скидку: её даёт только активная агентская ссылка (п.4/5). */}
            {b.ref_code && <p>{refOwnerLabel(b.ref_code, refOwner, refDiscount)}</p>}
            {utmEntries.map(([k, v]) => (
              <p key={k}>
                {k}: {v}
              </p>
            ))}
          </div>
        )}

        {/* Одна форма на всю карточку (16.11.2026). Раньше их было три (поля,
            перенос, «учтён в занятии») и до восьми кнопок в ряд; начальник
            терялся, что тут главное. Теперь главная кнопка одна и зависит от
            статуса, редкие действия свёрнуты в «Ещё». Кнопки статусов идут
            через свой formAction мимо SaveForm: у них обратная связь своя,
            меняется бейдж карточки. SaveForm подтверждает именно сохранение. */}
        <SaveForm
          action={b.status === "new" ? confirmBookingAction : saveBookingAction}
          className="mt-3"
        >
          <input type="hidden" name="id" value={b.id} />
          {/* Прежняя дата: по ней сервер понимает, что дату сменили, и ставит
              бейдж «Перенесена» (бывшая форма «Перенести на»). */}
          <input type="hidden" name="prevDate" value={b.preferred_date ?? ""} />

          {/* Точка (0077): гость ошибся или катание перенесли. Занятие или
              абонемент, которыми закрыта заявка, переезжают вместе с ней. */}
          {canMoveLocation && (
            <label className="mb-2 block text-xs text-muted">
              Точка
              <select
                name="location"
                defaultValue={b.location}
                className={`mt-1 ${inputClass}`}
              >
                {SCHOOL_LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {LOCATION_LABELS[loc]}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 items-end gap-2">
            {/* min-w-0: иначе нативный датапикер не даёт ячейке ужаться и
                выталкивает соседнее поле за экран (см. NATIVE_PICKER). */}
            <label className="min-w-0 text-xs text-muted">
              Дата
              <input
                type="date"
                name="preferredDate"
                defaultValue={b.preferred_date ?? ""}
                className={`mt-1 ${NATIVE_PICKER} ${inputClass}`}
              />
            </label>
            <label className="min-w-0 text-xs text-muted">
              Время прихода
              <input
                type="text"
                name="scheduledTime"
                defaultValue={b.scheduled_time ?? ""}
                placeholder="10:30"
                className={`mt-1 ${inputClass}`}
              />
            </label>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-xs text-muted">
              Возраст
              <input
                type="number"
                name="age"
                defaultValue={b.age ?? ""}
                min={1}
                className={`mt-1 ${inputClass}`}
              />
            </label>
            <label className="text-xs text-muted">
              Вес, кг
              <input
                type="number"
                name="weight"
                defaultValue={b.weight ?? ""}
                min={1}
                className={`mt-1 ${inputClass}`}
              />
            </label>
          </div>
          {/* Города в карточке больше нет (16.11.2026): у заявок его почти не
              заполняли, а спрашивает его «Записать клиента». */}
          <label className="mt-2 block text-xs text-muted">
            Заметка (пожелания клиента, договорённости — видна инструкторам)
            <textarea
              name="note"
              rows={2}
              defaultValue={b.internal_note ?? ""}
              className={`mt-1 ${inputClass}`}
            />
          </label>
          {/* «Уже оплатил» (0036) и поля оплаты за ним. У закрытой заявки способ
              проставило занятие, его можно поправить и без галочки. */}
          <div className="mt-2 space-y-2">
            <PaidFields
              paymentMethods={paymentMethods}
              defaultPaid={Boolean(b.paid)}
              defaultMethodId={b.payment_method_id}
              defaultMethodName={b.payment?.name ?? null}
              defaultPaidOn={b.paid_on}
              showMethod={isClosedDeal(b)}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {/* Главное действие. Новую заявку подтверждают — она уходит в
                записи и к инструкторам. Подтверждённую доводят до занятия
                («Записать клиента») или продажи абонемента: это закрывает
                заявку и считает выручку и 15% инструктору. */}
            {(b.status === "new" || b.status === "contacted") && (
              <button type="submit" formAction={confirmBookingAction} className={btnAccent}>
                Подтвердить → в записи
              </button>
            )}
            {!terminal && (
              <Link
                href={
                  b.services?.category === "subscription"
                    ? paths.subscription(b.id)
                    : paths.record(b.id)
                }
                className={b.status === "confirmed" ? btnAccent : btnGhost}
              >
                {b.services?.category === "subscription" ? "Продать абонемент" : "Записать клиента"}
              </Link>
            )}
            {/* «Сохранить» есть и у закрытых заявок: их поля (способ и дата
                оплаты, заметка) правятся, а без кнопки введённое молча
                пропадало. Статус кнопка не трогает. У новой своя кнопка выше. */}
            {b.status !== "new" && b.status !== "contacted" && (
              <button type="submit" className={btnGhost}>
                Сохранить
              </button>
            )}
          </div>

          {/* Кнопки «Выполнена» здесь больше нет (16.11.2026): она закрывала
              заявку БЕЗ занятия, выручка и 15% инструктору не считались, и ею
              закрывали откатавших клиентов. Правильные пути — «Записать
              клиента» и «Клиент учтён в другом занятии» в «Ещё».
              «Закрепить» убран: по базе им не пользовались ни разу. «В
              обработку» убран по решению David: новую заявку сразу
              подтверждают. */}
          {(() => {
            const canCover =
              b.status !== "new" &&
              (!terminal || b.status === "cancelled" || isDealWithoutSession(b)) &&
              coverCandidates.length > 0;
            const hasMore =
              !terminal || b.status === "done" || b.status === "cancelled" ||
              b.status === "archived" || canCover;
            if (!hasMore) return null;
            return (
              <details className="mt-3 rounded-xl border border-line bg-line/10 p-3">
                <summary className="cursor-pointer text-xs font-semibold text-muted">
                  Ещё
                </summary>
                <div className="mt-2 flex flex-wrap gap-2">
                  {!terminal && (
                    <button
                      formAction={setStatusAction.bind(null, "cancelled")}
                      className="rounded-full border border-line px-4 py-2 text-xs font-semibold text-muted transition-colors hover:border-red-500 hover:text-red-500"
                    >
                      Отменить заявку
                    </button>
                  )}
                  {(b.status === "done" || b.status === "cancelled") && (
                    <button formAction={setStatusAction.bind(null, "archived")} className={btnGhost}>
                      В архив
                    </button>
                  )}
                  {/* Обратный ход из архива: гость оплатил, не пришёл и
                      перезаписался на другой день (заявка 81). Заявку, за
                      которой уже стоит занятие или абонемент, — в «Выполнена»,
                      остальные — в «Подтверждена», откуда снова доступно
                      «Записать клиента». */}
                  {b.status === "archived" && (
                    <button
                      formAction={setStatusAction.bind(
                        null,
                        b.session || b.subscription_id ? "done" : "confirmed",
                      )}
                      className={btnGhost}
                    >
                      Вернуть из архива
                    </button>
                  )}
                </div>

                {/* «Учтена в занятии» (0038). Парное обучение — одна сессия на
                    двоих, а заявок две. Заявка встаёт «Выполнена» и указывает
                    на то же занятие; денег это не добавляет — выручка живёт на
                    сессии. Отменённым блок тоже нужен: заявку-спутника раньше
                    закрывали «Отменить» (заявка 76 от 11.08), исправляют здесь. */}
                {canCover && (
                  <div className="mt-3 border-t border-line/70 pt-3">
                    <p className="text-xs font-semibold text-muted">
                      Клиент учтён в другом занятии
                    </p>
                    <div className="mt-1 flex flex-wrap items-end gap-2">
                      <label className="min-w-0 flex-1 text-xs text-muted">
                        Занятие
                        <select name="sessionId" className={`mt-1 ${inputClass}`}>
                          {coverCandidates.map((s) => (
                            <option key={s.id} value={s.id}>
                              {[
                                s.clients?.name ?? "клиент",
                                s.services?.name ?? "услуга",
                                s.date,
                                vnd(s.amount ?? 0),
                              ].join(" · ")}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button formAction={coverBookingAction} className={btnGhost}>
                        Учтена
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] text-muted">
                      Для второго человека из парного занятия: заявка закроется как
                      выполненная, второй раз деньги не посчитаются.
                    </p>
                  </div>
                )}
              </details>
            );
          })()}
        </SaveForm>
      </div>
    </details>
  );
}

// Чипсы-фильтры по статусу (обычные ссылки — страница серверная).
const FILTERS: { key: string; label: string }[] = [
  { key: "", label: "Все" },
  { key: "new", label: "Новые" },
  { key: "confirmed", label: "Подтверждены" },
  { key: "awaiting", label: "Ждут оплату" },
  { key: "done", label: "Выполнены" },
  { key: "cancelled", label: "Отменены" },
  { key: "archived", label: "Архив" },
];

// Ссылки ленты. У офиса это его кабинет (/admin, /smm), у старшего точки —
// кабинет инструктора, где адреса свои (абонемент там в единственном числе).
interface BookingPaths {
  list: string;
  sessions: string;
  record: (id: string) => string;
  subscription: (id: string) => string;
}

function officePaths(base: string): BookingPaths {
  return {
    list: `${base}/bookings`,
    sessions: `${base}/sessions`,
    record: (id) => `${base}/record?booking=${id}`,
    subscription: (id) => `${base}/subscriptions?booking=${id}`,
  };
}

const SENIOR_PATHS: BookingPaths = {
  list: "/instructor/requests",
  sessions: "/instructor/sessions",
  record: (id) => `/instructor/record?booking=${id}`,
  subscription: (id) => `/instructor/subscription?booking=${id}`,
};

export async function BookingsScreen({
  searchParams,
  base,
}: {
  searchParams: Promise<{ status?: string }>;
  /** Кабинет, из которого открыт экран: «/admin», «/smm» или «/instructor»
   *  (старший точки, 0079). */
  base: string;
}) {
  const { status: filter = "" } = await searchParams;
  const today = vnToday();
  const user = await getAppUser();
  // Старший точки видит ленту своей точки (0079). Читаем служебным ключом и
  // режем по его точке здесь: своя RLS отдаёт инструктору только его
  // занятия, а для «учтён в занятии» нужны занятия точки. Права на запись
  // проверяет каждое действие (admin/actions → requireBookingEditor).
  const senior = base === "/instructor" && isPointSenior(user);
  if (base === "/instructor" && !senior) return null;
  const supabase = senior ? createAdminClient() : await createClient();
  const paths = senior ? SENIOR_PATHS : officePaths(base);
  const location = senior ? user.location : await viewLocation(user);
  const locationField = locationFieldProps(user ?? { role: "admin", location: null }, location);
  const [paymentMethods, channels, materialsRes] = await Promise.all([
    getActiveDict(supabase, "payment_methods"),
    getChannelNames(supabase),
    // Подписи рекламных меток, как в «Статистике». Не прочиталось — покажем
    // метку как есть: это подпись, а не деньги, ленту из-за неё не роняем.
    supabase.from("materials").select("src, label"),
  ]);
  const naming = channelNaming(
    (materialsRes.data ?? []) as { src: string; label: string }[],
  );

  // Услуги для формы ручной заявки. Абонемент отсюда исключён намеренно: его
  // продают через /admin/subscriptions, иначе продажа пройдёт мимо минут
  // и membership (та же дыра, что чинили в 4.8).
  const { data: serviceRows } = await supabase
    .from("services")
    .select("id, name, category, code")
    .eq("active", true)
    .neq("category", "subscription");
  // Порядок «по типажам» (lib/serviceOrder.ts).
  const services = sortServicesByType(serviceRows ?? []).map((s) => ({
    id: s.id as string,
    name: s.name as string,
  }));

  // Все колонки одним запросом. Лесенка «не прошло — перечитываем без paid,
  // без paid_on, без связей 0038» убрана 16.08.2026: миграции накатаны, а
  // подстраховка глотала любую ошибку и отдавала ленту без отметок об оплате и
  // без связей с занятиями — то есть тихо неправильную.
  let bookingsQuery = supabase
    .from("bookings")
    .select(
      "id, booking_no, client_name, phone, telegram_username, preferred_date, scheduled_time, age, weight, status, pinned, ref_code, src, location, city, locale, utm, internal_note, client_id, rescheduled_at, created_at, payment_method_id, paid, paid_on, subscription_id, services(name, category), accepted:users!accepted_by(name), payment:payment_methods(name), session:sessions!session_id(id, date, amount, services(name), instructor:users!instructor_id(name))",
    )
    .order("created_at", { ascending: false })
    .limit(200);
  if (location) bookingsQuery = bookingsQuery.eq("location", location);
  const res = await bookingsQuery;

  failIfReadError(res.error, "не удалось прочитать заявки");

  const all = (res.data ?? []) as unknown as BookingRow[];

  // Фильтр: «Все» скрывает архив, остальные чипсы показывают свой срез.
  let bookings = all;
  if (filter === "awaiting") {
    // Оплаченные сюда не попадают: в этом срезе админ ищет, с кого ещё взять
    // деньги, — заявка с галочкой «уже оплатил» там только мешает.
    bookings = all.filter((b) => isAwaiting(b) && !b.paid);
  } else if (filter === "confirmed") {
    bookings = all.filter((b) => b.status === "confirmed" && !b.accepted);
  } else if (filter) {
    bookings = all.filter((b) => b.status === filter);
  } else {
    bookings = all.filter((b) => b.status !== "archived");
  }

  // Сортировка: приоритет статуса, внутри активных — ближайшая дата,
  // внутри закрытых — свежие сверху (created_at уже desc из запроса).
  bookings = [...bookings].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    if (TERMINAL.includes(a.status)) return 0;
    return (a.preferred_date ?? "9999").localeCompare(b.preferred_date ?? "9999");
  });

  // Реф-коды видимых заявок → имена владельцев ссылок (агент или инструктор).
  const refOwners = await resolveRefOwners(
    supabase,
    bookings.map((b) => b.ref_code),
  );

  // Кому из пришедших по агентской ссылке скидка реально положена. Спрашиваем
  // только про них: у остальных заявок реф-строки нет, и проверять нечего.
  const agentPhones = bookings
    .filter((b) => b.ref_code && refOwners.get(b.ref_code)?.kind === "agent")
    .map((b) => b.phone);
  const refDiscounts = await firstBasicTrainingByPhone(supabase, agentPhones);

  const freshCount = all.filter((b) => b.status === "new").length;
  const activeFilter = FILTERS.find((f) => f.key && f.key === filter);

  // Занятия последних двух недель — из них выбирают «в каком занятии учтён»
  // второй человек парной записи. Две недели, а не вся история: привязывают
  // заявку к занятию по горячим следам, а длинный список на телефоне
  // нелистаемый. В карточке из них остаются соседние по дате (±3 дня).
  const coverFrom = new Date(`${today}T00:00:00Z`);
  coverFrom.setUTCDate(coverFrom.getUTCDate() - 14);
  // В режиме одной точки и занятия только её: привязка к занятию перевела бы
  // заявку в его точку, и она пропала бы из ленты.
  let recentQuery = supabase
    .from("sessions")
    .select("id, date, amount, clients(name), services(name), instructor:users!instructor_id(name)")
    .gte("date", coverFrom.toISOString().slice(0, 10))
    .order("date", { ascending: false })
    .limit(200);
  if (location) recentQuery = recentQuery.eq("location", location);
  const { data: recentSessionRows } = await recentQuery;
  const recentSessions = (recentSessionRows ?? []) as unknown as SessionLink[];

  // Соседние по дате занятия: считаем от дня, на который записан гость, а если
  // даты нет — от дня создания заявки.
  const coverCandidatesFor = (b: BookingRow): SessionLink[] => {
    const anchor = b.preferred_date ?? b.created_at.slice(0, 10);
    const from = new Date(`${anchor}T00:00:00Z`);
    const to = new Date(from);
    from.setUTCDate(from.getUTCDate() - 3);
    to.setUTCDate(to.getUTCDate() + 3);
    const fromDay = from.toISOString().slice(0, 10);
    const toDay = to.toISOString().slice(0, 10);
    return recentSessions.filter(
      (s) => s.date >= fromDay && s.date <= toDay && s.id !== b.session?.id,
    );
  };

  return (
    <div>
      <MemberLinkBar />
      {/* Живое обновление ленты и бейджа — в layout кабинета (BookingsBadgeRefresh). */}
      <PageHeader
        title="Актуальные заявки"
        badge={freshCount}
        hint={
          freshCount > 0
            ? `Новых, с которыми ещё не работали: ${freshCount}`
            : "Новых заявок нет — все разобраны"
        }
      />

      {/* Фильтры и создание заявки — одной строкой: это управление лентой, а не
          её содержимое. Раньше форма стояла отдельным блоком над фильтрами и
          отодвигала сами заявки вниз. */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Link
            href={paths.list}
            className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
              filter === ""
                ? "bg-primary text-white"
                : "border border-line text-muted hover:border-primary hover:text-primary"
            }`}
          >
            Все
          </Link>
          {/* Остальные срезы — в выпадающем списке за значком: семь чипсов
              занимали на телефоне три строки над лентой. key={filter}: после
              выбора список пересоздаётся и закрывается сам. */}
          <details key={filter} className="relative">
            <summary
              aria-label="Сортировка заявок"
              className={`flex cursor-pointer list-none items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors [&::-webkit-details-marker]:hidden ${
                activeFilter
                  ? "bg-primary text-white"
                  : "border border-line text-muted hover:border-primary hover:text-primary"
              }`}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                <path d="M3 5h14M6 10h8M9 15h2" />
              </svg>
              {activeFilter?.label}
            </summary>
            <div className="absolute left-0 top-full z-20 mt-1 min-w-44 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-lg">
              {FILTERS.filter((f) => f.key).map((f) => (
                <Link
                  key={f.key}
                  href={`${paths.list}?status=${f.key}`}
                  className={`block px-3 py-2 text-sm transition-colors hover:bg-primary/5 ${
                    filter === f.key ? "font-bold text-primary" : "text-ink"
                  }`}
                >
                  {f.label}
                </Link>
              ))}
            </div>
          </details>
        </div>
        {/* Новую заявку старший не заводит: гостя на пляже он записывает
            сразу занятием («Записать клиента»). */}
        {!senior && (
          <BookingCreateForm
            services={services}
            today={today}
            paymentMethods={paymentMethods}
            channels={channels}
            location={locationField}
          />
        )}
      </div>

      {bookings.length === 0 && (
        <p className="mt-6 text-sm text-muted">Здесь пока пусто.</p>
      )}
      <div className="mt-4 space-y-3">
        {bookings.map((b) => (
          <BookingCard
            key={b.id}
            b={b}
            today={today}
            refOwner={b.ref_code ? refOwners.get(b.ref_code) : undefined}
            refDiscount={refDiscounts.get(b.phone)}
            paymentMethods={paymentMethods}
            coverCandidates={coverCandidatesFor(b)}
            paths={paths}
            srcLabel={naming.labelOf(b.src)}
            showLocation={!location}
            canMoveLocation={!senior}
          />
        ))}
      </div>
    </div>
  );
}
