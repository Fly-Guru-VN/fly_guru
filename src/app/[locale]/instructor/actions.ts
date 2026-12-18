"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isExpensePaidBy, isExpensePaidByChoice } from "@/lib/expensePaidBy";
import {
  getActiveAppUser,
  isAdminLike,
  isPointSenior,
  ROLE_HOME,
  type AppRole,
  type AppUser,
} from "@/lib/auth";
import {
  phoneDigits,
  phonesMatch,
  isValidPhone,
  normalizeTelegram,
  PHONE_ERROR,
} from "@/lib/phone";
import { vnDay, vnToday, subscriptionExpiry } from "@/lib/dates";
import { checkRecordDate } from "@/lib/recordDate";
import { isPaymentClaim } from "@/lib/paymentClaim";
import { minutesLeft } from "@/lib/subscriptions";
import { writeOffSubscription } from "@/lib/subscriptionWriteOff";
import { ensureMembership } from "@/lib/memberships";
import { extendSubscription } from "@/lib/subscriptionExtensions";
import { parseRiders, writeOffNote } from "@/lib/riders";
import { parseVnd } from "@/lib/money";
import { checkPhoto, isShiftPhotoStoragePath } from "@/lib/photos";
import { replacePrivateClientPhoto } from "@/lib/privateStorage";
import {
  activeAgentByCode,
  agentCommissionFor,
  agentRewardApplies,
  agentSubscriptionDeal,
  applyRefDiscount,
  asAgentPlan,
  DEFAULT_AGENT_PLAN,
  grantAgentSubscriptionReward,
  type AgentPlan,
} from "@/lib/agentReward";
import { loadAllClients } from "@/lib/clients";
import {
  grantReferralReward,
  isClubMember,
  memberReferrerFor,
  writeOffBonusMinutes,
} from "@/lib/referrals";
import { subscriptionPriceFor } from "@/lib/subscriptionPrice";
import { isTour, parsePeople, tourTotal, TOURS_MAX_PEOPLE } from "@/lib/tours";
import { linkParticipants, readParticipants } from "@/lib/tourParticipants";
import {
  BONUS_SERVICE_CODE,
  friendSubscriptionPrice,
  referrerRewardFor,
} from "@/lib/referralTerms";
import { pickChannel } from "@/lib/channels";
import { LOCATION_REQUIRED, recordLocation, rowLocation, type SchoolLocation } from "@/lib/locations";
import { droneColumns, readDrone } from "@/lib/drone";
import {
  claimBooking,
  linkBookingResult,
  releaseBooking,
  type BookingClaimState,
} from "@/lib/bookingClaim";

// Server actions кабинета инструктора. Общий принцип безопасности:
// instructor_id / sold_by / created_by берутся из СЕССИИ на сервере (user.id),
// а не из формы — подделать чужой id нельзя. Прямые денежные записи через
// пользовательский JWT закрыты RLS; на сервере разрешены только явные поля.

export interface ActionState {
  error: string | null;
}

// Скидка по агентской реф-ссылке и правила награды агента живут в
// lib/agentReward: их должны одинаково понимать и кабинет, и админка.

async function requireStaff(): Promise<AppUser> {
  const user = await getActiveAppUser();
  if (!user || !(user.role === "instructor" || isAdminLike(user.role))) {
    redirect("/login?next=/instructor");
  }
  return user;
}

// Часть экранов кабинета один в один переиспользуют механик и СММщик: свои
// расходы, настройки профиля и смена с фотофиксацией — её с 21.08.2026
// открывает любой сотрудник.
// Отдельная проверка (а не «пустить их в requireStaff») намеренно: денежные
// действия — запись клиента, продажа абонемента, списание минут, правка
// сессии — остаются за инструктором и проверяются через requireStaff.
//
// ⚠️ Хозяев админки проверяем через isAdminLike, а НЕ строкой 'admin' в списке.
// Пока здесь был литерал, роль dev (0044) в него не попадала, и любое фоновое
// действие уносило David'а с экрана: подсказка по телефону в «Записать
// клиента» дёргает lookupClientByPhoneAction, тот делал redirect на /login,
// а залогиненного логин тут же отправлял в его кабинет. Снаружи — «вставил
// номер, и страница сама перезагрузилась, потеряв заполненное». Ровно тот же
// баг ловили 14.08.2026 на СММщике: список ролей перечисляют в одном месте,
// а забывают в другом.
const FIELD_ROLES: AppRole[] = ["instructor", "mechanic", "smm"];

async function requireFieldStaff(): Promise<AppUser> {
  const user = await getActiveAppUser();
  if (!user || !(isAdminLike(user.role) || FIELD_ROLES.includes(user.role))) {
    redirect("/login?next=/instructor");
  }
  return user;
}

// Тот же экран лежит по нескольким адресам (/instructor/…, /mechanic/…,
// /smm/…) — revalidatePath должен указывать на кабинет того, кто нажал кнопку,
// иначе человек увидит старые данные.
function cabinetBase(user: AppUser): string {
  if (user.role === "mechanic") return "/mechanic";
  if (user.role === "smm") return "/smm";
  return "/instructor";
}

// Найти клиента по телефону (гибкое сравнение цифр) или создать нового.
// Телефоны в заявках с сайта лежат «как ввёл гость», поэтому сравниваем в JS.
// Клиентов у школы сотни, не миллионы — выборка дешёвая; если база вырастет,
// на этапе 4 добавим нормализованную колонку и индекс.
async function findOrCreateClient(
  supabase: Awaited<ReturnType<typeof createClient>>,
  user: AppUser,
  input: {
    name: string;
    phone: string;
    source: "site" | "offline";
    city?: string | null;
    telegram?: string | null;
    // agent — агентская ссылка; member — клиент, член клуба (0063).
    referrer?: { type: "agent" | "member"; id: string } | null;
  },
): Promise<
  | { id: string; existingName?: string; created?: true }
  | { error: string }
> {
  const { rows: existing, error: selError } = await loadAllClients<{
    id: string;
    name: string | null;
    phone: string | null;
    telegram_username: string | null;
    city: string | null;
  }>(supabase, "id, name, phone, telegram_username, city", { onlyWithPhone: true });
  if (selError) return { error: `Не удалось найти клиента: ${selError}` };

  // Телефон уже есть в базе → это тот же человек, вторую карточку не заводим.
  // Введённое имя при этом НЕ перезаписывает старое — сообщаем вызвавшему,
  // на кого реально легла запись (иначе кажется, что клиент «потерялся»).
  const match = (existing ?? []).find((c) => phonesMatch(c.phone, input.phone));
  if (match) {
    // Ник в телеге дописываем, только если его ещё нет: у постоянного клиента
    // в карточке может стоять выверенный контакт, и затирать его случайной
    // опечаткой из сегодняшней формы нельзя.
    //
    // Пишем service_role-клиентом (0031). Update-политики на clients у
    // инструктора нет и не было: этот дописанный ник МОЛЧА не сохранялся —
    // RLS отбрасывал update без единой ошибки (0 строк = успех). Заодно это
    // позволило снять clients_insert_instructor: набор колонок задаёт код.
    // Город — та же история: у постоянного клиента он уже выверен, но если
    // поле пустое, а в форме город указали (теперь он обязателен), дописываем.
    const patch: Record<string, string> = {};
    if (input.telegram && !match.telegram_username) {
      patch.telegram_username = input.telegram;
    }
    if (input.city && !match.city) patch.city = input.city;
    if (Object.keys(patch).length > 0) {
      await createAdminClient().from("clients").update(patch).eq("id", match.id);
    }
    return { id: match.id, existingName: match.name ?? undefined };
  }

  const { data: created, error: insError } = await createAdminClient()
    .from("clients")
    .insert({
      name: input.name,
      phone: phoneDigits(input.phone) || input.phone,
      city: input.city || null,
      telegram_username: input.telegram || null,
      source: input.referrer?.type ?? input.source,
      referrer_type: input.referrer?.type ?? null,
      referrer_id: input.referrer?.id ?? null,
      created_by: user.id,
    })
    .select("id")
    .single();
  if (insError || !created) {
    return { error: `Не удалось создать клиента: ${insError?.message ?? "?"}` };
  }
  // created — карточка заведена ЭТОЙ записью. По нему решается «новый ли
  // клиент» для бонусов реферальной ссылки (lib/referrals).
  return { id: created.id, created: true };
}

// ── Записи (подтверждённые админом заявки) ───────────────────────────────────
// «Принять»: запись закрепляется за мной. Условия .is("accepted_by", null) и
// .eq("status", "confirmed") защищают от гонки — если двое нажали одновременно,
// база возьмёт только первого, у второго update просто не найдёт строку.
//
// Пишем service_role-клиентом (миграция 0030). Политика bookings_update_staff
// разрешала инструктору update ЛЮБОЙ колонки ЛЮБОЙ заявки — RLS не умеет
// ограничивать набор колонок, поэтому запросом мимо интерфейса можно было
// переписать телефон, способ оплаты или статус чужой заявки. Что именно
// меняется, решает теперь этот код; условия .eq/.is остались на месте и
// по-прежнему держат гонку.
export async function acceptBookingAction(formData: FormData) {
  const user = await requireStaff();
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  let accept = createAdminClient()
    .from("bookings")
    .update({ accepted_by: user.id, accepted_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "confirmed")
    .is("accepted_by", null);
  // Инструктор с точкой принимает только заявки своей точки (0079): список
  // и так её, а запрос мимо интерфейса не должен увести заявку другой точки.
  if (user.location) accept = accept.eq("location", user.location);
  const { error } = await accept;
  failIfError(error, "не удалось принять заявку");

  // Перерисовать счётчики (кнопка «Записи», бейдж в шапке) везде.
  revalidatePath("/", "layout");
}

// «Отказаться»: вернуть запись в общий пул (только свою — .eq("accepted_by")).
export async function declineBookingAction(formData: FormData) {
  const user = await requireStaff();
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const { error } = await createAdminClient()
    .from("bookings")
    .update({ accepted_by: null, accepted_at: null })
    .eq("id", id)
    .eq("accepted_by", user.id);
  failIfError(error, "не удалось отказаться от заявки");

  revalidatePath("/", "layout");
}

// «Клиент учтён в другом занятии» (0038): вторая заявка парного занятия.
//
// Мама записывает себя и дочку двумя заявками, а катаются они по одному
// парному обучению за 3,5 млн — сессия одна. Раньше вторую заявку инструктор
// закрыть не мог вообще: у него есть только «Записать клиента», а записать
// второй раз — это второй чек в выручке и вторые 15%. Заявка висела в ленте,
// пока админ не отменял её руками, и человек, который реально катался,
// оставался в CRM отказом. Теперь она закрывается ссылкой на то же занятие.
//
// Деньги не меняются: выручка живёт на сессии, а сессия остаётся одна.
export async function coverBookingAction(formData: FormData) {
  const user = await requireStaff();
  const id = String(formData.get("id") ?? "");
  const sessionId = String(formData.get("sessionId") ?? "");
  if (!id || !sessionId) return;

  // Через service_role, как и остальные записи инструктора (0030): решает, что
  // именно меняется, этот код, а не RLS.
  const admin = createAdminClient();

  // Занятие берём из базы, а не со слов формы: id в разметке подменяется.
  const { data: session } = await admin
    .from("sessions")
    .select("id, client_id, location")
    .eq("id", sessionId)
    .maybeSingle();
  if (!session) return;
  // Инструктор с точкой работает в своей точке (0079): и заявка, и занятие её.
  if (user.location && session.location !== user.location) return;

  // Закрыть так можно только живую подтверждённую заявку. Условие на статус
  // заодно держит гонку: заявку, которую в этот момент оформляют через
  // «Записать клиента», перехватить уже не выйдет.
  let cover = admin
    .from("bookings")
    .update({
      status: "done",
      pinned: false,
      session_id: session.id,
      client_id: session.client_id,
    })
    .eq("id", id)
    .eq("status", "confirmed");
  if (user.location) cover = cover.eq("location", user.location);
  const { error } = await cover;
  // Тихо «закрывать» заявку без связи нельзя: получится ровно та дыра, ради
  // которой всё и затевалось.
  if (error) {
    console.error("[instructor] cover booking error:", error.message);
    return;
  }

  revalidatePath("/", "layout");
}

// ── «Записать клиента» ────────────────────────────────────────────────────────
export async function recordClientAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireStaff();
  const supabase = await createClient();

  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const city = String(formData.get("city") ?? "").trim();
  const serviceId = String(formData.get("serviceId") ?? "");
  // Дату занятия инструктор выбирает сам, но только в пределах недели в обе
  // стороны (пачка №10, п.2): «забыл оформить вчерашнего» и «клиент заплатил
  // сегодня, катается завтра» он закрывает сам, а промахнуться мимо месяца —
  // увезти занятие в чужую ЗП и чужую статистику — не может. Дальше по времени
  // по-прежнему оформляет админ. min/max в форме — подсказка, правило здесь.
  const checkedDate = checkRecordDate(String(formData.get("date") ?? ""));
  if ("error" in checkedDate) return { error: checkedDate.error };
  const date = checkedDate.date;
  const bookingId = String(formData.get("bookingId") ?? "") || null;
  // Формат оплаты обязателен (пак A, пункт 6). Проверяем и на сервере, а не
  // только через required в разметке: required обходится, а дыра в отчёте
  // «чем платят» потом не восстанавливается.
  const paymentMethodId = String(formData.get("paymentMethodId") ?? "").trim();

  if (!name || !phone || !serviceId) {
    return { error: "Заполните имя, телефон и услугу." };
  }
  // Точка занятия: у инструктора его собственная, админ в чужом кабинете
  // выбирает в форме (0077).
  const location = recordLocation(user.location, formData.get("location"));
  if (!location) return { error: LOCATION_REQUIRED };

  const { data: service } = await supabase
    .from("services")
    .select("id, name, price, category, code")
    .eq("id", serviceId)
    .maybeSingle();
  if (!service) return { error: "Услуга не найдена." };
  // Абонемент сессией не оформить: без своей формы клиент не получит минуты,
  // членство и отметку оплаты. Дубль-защита к фильтру списка на странице.
  if (service.category === "subscription") {
    return { error: "Абонемент оформляется через «Продажу абонемента»." };
  }
  // «Бонусные минуты» (0063) — трата минут за приглашённых друзей. Чека нет,
  // поэтому ни оплата, ни город с каналом тут не спрашиваются: клиент уже
  // наш, а откуда он пришёл, записано в его первом занятии.
  const isBonus = service.code === BONUS_SERVICE_CODE;

  // Город и канал записи обязательны (пачка №20): required в разметке —
  // подсказка, правило здесь. Без них не видно, откуда к нам едут люди.
  if (!city && !isBonus) {
    return { error: "Укажите город клиента." };
  }
  const channel = pickChannel(formData.get("channel"), formData.get("channelOther"));
  if (!channel && !isBonus) {
    return { error: "Укажите канал записи." };
  }
  // Длину номера проверяем и на сервере: в разметке она подсказка, здесь —
  // правило. Кривой номер = потерянный клиент, чинить его потом некому.
  if (!isValidPhone(phone)) {
    return { error: PHONE_ERROR };
  }
  if (!paymentMethodId && !isBonus) {
    return { error: "Укажите формат оплаты." };
  }

  // Реф-код берём из ЗАЯВКИ на сервере (не из формы — там его можно подменить).
  let refCode: string | null = null;
  // Прежнее состояние заявки — чтобы вернуть его, если после захвата занятие
  // не запишется (см. lib/bookingClaim).
  let bookingBefore: BookingClaimState | null = null;
  if (bookingId) {
    const { data: booking } = await supabase
      .from("bookings")
      .select("id, status, client_id, payment_method_id, location, ref_code, services(category)")
      .eq("id", bookingId)
      .maybeSingle();
    if (!booking) return { error: "Заявка не найдена." };
    // Уже оформленную заявку вторично не проводим: повторный сабмит (кнопка
    // «Назад», зависшая вкладка) записывал второе занятие и вторую награду
    // агенту — чек задваивался в выручке и в ЗП. Это ранняя проверка «по-
    // хорошему»: настоящая защита от двух устройств сразу — захват ниже.
    if (booking.status === "done") {
      return { error: "Эта заявка уже оформлена — занятие записано." };
    }
    bookingBefore = {
      status: booking.status as string,
      client_id: (booking.client_id as string | null) ?? null,
      payment_method_id: (booking.payment_method_id as string | null) ?? null,
      location: booking.location as SchoolLocation,
    };
    // Заявку на абонемент сессией не проводим: список услуг здесь без
    // абонемента, и она молча падала бы на базовое обучение, а абонемент не
    // создавался (пачка №5, п.11). Отправляем на «Продать абонемент».
    if ((booking.services as unknown as { category?: string } | null)?.category === "subscription") {
      return { error: "Это заявка на абонемент — оформите её через «Продать абонемент»." };
    }
    refCode = booking.ref_code ?? null;
  }

  // Съёмка с дрона (0082, lib/drone): только Фукуок, сумма по ставке на дату.
  // Проверяем до клиента и заявки, чтобы отказ не оставил сирот.
  const droneInput = readDrone(formData);
  const drone = droneInput
    ? droneColumns(droneInput, { location, date })
    : { drone_fee: null, drone_payment_method_id: null };
  if ("error" in drone) return { error: drone.error };

  if (isBonus) {
    // Бонусные минуты пишет функция базы, как списание с абонемента:
    // съёмку у такой сессии отмечают потом в «Сессиях».
    if (drone.drone_fee !== null) {
      return { error: "У бонусных минут съёмку с дрона отметьте потом в «Сессиях»." };
    }
    return recordBonusMinutes(user, formData, {
      name,
      phone,
      date,
      bookingId,
      bookingBefore,
      location,
    });
  }

  // Экскурсия или сафари (lib/tours): сколько человек и кто ещё ехал. Цену
  // считает сервер: по прайсу с человека, взрослая экскурсия от двух — по 3 млн.
  const isTourService = isTour(service.category as string | null);
  const people = isTourService ? parsePeople(formData.get("people")) : 1;
  if (people === null) {
    return { error: `Сколько человек — целое число от 1 до ${TOURS_MAX_PEOPLE}.` };
  }
  const participants = isTourService ? readParticipants(formData) : { rows: [] };
  if ("error" in participants) return participants;

  // Резолвим реф-код → агент. Реф-коды и награды для членов клуба в текущей
  // модели не реализованы.
  // commission_fixed из карточки агента больше не читаем: с 16.08.2026 размер
  // награды зависит от услуги (lib/agentTerms). А с 17.08.2026 — ещё и от
  // тарифа агента (agents.terms_plan, 0046): у одного партнёра свои условия.
  let agent: { id: string; plan: AgentPlan } | null = null;
  if (refCode) {
    const { data } = await supabase
      .from("agents")
      .select("id, terms_plan")
      .eq("ref_code", refCode)
      .eq("active", true)
      .maybeSingle();
    agent = data
      ? { id: data.id as string, plan: asAgentPlan(data.terms_plan) }
      : null;
  }
  // Тариф нужен и там, где агента нет: функции условий требуют его всегда, а
  // без агента они всё равно возвращают ноль.
  const plan = agent?.plan ?? DEFAULT_AGENT_PLAN;
  // Не агент — может, член клуба пригласил друга (0063). Вместе коды не живут:
  // у заявки один ref_code, и агент при совпадении главнее.
  const memberReferrerId = agent ? null : await memberReferrerFor(createAdminClient(), refCode);

  const clientResult = await findOrCreateClient(supabase, user, {
    name,
    phone,
    city,
    telegram: normalizeTelegram(formData.get("telegramUsername") as string),
    source: bookingId ? "site" : "offline",
    referrer: agent
      ? { type: "agent", id: agent.id }
      : memberReferrerId
        ? { type: "member", id: memberReferrerId }
        : null,
  });
  if ("error" in clientResult) return { error: clientResult.error };
  const clientId = clientResult.id;

  // Друг члена клуба по ссылке, и это его первая покупка (карточка заведена
  // этой записью): рефу минуты по услуге (lib/referralTerms, 09.10.2026).
  // Другу на занятия больше ничего не положено — скидка только на абонемент.
  const friendReward =
    memberReferrerId && clientResult.created === true
      ? referrerRewardFor(service.code as string | null, service.category as string | null)
      : 0;
  const sessionNote = String(formData.get("note") ?? "").trim() || null;

  // Заработал ли агент на этом занятии: только первое базовое обучение
  // клиента (в т.ч. парное). Личный код инструктора скидки и награды не даёт —
  // поэтому смотрим на распознанного агента, а не на сам факт ref_code.
  // Одно решение на троих: скидка клиенту, комиссия на сессии, награда агенту.
  //
  // Считаем service-role клиентом, а не своим: RLS (sessions_select_instructor)
  // отдаёт инструктору ТОЛЬКО его сессии. Значит базовое обучение, которое тот
  // же клиент прошёл у напарника, для него невидимо — и проверка «первый раз?»
  // отвечала «да». Итог: агенту вторые 300 000 ₫ и клиенту вторая скидка за то
  // же самое. Наружу из проверки уходит только «да/нет», чужих сумм не видно.
  const rewarded = await agentRewardApplies(createAdminClient(), {
    hasAgent: Boolean(agent),
    serviceCode: service.code as string | null,
    clientId,
    plan,
  });

  const price = isTourService
    ? tourTotal(service.code as string | null, Number(service.price ?? 0), people)
    : Number(service.price ?? 0);
  const amount = applyRefDiscount(price, service.code as string | null, rewarded, plan);
  // Сколько школа платит агенту за такую запись: на стандартном тарифе
  // 200 000 ₫ за базовое и 300 000 ₫ за парное, на процентном — доля от чека
  // (lib/agentTerms). Поэтому считаем ПОСЛЕ суммы: 20% берутся с того, что
  // гость реально заплатил, то есть уже со снятой скидкой.
  const commission = rewarded
    ? agentCommissionFor(service.code as string | null, amount, plan)
    : 0;
  const discounted = rewarded;
  const discount = price - amount; // сколько сняли — проговорим на экране «Готово»

  // Заявку занимаем ДО записи занятия: пометка «выполнена» ставится одним
  // запросом с условием «если ещё не выполнена», поэтому из двух одновременных
  // оформлений (админ и инструктор с разных устройств) проходит ровно одно.
  // См. lib/bookingClaim — там же почему прежней проверки статуса мало.
  if (bookingId && bookingBefore) {
    const claim = await claimBooking(createAdminClient(), bookingId, {
      client_id: clientId,
      payment_method_id: paymentMethodId,
      location,
    });
    if (claim.error) return { error: `Не удалось записать: ${claim.error}` };
    if (!claim.claimed) {
      return { error: "Эта заявка уже оформлена — занятие записано." };
    }
  }

  // Комиссию агента фиксируем на сессии: с неё начинается вся остальная
  // арифметика занятия — 35% Marina, 15% инструкторам и 2% CRM считаются с чека
  // МИНУС эта комиссия. См. миграцию 0021 и lib/finance.
  const { data: session, error: sessionError } = await createAdminClient()
    .from("sessions")
    .insert({
      client_id: clientId,
      service_id: service.id,
      instructor_id: user.id,
      date,
      amount,
      agent_commission: commission,
      payment_method_id: paymentMethodId,
      // Как человек записался на это занятие (0034): заявки у записи с пляжа
      // нет, и канал терялся бы совсем.
      channel,
      // Число людей — только у тура (0066); у занятий default 1.
      ...(isTourService ? { people } : {}),
      note: sessionNote,
      created_by: user.id,
      location,
      ...drone,
    })
    .select("id")
    .single();
  if (sessionError) {
    // Занятие не записалось — заявка не должна остаться «выполненной».
    if (bookingId && bookingBefore) {
      await releaseBooking(createAdminClient(), bookingId, bookingBefore);
    }
    return { error: `Не удалось записать: ${sessionError.message}` };
  }

  // Заявка теперь знает своё занятие (0038): в ленте админа видно «Занятие:
  // услуга, дата, сумма», а закрытые «в никуда» заявки не теряются.
  if (bookingId && session) {
    await linkBookingResult(createAdminClient(), bookingId, { session_id: session.id as string });
  }

  // Остальные участники тура — по телефону: есть в базе — берём, нет — заводим.
  if (isTourService && session && participants.rows.length > 0) {
    const ids: string[] = [];
    for (const p of participants.rows) {
      const res = await findOrCreateClient(supabase, user, {
        name: p.name,
        phone: p.phone,
        source: "offline",
      });
      if ("error" in res) console.error("[instructor] tour participant:", res.error);
      else ids.push(res.id);
    }
    await linkParticipants(createAdminClient(), session.id as string, clientId, ids);
  }

  // Награда агенту — за первое базовое обучение приведённого клиента. Занятие
  // проведено и оплачено прямо сейчас — это и есть подтверждение, поэтому
  // пишем сразу `confirmed` (иначе награда зависала бы pending, клиент везде
  // «оплатил», а в расчёте месяца агенту 0). Размер зависит от услуги
  // (lib/agentTerms) и от чека не зависит.
  //
  // Пишем service_role-клиентом (0030): политика rewards_insert_instructor
  // проверяла только роль, поэтому инструктор мог выписать любому агенту
  // награду любого размера запросом мимо интерфейса. Размер берём из таблицы
  // условий по коду услуги, а не из формы.
  if (rewarded) {
    const { error: rewardError } = await createAdminClient()
      .from("referral_rewards")
      .insert({
        referrer_type: "agent",
        referrer_id: agent!.id,
        client_id: clientId,
        reward_type: "money",
        amount: commission,
        status: "confirmed",
        confirmed_at: new Date().toISOString(),
      });
    if (rewardError) {
      // Сессия уже записана — не роняем оформление, но проговариваем проблему.
      console.error("[instructor] reward insert error:", rewardError.message);
    }
  }

  // Друг члена клуба оплатил первое занятие — пригласившему бонусные минуты.
  if (memberReferrerId && friendReward > 0) {
    await grantReferralReward(createAdminClient(), {
      referrerId: memberReferrerId,
      clientId,
      minutes: friendReward,
      paid: true,
    });
  }

  // Заявка уже закрыта захватом выше — там же ей проставлены клиент и способ
  // оплаты, которым он расплатился (админу видно прямо в ленте заявок).

  // Сбрасываем кэш страниц перед уходом на экран «Готово» (пачка №6, п.3).
  // Без этого инструктор, вернувшийся со страницы «Готово» назад к «Записям»,
  // видел сохранённую браузером копию списка — заявка, которую он только что
  // закрыл, оставалась в ленте до ручного обновления. На телефоне это заметнее
  // всего: там кнопкой «назад» пользуются постоянно.
  revalidatePath("/", "layout");

  const params = new URLSearchParams({
    type: "session",
    name,
    amount: String(amount),
    service: service.name,
  });
  // Не флаг, а сумма: скидка теперь разная у базового и парного занятия, и
  // «со скидкой» без числа инструктору ничего не говорит.
  if (discounted && discount > 0) params.set("discount", String(discount));
  if (friendReward > 0) params.set("refReward", String(friendReward));
  // Записали не сегодняшним числом — проговариваем это на экране «Готово»:
  // промах в дате иначе всплывёт только в конце месяца, в чужой ЗП.
  if (date !== vnToday()) params.set("date", date);
  if (clientResult.existingName) params.set("existing", clientResult.existingName);
  redirect(`/instructor/done?${params.toString()}`);
}

// ── Бонусные минуты (0063) ───────────────────────────────────────────────────
// Та же «Записать клиента», но услуга — «Бонусные минуты»: клиент катается за
// минуты, заработанные приглашёнными друзьями. Чека нет (сумма 0), остаток
// проверяет и списывает функция базы под блокировкой — как с абонемента.
// Клиента здесь НЕ заводим: у человека не из базы бонусных минут нет.
async function recordBonusMinutes(
  user: AppUser,
  formData: FormData,
  ctx: {
    name: string;
    phone: string;
    date: string;
    bookingId: string | null;
    bookingBefore: BookingClaimState | null;
    location: SchoolLocation;
  },
): Promise<ActionState> {
  const minutes = Number(formData.get("bonusMinutes"));
  if (!Number.isSafeInteger(minutes) || minutes <= 0) {
    return { error: "Укажите, сколько бонусных минут списать, — целое число больше нуля." };
  }

  const admin = createAdminClient();
  const { rows, error: selError } = await loadAllClients<{
    id: string;
    name: string | null;
    phone: string | null;
  }>(admin, "id, name, phone", { onlyWithPhone: true });
  if (selError) return { error: `Не удалось найти клиента: ${selError}` };
  const client = rows.find((c) => phonesMatch(c.phone, ctx.phone));
  if (!client) {
    return { error: "Клиента с таким телефоном нет в базе — бонусных минут у него нет." };
  }

  // Заявку (например, бронь из кабинета в Telegram) занимаем до списания —
  // та же защита от двух устройств, что у обычной записи.
  if (ctx.bookingId && ctx.bookingBefore) {
    const claim = await claimBooking(admin, ctx.bookingId, {
      client_id: client.id,
      payment_method_id: null,
      location: ctx.location,
    });
    if (claim.error) return { error: `Не удалось записать: ${claim.error}` };
    if (!claim.claimed) return { error: "Эта заявка уже оформлена — занятие записано." };
  }

  const result = await writeOffBonusMinutes(admin, {
    clientId: client.id,
    minutes,
    date: ctx.date,
    instructorId: user.id,
    actorId: user.id,
    note: String(formData.get("note") ?? "").trim() || null,
    location: ctx.location,
  });
  if (result.error !== null) {
    if (ctx.bookingId && ctx.bookingBefore) {
      await releaseBooking(admin, ctx.bookingId, ctx.bookingBefore);
    }
    return { error: result.error };
  }
  if (ctx.bookingId) {
    await linkBookingResult(admin, ctx.bookingId, { session_id: result.sessionId });
  }

  revalidatePath("/", "layout");
  const params = new URLSearchParams({
    type: "bonus",
    name: client.name ?? ctx.name,
    minutes: String(minutes),
    left: String(result.left),
  });
  redirect(`/instructor/done?${params.toString()}`);
}

// ── Продажа абонемента ────────────────────────────────────────────────────────
export async function sellSubscriptionAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireStaff();
  const supabase = await createClient();

  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  // «Кто взял деньги» (пачка №10, п.5). Оплату отмечаем ТОЛЬКО когда их принял
  // сам инструктор: paid_at идёт в выручку месяца и в котёл 15%, и ставить его
  // со слов клиента нельзя. «Принял админ» и «непонятно» вместо этого оставляют
  // заявление — админ его подтвердит кнопкой «Отметить оплату» (см. 0032).
  // Старое поле paid поддерживаем на случай вкладки, открытой до этой правки.
  const paymentChoice = String(formData.get("payment") ?? "").trim();
  const claim = isPaymentClaim(paymentChoice) ? paymentChoice : null;
  const paid = paymentChoice ? paymentChoice === "me" : formData.get("paid") === "on";
  // Пришли из заявки на абонемент — закроем её после продажи (пачка №5, п.11).
  const bookingId = String(formData.get("bookingId") ?? "") || null;
  // Чем заплатили. Обязателен ровно тогда, когда деньги получены: продажа
  // «оплатит позже» способа оплаты ещё не имеет. Проверяем на сервере — в
  // разметке required обходится, а дыру в отчёте потом не залатать.
  const paymentMethodId =
    String(formData.get("paymentMethodId") ?? "").trim() || null;

  if (!name || !phone) return { error: "Заполните имя и телефон." };
  if (paid && !paymentMethodId) return { error: "Укажите формат оплаты." };
  // Точка продажи: к ней относятся деньги абонемента (0077).
  const location = recordLocation(user.location, formData.get("location"));
  if (!location) return { error: LOCATION_REQUIRED };

  // Своя цена — только у начальника и David (решение от 06.10.2026): начальник
  // иногда отдаёт абонемент за 5 млн. У инструктора поля нет, и пришедшее
  // запросом мимо интерфейса не читаем — цену ему по-прежнему ставит база.
  let price: number | null = null;
  if (isAdminLike(user.role)) {
    const priceRaw = String(formData.get("price") ?? "").trim();
    if (priceRaw) {
      price = parseVnd(priceRaw);
      if (price === null || price <= 0) {
        return { error: "Цена — число в донгах, например 5 000 000." };
      }
    }
  }

  // Дата продажи (пачка №25, п.3). Раньше абонемент всегда писался «сейчас», и
  // вчерашняя продажа уезжала не в тот день — а от даты оплаты зависят выручка
  // месяца и котёл 15%. Коридор тот же, что у занятий: ±7 дней (lib/recordDate),
  // дальше — через админа. Пустое поле = сегодня (старая вкладка).
  const checkedSold = checkRecordDate(String(formData.get("date") ?? ""));
  if ("error" in checkedSold) return { error: checkedSold.error };
  const soldAt = new Date(`${checkedSold.date}T00:00:00Z`).toISOString();

  // Уже оформленную заявку вторично не проводим — та же защита, что в
  // recordClientAction, только там её поставили, а здесь забыли. Повторный
  // сабмит (кнопка «Назад», зависшая вкладка со старым ?booking=id) создавал
  // ВТОРОЙ абонемент на 6 млн: он задваивался и в выручке, и в котле 15%,
  // а у клиента появлялись лишние 300 минут.
  // Настоящая защита от двух устройств сразу — захват заявки ниже.
  let bookingBefore: BookingClaimState | null = null;
  // Реф-код — из заявки на сервере, как у записи занятия (0063).
  let refCode: string | null = null;
  if (bookingId) {
    const { data: booking } = await supabase
      .from("bookings")
      .select("status, client_id, payment_method_id, location, ref_code")
      .eq("id", bookingId)
      .maybeSingle();
    if (!booking) return { error: "Заявка не найдена." };
    if (booking.status === "done") {
      return { error: "Эта заявка уже оформлена — абонемент продан." };
    }
    bookingBefore = {
      status: booking.status as string,
      client_id: (booking.client_id as string | null) ?? null,
      payment_method_id: (booking.payment_method_id as string | null) ?? null,
      location: booking.location as SchoolLocation,
    };
    refCode = (booking.ref_code as string | null) ?? null;
  }
  // Ссылка агента (0072): скидка и награда по его тарифу — у «Варианта 1»
  // абонемент в условиях есть. Иначе, может быть, новый друг члена клуба:
  // ему −1 млн, пригласившему +30 бонусных минут (lib/referralTerms).
  // У заявки один ref_code, и агент при совпадении главнее.
  const agent = await activeAgentByCode(createAdminClient(), refCode);
  const memberReferrerId = agent ? null : await memberReferrerFor(createAdminClient(), refCode);

  const clientResult = await findOrCreateClient(supabase, user, {
    name,
    phone,
    telegram: normalizeTelegram(formData.get("telegramUsername") as string),
    source: bookingId ? "site" : "offline",
    referrer: agent
      ? { type: "agent", id: agent.id }
      : memberReferrerId
        ? { type: "member", id: memberReferrerId }
        : null,
  });
  if ("error" in clientResult) return { error: clientResult.error };
  const clientId = clientResult.id;

  // total_minutes (300) задан default'ом в схеме. Цену без ручной правки босса
  // ставит членство: 6 млн, члену клуба 5 млн (lib/subscriptionPrice).
  // Клиента нашли по телефону выше — так член клуба узнаётся и у инструктора.
  //
  // Новый друг по ссылке члена клуба, абонемент — его первая покупка: −1 млн
  // (условия 09.10.2026). Своя цена босса — уже окончательная, её не трогаем.
  const friendFirstBuy = Boolean(memberReferrerId) && clientResult.created === true;
  const basePrice = subscriptionPriceFor(await isClubMember(createAdminClient(), clientId));
  // Считаем ДО вставки абонемента: «новый ли клиент» смотрит на прошлые покупки.
  const deal = await agentSubscriptionDeal(createAdminClient(), {
    agent,
    clientId,
    listPrice: basePrice,
    customPrice: price,
  });
  const finalPrice = agent
    ? deal.price
    : (price ?? (friendFirstBuy ? friendSubscriptionPrice(basePrice) : basePrice));
  // Минуты живут 6 месяцев с продажи (SUBSCRIPTION_MONTHS). paid_at пишем только при полученной
  // оплате — от него зависит комиссия инструктора (см. 0002).
  //
  // Тоже service_role (0030). Политика subscriptions_insert_instructor
  // проверяла только «sold_by — это я», а цену, минуты и отметку оплаты в
  // новой строке не ограничивала: запросом мимо интерфейса инструктор мог
  // завести себе оплаченный абонемент на любую сумму — и накачать этим общий
  // котёл 15%. Здесь минуты ставит база (default), цену — сервер (правило
  // членства или цена от босса), а sold_by берётся из сессии, а не из формы.
  const admin = createAdminClient();

  // Заявку занимаем ДО создания абонемента — одним запросом с условием «если
  // ещё не выполнена» (см. lib/bookingClaim). Иначе два одновременных
  // оформления заводят клиенту два абонемента по 6 млн: задвоенная выручка,
  // задвоенный котёл 15% и лишние 300 минут.
  if (bookingId && bookingBefore) {
    const claim = await claimBooking(admin, bookingId, {
      client_id: clientId,
      payment_method_id: paymentMethodId,
      location,
    });
    if (claim.error) return { error: `Не удалось создать абонемент: ${claim.error}` };
    if (!claim.claimed) {
      return { error: "Эта заявка уже оформлена — абонемент продан." };
    }
  }

  const row = {
    client_id: clientId,
    sold_by: user.id,
    price: finalPrice,
    sold_at: soldAt,
    // Минуты живут 6 месяцев ОТ ДАТЫ ПРОДАЖИ — в том числе вчерашней.
    expires_at: subscriptionExpiry(new Date(soldAt)).toISOString(),
    // Инструктор отмечает оплату, только когда деньги принял сам, — значит
    // платили в день продажи. Отдельного поля «дата оплаты» ему не даём: оно
    // нужно для случая «купил в июле, заплатил в августе», а такие разбирает
    // админ (см. форму в /admin/subscriptions).
    paid_at: paid ? soldAt : null,
    payment_method_id: paymentMethodId,
    agent_commission: deal.commission,
    agent_base_cut: deal.baseCut,
    location,
    // Кто именно оставил заявление — видно админу: спрашивать «а кто это
    // написал» через неделю бессмысленно.
    payment_claim: claim,
    payment_claim_note: claim
      ? String(formData.get("paymentClaimNote") ?? "").trim() || null
      : null,
    payment_claim_by: claim ? user.id : null,
    payment_claim_at: claim ? new Date().toISOString() : null,
  };
  // Способ оплаты (0025) и заявление об оплате (0032) в боевой базе есть.
  // Повтор вставки без них убран 16.08.2026: он терял и способ оплаты, и само
  // заявление «оплату принял админ» — то есть ровно то, ради чего инструктор
  // заполнял форму, и молча.
  const { data: sub, error: subError } = await admin
    .from("subscriptions")
    .insert(row)
    .select("id")
    .single();
  if (subError) {
    // Абонемент не создался — заявка не должна остаться «выполненной».
    if (bookingId && bookingBefore) await releaseBooking(admin, bookingId, bookingBefore);
    return { error: `Не удалось создать абонемент: ${subError.message}` };
  }

  // Заявка уже закрыта захватом выше — там же ей проставлены клиент и способ
  // оплаты, чтобы админ видел его прямо в ленте, а не выбирал заново руками.
  // Заявку на абонемент закрывает продажа, а не занятие (0038): без этой ссылки
  // она выглядела бы «выполненной, но без занятия».
  if (bookingId && sub) {
    await linkBookingResult(admin, bookingId, { subscription_id: sub.id as string });
  }

  // Пригласившему +30 бонусных минут: сразу, если абонемент оплачен, иначе
  // награда ждёт «Отметить оплату» у админа.
  if (memberReferrerId && friendFirstBuy) {
    await grantReferralReward(admin, {
      referrerId: memberReferrerId,
      clientId,
      minutes: referrerRewardFor(null, "subscription"),
      paid,
    });
  }
  // Агенту — сразу, если оплачен, иначе награда ждёт «Отметить оплату».
  if (agent && deal.rewarded) {
    await grantAgentSubscriptionReward(admin, {
      agentId: agent.id,
      clientId,
      commission: deal.commission,
      paidAt: paid ? soldAt : null,
    });
  }

  // Покупка абонемента принимает клиента в клуб — то же правило, что у
  // продажи админа. Дата вступления — день продажи, а не «сейчас»: инструктор
  // оформляет и вчерашние продажи (±7 дней).
  await ensureMembership(admin, clientId, soldAt);

  revalidatePath("/", "layout"); // см. комментарий в recordClientAction

  const params = new URLSearchParams({ type: "subscription", name });
  if (memberReferrerId && friendFirstBuy && price === null) {
    params.set("friendDiscount", String(basePrice - finalPrice));
  }
  if (deal.rewarded && price === null && basePrice > finalPrice) {
    params.set("discount", String(basePrice - finalPrice));
  }
  if (paid) params.set("paid", "1");
  if (claim) params.set("claim", claim);
  if (clientResult.existingName) params.set("existing", clientResult.existingName);
  redirect(`/instructor/done?${params.toString()}`);
}

// ── Списание минут с абонемента ───────────────────────────────────────────────
export async function writeOffAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireStaff();
  const supabase = await createClient();
  const clientId = String(formData.get("clientId") ?? "");
  const clientName = String(formData.get("clientName") ?? "");
  const duration = Number(formData.get("minutes"));
  const riders = parseRiders(formData.get("riders"));
  const comment = String(formData.get("comment") ?? "").trim();
  if (!clientId || !Number.isSafeInteger(duration) || duration <= 0) {
    return { error: "Укажите целое число минут больше нуля." };
  }
  const minutes = duration * riders;
  // Где катались: абонемент общий, минуты ложатся в занятие этой точки.
  const location = recordLocation(user.location, formData.get("location"));
  if (!location) return { error: LOCATION_REQUIRED };

  // Выбор карточки — RLS-запрос. Проверка срока, остатка и запись происходят
  // вместе внутри RPC; прочитанный здесь статус не считается разрешением.
  const { data: sub, error } = await supabase
    .from("subscriptions")
    .select("id")
    .eq("client_id", clientId)
    .eq("status", "active")
    .order("sold_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { error: "Не удалось прочитать абонемент. Попробуйте ещё раз." };
  if (!sub) return { error: "У клиента нет активного абонемента." };

  const result = await writeOffSubscription(createAdminClient(), {
    subscriptionId: sub.id,
    minutes,
    instructorId: user.id,
    actorId: user.id,
    note: writeOffNote(riders, comment),
    date: vnToday(),
    location,
  });
  if (result.error !== null) return { error: result.error };

  revalidatePath("/", "layout");
  const params = new URLSearchParams({
    type: "writeoff",
    name: clientName,
    minutes: String(minutes),
    left: String(result.left),
  });
  redirect(`/instructor/done?${params.toString()}`);
}

// Продление действующего абонемента клиента на 3 месяца за 1 000 000 ₫ (0062)
// с бонусом +30 минут на тот же абонемент (0068).
// Как у продажи: 15% с продления уходят в общий котёл сменщиков дня оплаты
// (lib/salary). Проверка «не сгорел ли» и сдвиг срока — внутри RPC под
// блокировкой строки; прочитанный здесь статус разрешением не считается.
export async function extendSubscriptionAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireStaff();
  const supabase = await createClient();
  const clientId = String(formData.get("clientId") ?? "");
  const clientName = String(formData.get("clientName") ?? "");
  const paymentMethodId = String(formData.get("paymentMethodId") ?? "").trim();
  if (!clientId) return { error: "Клиент не найден." };
  if (!paymentMethodId) return { error: "Укажите формат оплаты." };
  // Деньги продления относятся к точке, где его продали.
  const location = recordLocation(user.location, formData.get("location"));
  if (!location) return { error: LOCATION_REQUIRED };

  const { data: sub, error } = await supabase
    .from("subscriptions")
    .select("id")
    .eq("client_id", clientId)
    .eq("status", "active")
    .order("sold_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { error: "Не удалось прочитать абонемент. Попробуйте ещё раз." };
  if (!sub) return { error: "У клиента нет действующего абонемента — продлить нечего." };

  const result = await extendSubscription(createAdminClient(), {
    subscriptionId: sub.id,
    paymentMethodId,
    actorId: user.id,
    location,
  });
  if (result.error !== null) return { error: result.error };

  revalidatePath("/", "layout");
  const params = new URLSearchParams({
    type: "extend",
    name: clientName,
    until: vnDay(result.expiresAt),
  });
  redirect(`/instructor/done?${params.toString()}`);
}

// ── Настройки профиля ────────────────────────────────────────────────────────

export async function updateProfileAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireFieldStaff();

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { error: "Имя не может быть пустым." };

  const ageRaw = String(formData.get("age") ?? "").trim();
  const age = ageRaw ? Number(ageRaw) : null;
  if (age !== null && (!Number.isInteger(age) || age < 14 || age > 99)) {
    return { error: "Возраст — целое число от 14 до 99." };
  }

  // Цель вводят как «20 000 000» или «20.000.000» — выкидываем разделители.
  const goalRaw = String(formData.get("monthly_goal") ?? "").replace(/[\s.,]/g, "");
  if (goalRaw && !/^\d+$/.test(goalRaw)) {
    return { error: "Цель по ЗП — число в донгах, например 20 000 000." };
  }
  const monthlyGoal = goalRaw ? Number(goalRaw) : null;

  const patch: Record<string, unknown> = {
    name,
    age,
    monthly_goal: monthlyGoal,
  };

  // На users нет политики «обновить свою строку» (и на бакет avatars нет
  // политик записи) — профиль сознательно меняется только через сервер.
  // Пишем под service_role, но строго в строку залогиненного пользователя.
  const admin = createAdminClient();

  const photo = formData.get("photo");
  if (photo instanceof File && photo.size > 0) {
    const checked = await checkPhoto(photo);
    if (checked.error) return { error: checked.error };
    const ext = checked.ext;

    // Путь стабильный (одна аватарка на пользователя, upsert перезаписывает
    // старую), а ?v= в сохранённом URL сбрасывает кеш браузера и next/image.
    const path = `${user.id}.${ext}`;
    const { error: uploadError } = await admin.storage
      .from("avatars")
      .upload(path, photo, { upsert: true, contentType: photo.type });
    if (uploadError) {
      return { error: `Не удалось загрузить фото: ${uploadError.message}` };
    }

    const { data: pub } = admin.storage.from("avatars").getPublicUrl(path);
    patch.photo_url = `${pub.publicUrl}?v=${Date.now()}`;
  }

  const { error: updateError } = await admin
    .from("users")
    .update(patch)
    .eq("id", user.id);
  if (updateError) return { error: `Не удалось сохранить: ${updateError.message}` };

  // Имя и фото видны на главном экране кабинета и в бейдже шапки.
  revalidatePath("/", "layout");
  redirect(ROLE_HOME[user.role]);
}

// ── Личная реф-ссылка инструктора (пак C) ─────────────────────────────────────
// Код 6 символов без похожих знаков (0/O, 1/l) — диктуют вслух. Крошечный
// генератор дублирует админский (createAgentAction) намеренно, чтобы не тянуть
// серверную зависимость между кабинетами.
const REF_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function randomRefCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += REF_ALPHABET[Math.floor(Math.random() * REF_ALPHABET.length)];
  }
  return code;
}

// Создать личный код инструктору, если его ещё нет. Пишем под service_role
// (у users нет политики «обновить свою строку»), строго в свою строку и только
// когда ref_code пуст (`.is("ref_code", null)` — защита от гонки и повторов).
export async function createMyRefCodeAction() {
  const user = await requireStaff();
  if (user.role !== "instructor") return;

  // `.is("ref_code", null)` — и защита от гонки, и от повторного клика: если код
  // уже есть, update просто не найдёт строку и ничего не перезапишет.
  const admin = createAdminClient();
  for (let attempt = 0; attempt < 5; attempt++) {
    const { error } = await admin
      .from("users")
      .update({ ref_code: randomRefCode() })
      .eq("id", user.id)
      .is("ref_code", null);
    if (!error) break;
    if (error.code !== "23505") break; // не unique-конфликт — повтор не поможет
  }
  revalidatePath("/instructor/record");
}

// Допуск клиента к выездам (экскурсия/сафари) — пак G. Инструктор решает, что
// клиент уже уверенно катает, и ставит флаг; жёсткого блока в записи нет.
// Пишем под service_role: у инструктора нет update-политики на clients, а этот
// экшен строго меняет одно поле после проверки роли — чужие данные не трогает.
export async function setTourApprovedAction(formData: FormData) {
  await requireStaff();
  const clientId = String(formData.get("clientId") ?? "");
  if (!clientId) return;

  const admin = createAdminClient();
  const { error } = await admin
    .from("clients")
    .update({ tour_approved: formData.get("approved") === "1" })
    .eq("id", clientId);
  if (error) console.error("[instructor] tour approval error:", error.message);
  revalidatePath("/instructor/stats");
}

// ── Свои сессии и клиенты (пачка №9, пак 1) ──────────────────────────────────
// Инструктор оформляет записи весь день и до сих пор не мог проверить, что
// именно записалось: список сессий был только у админа. Теперь список свой
// (/instructor/sessions), и правится прямо в нём — без «позвони админу».
//
// Пишем под service_role: у инструктора нет update-политики на sessions, и
// открывать её значило бы дать право менять ЛЮБУЮ сессию (RLS-условия на
// update проверяются и по новой строке — чужой instructor_id туда протащить
// можно). Вместо этого сначала читаем сессию и убеждаемся, что она его.
function failIfError(error: { message: string } | null, what: string): void {
  if (!error) return;
  console.error(`[instructor] ${what}:`, error.message);
  throw new Error(`${what}: ${error.message}`);
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function updateMySessionAction(formData: FormData) {
  const user = await requireStaff();
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const admin = createAdminClient();
  const { data: session } = await admin
    .from("sessions")
    .select("id, instructor_id, subscription_id, date, location, drone_fee, service:services(category)")
    .eq("id", id)
    .maybeSingle();
  if (!session) throw new Error("сессия не найдена");
  // Админ (и разработчик — те же права) ходит в кабинет как суперюзер
  // (см. requireRole) — ему любую.
  const boss = isAdminLike(user.role);
  if (!boss && session.instructor_id !== user.id) {
    throw new Error("это не ваша сессия");
  }
  // Тур: фикс за выезд от суммы не зависит (lib/tours). Сумму и услугу тура
  // правит только админ — иначе «записал тур, обнулил чек» оставляло бы
  // водителю 1–1,5 млн без выручки, а обычное занятие, переделанное в сафари,
  // давало бы фикс за выезд, которого не было.
  const tourLocked =
    !boss &&
    isTour((session.service as unknown as { category: string } | null)?.category);

  const patch: Record<string, unknown> = {};
  const date = String(formData.get("date") ?? "").trim();
  if (DAY_RE.test(date)) patch.date = date;
  // Примечание правится и у списания: «списал 20 мин, доска барахлила» — тот
  // же полезный контекст. Пустое поле стирает текст, а не «не трогаем».
  if (formData.has("note")) {
    patch.note = String(formData.get("note") ?? "").trim() || null;
  }

  // Списание минут с абонемента — тоже сессия, но без чека: сумму, услугу и
  // способ оплаты у неё править нечем, а минуты правит админ корректировкой.
  if (!session.subscription_id) {
    const amount = parseVnd(formData.get("amount"));
    if (amount !== null && !tourLocked) patch.amount = amount;

    const serviceId = String(formData.get("serviceId") ?? "");
    if (serviceId && !tourLocked) {
      // Сессию нельзя переделать в абонемент: у него своя форма с минутами.
      const { data: svc } = await admin
        .from("services")
        .select("category, code")
        .eq("id", serviceId)
        .maybeSingle();
      // И в «Бонусные минуты» (0063) тоже: так остаток ушёл бы в минус без проверки.
      // В тур — тоже только админ (см. tourLocked выше).
      if (
        svc &&
        svc.category !== "subscription" &&
        svc.code !== BONUS_SERVICE_CODE &&
        (boss || !isTour(svc.category as string | null))
      ) {
        patch.service_id = serviceId;
      }
    }

    // Способ оплаты, в отличие от остальных полей, разрешаем и СТИРАТЬ: пустое
    // значение — это осознанный выбор «— не указан —», а не «не трогаем».
    if (formData.has("paymentMethodId")) {
      patch.payment_method_id =
        String(formData.get("paymentMethodId") ?? "") || null;
    }
  }

  // Съёмка с дрона (0082, lib/drone): ставят и снимают в своей сессии, в том
  // числе у списания с абонемента — комиссия от чека не зависит. Точку берём
  // из базы, не из формы: на занятии Нячанга отметка отклоняется. Уже стоящая
  // сумма при повторном сохранении не пересчитывается.
  const droneInput = readDrone(formData);
  if (droneInput) {
    const drone = droneColumns(droneInput, {
      location: rowLocation(session),
      date: (patch.date as string | undefined) ?? (session.date as string),
      currentFee: session.drone_fee as number | null,
    });
    if ("error" in drone) throw new Error(drone.error);
    Object.assign(patch, drone);
  }

  if (Object.keys(patch).length === 0) return;
  const { error } = await admin.from("sessions").update(patch).eq("id", id);
  failIfError(error, "не удалось сохранить сессию");
  revalidatePath("/", "layout");
}

// Карточка клиента из кабинета инструктора: те же поля, что у админа. Клиентов
// заводит сам инструктор (в записи и списании), опечатку в телефоне или имени
// чинить ему же. Пишем под service_role — update-политики на clients у него нет.
export async function updateClientFromInstructorAction(formData: FormData) {
  await requireStaff();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!id || !name) return;

  // Телефон обязателен и проверяется на сервере — как в админской карточке
  // (пачка №9, пак 4, п.2): по номеру клиента находят в записи и списании.
  const phoneRaw = String(formData.get("phone") ?? "").trim();
  if (!isValidPhone(phoneRaw)) throw new Error(PHONE_ERROR);

  // Ник в телеге: пусто — очистить, валидный — сохранить, кривой — отказать.
  // Молча превращать опечатку в null нельзя (та же логика, что в админке).
  const tgRaw = String(formData.get("telegramUsername") ?? "").trim();
  const telegram = tgRaw ? normalizeTelegram(tgRaw) : null;
  if (tgRaw && !telegram) {
    throw new Error("ник в Telegram: 5–32 символа — буквы, цифры, подчёркивание");
  }

  const ageNum = Math.floor(Number(formData.get("age")));
  const admin = createAdminClient();
  const { error } = await admin
    .from("clients")
    .update({
      name,
      phone: phoneDigits(phoneRaw) || phoneRaw,
      age: Number.isFinite(ageNum) && ageNum > 0 ? ageNum : null,
      city: String(formData.get("city") ?? "").trim() || null,
      internal_note: String(formData.get("note") ?? "").trim() || null,
      tour_approved: formData.get("tour_approved") === "1",
      telegram_username: telegram,
    })
    .eq("id", id);
  failIfError(error, "не удалось сохранить карточку клиента");
  revalidatePath("/", "layout");
}

// Фото клиента с телефона инструктора — он и стоит рядом с человеком. Отдельный
// экшен от карточки: та сохраняется без файлов (см. uploadClientPhotoAction).
export async function uploadClientPhotoFromInstructorAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireStaff();

  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Клиент не найден." };

  const photo = formData.get("photo");
  if (!(photo instanceof File) || photo.size === 0) {
    return { error: "Выберите фото." };
  }
  const checked = await checkPhoto(photo);
  if (!checked.ext) {
    return { error: checked.error ?? "Не удалось проверить формат фото." };
  }

  const result = await replacePrivateClientPhoto(id, photo, checked.ext);
  if (result.error) return result;

  revalidatePath("/", "layout");
  return { error: null };
}

// ── Расходы инструктора (пачка №4, пак A, пункт 3) ───────────────────────────
// Инструктор тратит свои деньги по работе (топливо, мелкий ремонт) и вносит
// это сам. created_by берётся из сессии — RLS (expenses_instructor_*_own в
// 0016) пускает его только к собственным строкам, чужие суммы он не увидит.
// В «Дополнительные расходы» админки они падают наравне с админскими: для
// P&L школы неважно, чьей рукой внесена трата.
export async function addInstructorExpenseAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireFieldStaff();

  const amount = parseVnd(formData.get("amount"));
  if (!amount || amount <= 0) return { error: "Сумма — число в донгах." };

  const dateRaw = String(formData.get("date") ?? "").trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : vnToday();
  // Точка, где потратили: своя у инструктора и механика, у СММ из формы.
  const location = recordLocation(user.location, formData.get("location"));
  if (!location) return { error: LOCATION_REQUIRED };

  // Чей расход (0079, 0083): выбирает только старший точки из списка с
  // именами, у остальных форма и есть «траты из своих» (own). Поле из запроса
  // у них не читаем.
  const paidBy = isPointSenior(user) ? formData.get("paidBy") : "own";
  if (paidBy !== "own" && !isExpensePaidByChoice(paidBy)) {
    return { error: "Укажите, чей это расход." };
  }

  const supabase = createAdminClient();
  const { error } = await supabase.from("expenses").insert({
    date,
    amount,
    location,
    paid_by: paidBy,
    category_id: String(formData.get("categoryId") ?? "").trim() || null,
    comment: String(formData.get("comment") ?? "").trim() || null,
    created_by: user.id,
  });
  if (error) return { error: `Не удалось добавить расход: ${error.message}` };

  revalidatePath("/", "layout");
  return { error: null };
}

// Правка своего расхода — у старшего точки (0079, решение David: «удаляет и
// правит только свои»). Обычный инструктор, механик и СММ по-прежнему только
// удаляют. Точку не меняем: расход остаётся там, где его внесли.
// Пишем service_role, поэтому фильтр created_by обязателен.
export async function updateInstructorExpenseAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireFieldStaff();
  if (!isPointSenior(user)) return { error: "Править расходы может старший точки." };
  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Нет расхода." };

  const amount = parseVnd(formData.get("amount"));
  if (!amount || amount <= 0) return { error: "Сумма — число в донгах." };
  const dateRaw = String(formData.get("date") ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) return { error: "Укажите дату." };
  const paidBy = formData.get("paidBy");
  if (!isExpensePaidBy(paidBy)) return { error: "Укажите, чей это расход." };

  const { data, error } = await createAdminClient()
    .from("expenses")
    .update({
      date: dateRaw,
      amount,
      paid_by: paidBy,
      category_id: String(formData.get("categoryId") ?? "").trim() || null,
      comment: String(formData.get("comment") ?? "").trim() || null,
    })
    .eq("id", id)
    .eq("created_by", user.id)
    .select("id");
  if (error) return { error: `Не удалось сохранить расход: ${error.message}` };
  if (!data || data.length === 0) return { error: "Это не ваш расход: его правит админ." };

  revalidatePath("/", "layout");
  return { error: null };
}

// Service role обходит RLS: фильтр created_by обязателен даже для владельца
// админки, использующего форму личных расходов.
export async function deleteInstructorExpenseAction(formData: FormData) {
  const user = await requireFieldStaff();
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("expenses")
    .delete()
    .eq("id", id)
    .eq("created_by", user.id);
  if (error) {
    console.error("[instructor] expense delete error:", error.message);
    throw new Error(`не удалось удалить расход: ${error.message}`);
  }
  revalidatePath("/", "layout");
}

// ── Подсказка «этот клиент уже у нас» (пачка №4, пак B, пункт 10) ────────────
// Форма записи дёргает это по мере набора телефона. Смысл: инструктор должен
// узнать про повторного клиента ДО того, как оформит запись, — обучение ему
// второй раз не нужно, а если у него живой абонемент, то и платить он сегодня
// не должен. Раньше дубль по телефону разруливался молча уже после отправки:
// сессия ложилась на старую карточку, но инструктор об этом не узнавал и успевал
// провести (и взять деньги за) лишнее обучение.
//
// Возвращаем только то, что нужно показать. Ни заметок, ни сумм: подсказка
// висит на экране в чужом присутствии.
export interface ClientHint {
  found: boolean;
  name?: string;
  trainingDone?: boolean; // уже проходил обучение — повторное не нужно
  minutesLeft?: number; // остаток по активному абонементу
  tourApproved?: boolean; // допущен к выездам
  sessionsCount?: number;
}

// Проверка ролей здесь шире, чем «инструктор с админом»: ту же форму записи
// открывает СММщик (/smm/record, экран общий с админкой), и на requireStaff он
// получал редирект на /login прямо посреди набора номера — а оттуда его,
// залогиненного, тут же выбрасывало в свою ленту заявок. Со стороны это
// выглядело так: дописал последние цифры телефона — страница перезагрузилась
// и потеряла заполненное. Записывать клиента ему можно (createSessionAction
// пускает офис), список клиентов он и так видит — незачем закрывать подсказку.
export async function lookupClientByPhoneAction(phone: string): Promise<ClientHint> {
  await requireFieldStaff();
  if (!isValidPhone(phone)) return { found: false };

  const supabase = await createClient();
  const { rows: clients } = await loadAllClients<{
    id: string;
    name: string;
    phone: string | null;
    tour_approved: boolean | null;
  }>(supabase, "id, name, phone, tour_approved", { onlyWithPhone: true });

  const match = clients.find((c) => phonesMatch(c.phone, phone));
  if (!match) return { found: false };

  // Обучение считаем пройденным по факту сессии категории training, а не по
  // отдельному флажку: флажок пришлось бы кому-то ставить руками, а сессия
  // и так есть — её нельзя забыть.
  //
  // Сессии читаем service-role клиентом: RLS отдаёт инструктору только его
  // собственные, и постоянный клиент напарника показывался бы как новый
  // («обучения не было», «занятий: 0») — ровно то, от чего эта подсказка
  // должна спасать. Наружу уходят только флаги и счётчик, без сумм и услуг.
  const [sessionsRes, subsRes] = await Promise.all([
    createAdminClient()
      .from("sessions")
      .select("id, services(category)")
      .eq("client_id", match.id),
    supabase
      .from("subscriptions")
      .select("id, total_minutes, status, expires_at")
      .eq("client_id", match.id)
      .eq("status", "active"),
  ]);

  const sessions = sessionsRes.data ?? [];
  const trainingDone = sessions.some(
    (s) =>
      (s.services as unknown as { category: string } | null)?.category ===
      "training",
  );

  // Остаток минут — по тем же правилам, что и на списании: считаем только
  // непросроченные абонементы.
  const now = new Date();
  let minutes = 0;
  for (const sub of subsRes.data ?? []) {
    const expires = sub.expires_at ? new Date(sub.expires_at as string) : null;
    if (expires && expires < now) continue;
    minutes += await minutesLeft(supabase, {
      id: sub.id as string,
      total_minutes: sub.total_minutes as number,
    });
  }

  return {
    found: true,
    name: match.name as string,
    trainingDone,
    minutesLeft: minutes,
    tourApproved: Boolean(match.tour_approved),
    sessionsCount: sessions.length,
  };
}

// ── Смена: открытие, закрытие, фотофиксация (пачка №4, пак C, пункт 5) ────────
// Правила переписаны 27.07.2026 по живому опыту пляжа:
//
//   • ОБЯЗАТЕЛЬНЫЙ кадр ровно один на фазу. Утром — фото на пляже, «я на
//     работе»; вечером — фото у бара на выходе с территории, «я как раз ухожу».
//     Требуется от каждого, кто на смене: и от старшего, и от второго, и от
//     механика;
//   • оборудование (доска, крыло, связь, дефект) снимают ТОЛЬКО при
//     открытии и только по надобности — кому удобно, тот и снял. Вечером
//     оборудование не снимают вообще: сравнивать пары кадров оказалось некому,
//     а лишние пять минут на выходе люди просто не делали;
//   • само фото и есть действие: обязательный кадр открывает и закрывает смену.
//     Разделение «сначала фото, потом кнопка» стоило Никите выхода 27.07 — фото
//     он сделал, кнопку не нажал, и премия за смену не начислилась.
//
// Штрафов по-прежнему нет, задача — видимость для босса (см. shiftRules.ts).
//
// Фото грузим ПО ОДНОМУ (каждый снимок — свой запрос), а не пачкой: лимит тела
// server action 5 МБ (next.config.ts), а доска + крыло + связь + дефекты в
// одном POST его пробьют. Первый снимок дня заводит смену на лету.
//
// Разделение клиентов (по ревью безопасности, миграция 0020):
//  • сама СМЕНА (opened_at/closed_at/planned) пишется ТОЛЬКО под service_role.
//    RLS не ограничивает набор колонок, поэтому политика «правь свою строку»
//    позволяла инструктору выставить opened_at на 08:00 или planned=true
//    запросом к PostgREST мимо UI. Метку времени теперь ставит сервер, а роль
//    и владельца проверяет код — подделать нельзя;
//  • ФОТО (shift_photos) инструктор пишет под собой — RLS shift_photos_*_own
//    даёт привязать снимок только к своей смене, подделывать там нечего;
//  • файл в Storage кладёт service_role: у бакета shifts нет политик записи
//    (как у avatars и clients).

const PHOTO_PHASES = ["open", "close"] as const;
const PHOTO_KINDS = ["board", "wing", "comms", "extra", "checkin"] as const;
type PhotoPhase = (typeof PHOTO_PHASES)[number];
type PhotoKind = (typeof PHOTO_KINDS)[number];

// Ответ загрузчика фото: кроме ошибки — что произошло со сменой. Клиенту это
// нужно, чтобы сказать «Смена открыта», а не сухое «Фото загружено».
export interface ShiftPhotoState {
  error: string | null;
  opened?: boolean;
  closed?: boolean;
}

// Болеет ли сотрудник сегодня (0069). service_role: проверка не должна
// зависеть от того, что RLS отдаст самому инструктору.
async function isOnSickLeaveToday(userId: string): Promise<boolean> {
  const today = vnToday();
  const { data, error } = await createAdminClient()
    .from("sick_leaves")
    .select("id")
    .eq("user_id", userId)
    .lte("starts_on", today)
    .or(`ends_on.is.null,ends_on.gte.${today}`)
    .limit(1);
  failIfError(error, "не удалось проверить больничный");
  return (data ?? []).length > 0;
}

// Смена инструктора на сегодня; заводим на лету, если её нет. Незапланированный
// выход помечаем planned=false — босс отличит его от согласованной смены.
// Пишем service_role-клиентом (см. блок выше): прямую запись в shifts у
// инструктора отобрали в 0020, а владельца — instructor_id = свой id — задаёт
// сам код, из формы это поле не приходит.
//
// Точка новой смены (0077): точка сотрудника, а у сотрудника без точки (СММ)
// выбранная на экране смены. Уже стоящую смену (её мог назначить админ) не
// трогаем: её точка решена.
async function ensureTodayShift(
  user: AppUser,
  formLocation: unknown,
): Promise<{ id: string; openedAt: string | null; closedAt: string | null } | { error: string }> {
  const admin = createAdminClient();
  const date = vnToday();
  const { data: existing } = await admin
    .from("shifts")
    .select("id, opened_at, closed_at")
    .eq("instructor_id", user.id)
    .eq("date", date)
    .maybeSingle();
  if (existing) {
    return {
      id: existing.id as string,
      openedAt: (existing.opened_at as string | null) ?? null,
      closedAt: (existing.closed_at as string | null) ?? null,
    };
  }

  const location = recordLocation(user.location, formLocation);
  if (!location) return { error: LOCATION_REQUIRED };
  const { data: created, error } = await admin
    .from("shifts")
    .insert({ instructor_id: user.id, date, planned: false, created_by: user.id, location })
    .select("id, opened_at, closed_at")
    .single();
  if (error || !created) {
    // 23505 = смену только что завёл параллельный запрос (двойной тап) —
    // перечитываем существующую, это не ошибка.
    if (error?.code === "23505") {
      const { data: again } = await admin
        .from("shifts")
        .select("id, opened_at, closed_at")
        .eq("instructor_id", user.id)
        .eq("date", date)
        .maybeSingle();
      if (again) {
        return {
          id: again.id as string,
          openedAt: (again.opened_at as string | null) ?? null,
          closedAt: (again.closed_at as string | null) ?? null,
        };
      }
    }
    return { error: `Не удалось открыть смену: ${error?.message ?? "?"}` };
  }
  return { id: created.id as string, openedAt: null, closedAt: null };
}

// Добавить один снимок к смене. board/wing привязываются к единице инвентаря
// (без неё по фото не понять, какая доска), comms/extra/checkin — свободные.
//
// Кадр 'checkin' — он же САМО ДЕЙСТВИЕ: утреннее фото на пляже открывает смену,
// вечернее у бара — закрывает (см. markShift ниже). Раньше это были два разных
// шага, фото и кнопка, и человек делал фото, уходил с экрана — а выход ему не
// засчитывался, потому что кнопку он не нажал. Именно так 27.07 потерял смену
// Никита.
export async function addShiftPhotoAction(
  _prev: ShiftPhotoState,
  formData: FormData,
): Promise<ShiftPhotoState> {
  const user = await requireFieldStaff();
  if (isAdminLike(user.role)) {
    // Смену открывает любой сотрудник (21.08.2026), кроме босса: его выход
    // школа не оплачивает, и «смена админа» только путала бы расчёт дня.
    return { error: "Смену открывает сотрудник, а не начальник." };
  }

  const phase = String(formData.get("phase") ?? "") as PhotoPhase;
  const kind = String(formData.get("kind") ?? "") as PhotoKind;
  if (!PHOTO_PHASES.includes(phase) || !PHOTO_KINDS.includes(kind)) {
    return { error: "Неизвестный тип снимка." };
  }

  const equipmentId = String(formData.get("equipmentId") ?? "").trim() || null;
  if ((kind === "board" || kind === "wing") && !equipmentId) {
    return { error: "Выберите, какую доску или крыло снимаете." };
  }

  const photo = formData.get("photo");
  if (!(photo instanceof File) || photo.size === 0) {
    return { error: "Сделайте снимок." };
  }
  const checked = await checkPhoto(photo);
  if (checked.error) return { error: checked.error };

  // На больничном смену не открыть (решение David от 13.10.2026, 0069): иначе
  // человек получил бы выход и 15% дня, но не долю котла, и расчёт запутался
  // бы. Вышел раньше — админ закрывает больничный в «Настройках», и смена
  // открывается как обычно. Проверяем до ensureTodayShift: на больничный день
  // не должно оставаться даже пустой строки смены.
  if (await isOnSickLeaveToday(user.id)) {
    return {
      error:
        "У вас открыт больничный — смену открыть нельзя. Если вы вышли на работу, попросите админа закрыть больничный.",
    };
  }

  const supabase = await createClient();
  const shift = await ensureTodayShift(user, formData.get("location"));
  if ("error" in shift) return { error: shift.error };

  // Что и когда можно снимать:
  //  • закрытая смена — день зафиксирован, больше ничего не принимаем;
  //  • отметку 'checkin' каждой фазы делают ОДИН раз: это сам факт выхода
  //    и ухода, второй такой кадр ничего не значит;
  //  • необязательные кадры (доска, крыло, связь, дефект) можно доснимать в
  //    любой момент дня. Раньше утренние фото после открытия не принимались —
  //    теперь оборудование снимает тот, кому удобно, и часто это происходит
  //    уже после того, как человек отметился на пляже.
  if (shift.closedAt) return { error: "Смена уже закрыта." };
  if (phase === "close" && !shift.openedAt) {
    return { error: "Сначала откройте смену — фото на пляже." };
  }
  if (kind === "checkin" && phase === "open" && shift.openedAt) {
    return { error: "Смена уже открыта." };
  }

  // Бакет приватный. Файл кладём service_role (политик записи у shifts нет),
  // а короткоживущую ссылку сервер подпишет только при чтении доступной смены.
  const path = `${shift.id}/${phase}-${kind}-${crypto.randomUUID()}.${checked.ext}`;
  const admin = createAdminClient();
  const { error: uploadError } = await admin.storage
    .from("shifts")
    .upload(path, photo, { contentType: photo.type });
  if (uploadError) {
    return { error: `Не удалось загрузить фото: ${uploadError.message}` };
  }
  // Строку пишем под пользователем — RLS shift_photos_insert_own проверит, что
  // смена его. created_by = user.id обязателен политикой.
  const { error: rowError } = await supabase.from("shift_photos").insert({
    shift_id: shift.id,
    phase,
    kind,
    equipment_id: equipmentId,
    path,
    created_by: user.id,
  });
  if (rowError) {
    // Файл уже в бакете — подчистим, чтобы не копить сирот (их и так снесёт
    // чистилка через 3 дня, но лучше сразу).
    await admin.storage.from("shifts").remove([path]);
    return { error: `Не удалось сохранить снимок: ${rowError.message}` };
  }

  // Отметка на пляже открывает смену, отметка у бара — закрывает. Время ставит
  // СЕРВЕР под service_role (0020): у инструктора прав на shifts нет, подделать
  // «пришёл вовремя» нельзя.
  let opened = false;
  let closed = false;
  if (kind === "checkin") {
    const column = phase === "open" ? "opened_at" : "closed_at";
    const { error: markError } = await admin
      .from("shifts")
      .update({ [column]: new Date().toISOString() })
      .eq("id", shift.id)
      .eq("instructor_id", user.id);
    if (markError) {
      // Фото уже засчитано — терять его из-за неудачной отметки незачем:
      // человек переснимет, и попытка повторится. Но сказать об этом надо.
      return {
        error: `Фото сохранено, но смену отметить не удалось: ${markError.message}`,
      };
    }
    opened = phase === "open";
    closed = phase === "close";
  }

  revalidatePath(`${cabinetBase(user)}/shift`);
  return { error: null, opened, closed };
}

// Убрать неудачный кадр (смазал — переснял). Только пока фаза не завершена.
export async function deleteShiftPhotoAction(formData: FormData) {
  const user = await requireFieldStaff();
  if (isAdminLike(user.role)) return;

  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const supabase = await createClient();
  // Staff по RLS видит фото ВСЕХ смен (механику это нужно для контроля),
  // поэтому одной успешной выборки недостаточно: владельца проверяем явно до
  // любого service_role-действия со Storage.
  const { data: photo, error: photoError } = await supabase
    .from("shift_photos")
    .select(
      "id, shift_id, path, phase, kind, shifts(instructor_id, opened_at, closed_at)",
    )
    .eq("id", id)
    .maybeSingle();
  failIfError(photoError, "не удалось прочитать снимок смены");
  if (!photo) return;

  const shift = photo.shifts as unknown as {
    instructor_id: string;
    opened_at: string | null;
    closed_at: string | null;
  } | null;
  if (!shift || shift.instructor_id !== user.id) return;
  // Отметку о приходе и об уходе не удаляем: это не иллюстрация, а сам факт
  // выхода — снеся кадр, инструктор стёр бы обоснование своей смены.
  if (photo.kind === "checkin") return;
  // После закрытия день зафиксирован целиком.
  if (shift?.closed_at) return;

  if (!isShiftPhotoStoragePath(photo)) {
    console.error("[instructor] shift photo has unsafe storage path");
    return;
  }
  const path = photo.path as string;

  // Сначала файл, затем строка. Если Storage недоступен, строку с путём
  // сохраняем для повторной попытки — иначе файл станет невидимым сиротой.
  // Путь выше обязательно привязан к shift_id этой доступной пользователю
  // строки: service_role не превращается в удаление произвольного объекта.
  const admin = createAdminClient();
  const { error: storageError } = await admin.storage.from("shifts").remove([path]);
  failIfError(storageError, "не удалось удалить файл снимка");

  const { data: deleted, error: rowError } = await supabase
    .from("shift_photos")
    .delete()
    .eq("id", id)
    .eq("shift_id", photo.shift_id)
    .select("id")
    .maybeSingle();
  failIfError(rowError, "не удалось удалить запись снимка");
  if (!deleted) {
    throw new Error("Не удалось удалить запись снимка: состояние смены изменилось");
  }

  revalidatePath(`${cabinetBase(user)}/shift`);
}

// Комментарий к своей смене: «почему открыл позже 9:00», «что случилось на
// закрытии». Раньше он приезжал вместе с нажатием «Открыть смену» — а кнопок
// больше нет, смену открывает фото. Поэтому комментарий стал отдельным
// действием: его можно написать и потом, пока смена не закрыта.
//
// Пишем service_role (0020: прямой записи в shifts у инструктора нет), но
// трогаем ровно одну колонку и только у СВОЕЙ сегодняшней смены — времена
// открытия и закрытия отсюда недоступны.
export async function saveShiftCommentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireFieldStaff();
  if (isAdminLike(user.role)) {
    return { error: "Смену ведёт сотрудник, а не начальник." };
  }

  const phase = String(formData.get("phase") ?? "") as PhotoPhase;
  if (!PHOTO_PHASES.includes(phase)) return { error: "Неизвестный этап смены." };

  const comment = String(formData.get("comment") ?? "").trim() || null;
  const admin = createAdminClient();
  const { data: shift } = await admin
    .from("shifts")
    .select("id")
    .eq("instructor_id", user.id)
    .eq("date", vnToday())
    .maybeSingle();
  if (!shift) return { error: "Смена ещё не начата." };

  const column = phase === "open" ? "open_comment" : "close_comment";
  const { error } = await admin
    .from("shifts")
    .update({ [column]: comment })
    .eq("id", shift.id)
    .eq("instructor_id", user.id);
  if (error) return { error: `Не удалось сохранить: ${error.message}` };

  revalidatePath(`${cabinetBase(user)}/shift`);
  return { error: null };
}
