import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAppUser } from "@/lib/auth";
import { locationFieldProps } from "@/lib/locations";
import { vnPeriod, vnToday } from "@/lib/dates";
import { getActiveDict, getChannelNames, embeddedName } from "@/lib/dictionaries";
import { getInstructorStats, vnd } from "@/lib/stats";
import { SHIFT_PAY_LABEL, shiftPayOn } from "@/lib/salary";
import { CopyLink } from "@/app/[locale]/admin/CopyLink";
import { RecordForm, type RecordPrefill } from "./RecordForm";
import { createMyRefCodeAction } from "../actions";
import { firstBasicTrainingByPhone, asAgentPlan } from "@/lib/agentReward";
import { memberReferrerFor } from "@/lib/referrals";
import { sortServicesByType } from "@/lib/serviceOrder";
import { PageHeader } from "@/components/cabinet/PageHeader";

// «Записать клиента»: имя, телефон, услуга, дата → клиент + сессия.
// Сценарий: оформить человека на пляже за 30 секунд сразу после занятия.
// Если пришли из заявки (?booking=id) — поля уже заполнены.

export default async function RecordPage({
  searchParams,
}: {
  searchParams: Promise<{ booking?: string }>;
}) {
  const { booking: bookingId } = await searchParams;
  const supabase = await createClient();
  const user = await getAppUser();
  const today = vnToday();

  // «Сколько я сегодня заработал» — главный вопрос инструктора в конце дня, а
  // до сих пор ответ был только за месяц (карточка в сайдбаре). Считаем тем же
  // getInstructorStats, но за диапазон «сегодня–сегодня»; service-role — потому
  // что дележ 15% смотрит на чужие сессии и смены дня (см. lib/salary).
  // Админу не считаем вовсе: ЗП у него нет, все слагаемые всё равно нули.
  const todayStats =
    user?.role === "instructor"
      ? await getInstructorStats(
          supabase,
          user.id,
          vnPeriod(today, today),
          "instructor",
          createAdminClient(),
        )
      : null;
  // Смена сегодня одна (день = один выход), поэтому берём первую строку.
  const todayShift = todayStats?.shiftRows[0] ?? null;

  // Личный реф-код инструктора берём отдельным запросом (а НЕ через getAppUser),
  // чтобы до наката 0011 не ронять авторизацию во всех кабинетах. RLS
  // users_select_own разрешает читать свою строку.
  let myRefCode: string | null = null;
  if (user?.role === "instructor") {
    const { data: me } = await supabase
      .from("users")
      .select("ref_code")
      .eq("id", user.id)
      .maybeSingle();
    myRefCode = (me?.ref_code as string | null) ?? null;
  }

  // Услуги из базы: форма отправляет uuid услуги, цена подставится на сервере.
  // Без категории subscription: абонемент — не сессия, он продаётся через
  // «Продажу абонемента» (иначе клиент не получит минуты и членство).
  // Порядок «по типажам» (lib/serviceOrder.ts): базовое обучение первым —
  // форма и выбирает по умолчанию первую услугу списка.
  // Цена нужна форме не для отправки (сервер всё равно считает сам), а для
  // подписи про агентскую скидку: на процентном тарифе «−5%» без цены в сумму
  // не превратить.
  const { data: serviceRows } = await supabase
    .from("services")
    .select("id, name, code, category, price")
    .eq("active", true)
    .neq("category", "subscription");
  const services = sortServicesByType(serviceRows ?? []);

  const [paymentMethods, channels] = await Promise.all([
    getActiveDict(supabase, "payment_methods"),
    getChannelNames(supabase),
  ]);

  let prefill: RecordPrefill | undefined;
  if (bookingId) {
    const { data: booking } = await supabase
      .from("bookings")
      .select(
        "id, client_name, phone, service_id, ref_code, telegram_username, payment_method_id, city, src, location, payment:payment_methods(name)",
      )
      .eq("id", bookingId)
      .maybeSingle();
    if (booking) {
      prefill = {
        bookingId: booking.id,
        name: booking.client_name,
        phone: booking.phone,
        serviceId: booking.service_id ?? undefined,
        refCode: booking.ref_code,
        telegram: booking.telegram_username,
        // Способ оплаты админ уже выбрал в карточке заявки — не спрашиваем
        // второй раз, просто подставляем (инструктор может поменять).
        paymentMethodId: booking.payment_method_id,
        paymentMethodName: embeddedName(booking.payment),
        // Город и канал записи уже указаны в заявке — подставляем, чтобы
        // инструктор не вспоминал их заново (поменять можно).
        city: booking.city,
        channel: booking.src,
        location: booking.location,
      };
      // Скидку даёт ТОЛЬКО агентский код, инструкторский — нет. Проверяем,
      // чей это код, чтобы форма не обещала скидку там, где её не будет
      // (та же логика, что в recordClientAction при расчёте чека).
      if (booking.ref_code) {
        const { data: agent } = await supabase
          .from("agents")
          .select("id, terms_plan")
          .eq("ref_code", booking.ref_code)
          .eq("active", true)
          .maybeSingle();
        prefill.refIsAgent = Boolean(agent);
        // Тариф агента (0046): у разных агентов разные скидки, и подпись должна
        // называть ту, что реально применится.
        prefill.refPlan = asAgentPlan(agent?.terms_plan);
        // Скидка положена только за ПЕРВОЕ базовое обучение: если гость уже
        // катался, форма не должна её обещать (расчёт её и не даст).
        // Проверяем service-role клиентом — своим инструктор не видит сессии
        // напарников, и форма обещала бы скидку гостю, который базовое
        // обучение уже прошёл (тот же разрыв, что в recordClientAction).
        if (prefill.refIsAgent) {
          const known = await firstBasicTrainingByPhone(createAdminClient(), [
            booking.phone,
          ]);
          prefill.refDiscount = known.get(booking.phone as string);
        } else {
          // Не агент — может, ссылка члена клуба (0063): тогда за нового гостя
          // рефу минуты, и инструктор должен знать это ДО занятия.
          prefill.refIsClient = Boolean(
            await memberReferrerFor(createAdminClient(), booking.ref_code),
          );
        }
      }
    }
  }

  return (
    <div>
      <PageHeader
        title="Записать клиента"
        hint="Сессия запишется на вас — вы и получите 15% от чека."
      />

      {todayStats && (
        <div className="mt-6 rounded-2xl border border-line bg-surface p-4">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm font-semibold">Моя ЗП за сегодня</p>
            <p className="text-2xl font-bold text-primary">
              {vnd(todayStats.salary)}
            </p>
          </div>

          <div className="mt-2 space-y-1 text-xs text-muted">
            <p>
              15% с занятий дня:{" "}
              <span className="font-bold text-ink">
                {vnd(todayStats.salaryFromSessions)}
              </span>
              {todayStats.sharedDays > 0
                ? " · поделены между открывшими смену"
                : todayStats.ownDays > 0
                  ? " · смен на день нет, считаем с ваших чеков"
                  : ""}
            </p>
            {todayStats.toursCount > 0 && (
              <p>
                Экскурсии и сафари:{" "}
                <span className="font-bold text-ink">
                  {vnd(todayStats.salaryFromTours)}
                </span>
                {` · выездов ${todayStats.toursCount}`}
              </p>
            )}

            {/* Выход отдельной строкой: фикс за выход попадает в сумму только после
                закрытия смены, и без объяснения цифра выглядит заниженной. */}
            {!todayShift ? (
              <p>Выход: смена не открыта — за сегодня не зачтётся.</p>
            ) : todayShift.status === "paid" ? (
              <p>
                Выход зачтён:{" "}
                <span className="font-bold text-ink">{vnd(shiftPayOn(today))}</span>
              </p>
            ) : todayShift.status === "notClosed" ? (
              <p>
                Выход ждёт закрытия смены: +{vnd(shiftPayOn(today))} после закрытия.
              </p>
            ) : (
              <p className="text-amber-600">
                Выход не зачтён: {SHIFT_PAY_LABEL[todayShift.status]}
                {todayShift.comment ? ` · ${todayShift.comment}` : ""}
              </p>
            )}

            {/* Котёл абонементов: сегодня он чаще всего пуст — показываем
                строку только когда за день что-то оплатили. */}
            {todayStats.salaryFromSubs > 0 && (
              <p>
                Доля с абонементов дня:{" "}
                <span className="font-bold text-ink">
                  {vnd(todayStats.salaryFromSubs)}
                </span>{" "}
                · котёл {vnd(todayStats.subsPool)} на{" "}
                {todayStats.instructorsCount}
              </p>
            )}

            <p className="pt-1">
              Ваших занятий сегодня: {todayStats.sessionsCount} · чеки{" "}
              {vnd(todayStats.revenue)}
            </p>
          </div>
        </div>
      )}

      {/* Личная реф-ссылка (пак C): дайте её клиенту вне дома — он запишется
          сразу на вас, без скидки. Показываем только инструкторам. */}
      {user?.role === "instructor" && (
        <div className="mt-6 rounded-2xl border border-line bg-surface p-4">
          <p className="text-sm font-semibold">Моя ссылка для записи</p>
          <p className="mt-1 text-xs text-muted">
            Клиент по ней запишется напрямую на вас (без скидки — она только у агентов).
          </p>
          <div className="mt-3">
            {myRefCode ? (
              <CopyLink path={`/r/${myRefCode}`} />
            ) : (
              <form action={createMyRefCodeAction}>
                <button
                  type="submit"
                  className="rounded-full border border-line px-4 py-2 text-xs font-semibold text-muted transition-colors hover:border-primary hover:text-primary"
                >
                  Создать мою ссылку
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <div className="mt-6">
        <RecordForm
          services={services ?? []}
          today={today}
          paymentMethods={paymentMethods}
          channels={channels}
          prefill={prefill}
          location={locationFieldProps(user ?? { role: "instructor", location: null })}
        />
      </div>
    </div>
  );
}
