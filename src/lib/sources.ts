import type { createClient } from "@/lib/supabase/server";
import type { StatsRange } from "@/lib/stats";
import { channelLabel, channelNaming, normChannel, LEGACY_CHANNELS } from "@/lib/channels";
import { failIfReadError } from "@/lib/dbError";
import { atLocation, locationOfTag, type SchoolLocation } from "@/lib/locations";

// «Источники» — откуда к нам приходят люди и что из этого выходит (10.08.2026,
// просьба СММщика: он ставит ссылки в шапку Instagram и в описания роликов на
// YouTube и хочет видеть отдачу).
//
// Одна строка = один источник. Слева направо она читается как воронка:
//   переходов → заявок → из них состоялось → выручка.
//
// Источники в школе трёх пород, и мешать их в одну кучу нельзя:
//  • МЕТКА — рекламная ссылка ?src=instagram (список ведёт админ в «Материалах»).
//    Только у неё бывают переходы: их считает api/ref-visits.
//  • РЕФ-ССЫЛКА агента или инструктора /r/<код>. Переходы тоже считаются, но
//    смысл другой: это конкретный человек привёл гостя.
//  • РУЧНОЙ КАНАЛ — «Пляжи», «Звонок», «WhatsApp» и прочее, что инструктор
//    ставит руками в форме записи (справочник booking_channels, 0041).
//    Переходов там не бывает никогда: человек подошёл ногами, а не кликнул.
//
// Один и тот же канал может быть в обоих списках — Instagram и висит ссылкой в
// «Материалах», и выбирается руками, когда гость написал в директ. Такие
// сводим в ОДНУ строку, метка главнее: у неё есть переходы, а у ручного
// выбора их не бывает, и разведя их по двум строкам мы бы делили одну воронку
// пополам.
//
// Что здесь НЕ считается, чтобы цифры не выглядели умнее, чем есть:
//  • Выручка привязана к заявке: берём клиентов, чьи заявки пришли в этом
//    периоде, и складываем их занятия за тот же период. Клиент, который
//    записался в июле, а катался в августе, в августовскую строку не попадёт.
//  • Переход и заявка не связаны между собой в одну цепочку: браузер гостя мы
//    не метим. Конверсия — это отношение двух чисел за период, а не путь
//    конкретного человека.
//  • Метка живёт в браузере 30 дней, но Safari на iPhone чистит хранилище
//    раньше. Часть заявок поэтому приходит без метки — они в строке «прямые».

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type SourceKind = "tag" | "ref" | "manual" | "direct";

export interface SourceRow {
  key: string;
  label: string;
  kind: SourceKind;
  hits: number; // переходы по ссылке
  bookings: number; // заявок пришло
  done: number; // заявки, доведённые до занятия
  cancelled: number;
  clients: number; // сколько разных клиентов за этими заявками
  revenue: number; // их занятия за период
}

export interface SourcesReport {
  rows: SourceRow[]; // по убыванию: сначала те, где что-то происходило
  totals: {
    hits: number;
    bookings: number;
    done: number;
    revenue: number;
  };
  /** Переходы есть, а «Материалов» с такой меткой нет — метку кто-то придумал на ходу. */
  unknownTags: string[];
}

const DIRECT_KEY = "__direct__";

// Заявка, которая закончилась занятием. Статуса `done` в базе почти не бывает:
// ночной крон archive-bookings переводит все закрытые заявки в `archived` через
// сутки, и считать «состоялось» только по `done` значило обнулять колонку у
// вчерашних заявок — воронка показывала «3 заявки, 0 состоялось» на дне, где
// прошло три занятия. В архиве статус общий для всех закрытых, поэтому смотрим
// на клиента: его привязывает оформление занятия, у отменённых его нет. Ровно
// это правило живёт в ленте заявок (BookingsScreen → isClosedDeal), и цифры на
// двух экранах обязаны сходиться.
export function isClosedDeal(b: { status: string; client_id: string | null }): boolean {
  return b.status === "done" || (b.status === "archived" && b.client_id !== null);
}

// Красивое имя источника. Метки берём из «Материалов» (их админ и заводит),
// ручные каналы — из справочника, реф-коды подписываем именем владельца.
function labelFor(
  key: string,
  kind: SourceKind,
  materials: Map<string, string>,
  channels: Map<string, string>,
  refOwners: Map<string, string>,
): string {
  if (kind === "direct") return "Прямые заходы";
  if (kind === "ref") return refOwners.get(key) ?? `Реф-ссылка ${key}`;
  // Ключ приведён к нижнему регистру (normChannel), а показать надо как в
  // справочнике: «Пляжи», а не «пляжи».
  if (kind === "manual") return channels.get(key) ?? channelLabel(key) ?? key;
  return materials.get(key) ?? key;
}

// Читаем страницами, а не одним `.limit(50000)`: у Supabase свой потолок на
// размер ответа, поэтому большой limit не гарантирует, что придёт всё — молча
// обрезанная выборка занизила бы и переходы, и конверсию в заявки. Пока
// переходов сотни, это один запрос, как и было.
const PAGE_SIZE = 1000;

// Переходы за период. Колонка src приехала в 0037 и в базе есть — чтения
// «без неё» здесь больше нет: оно тихо обнуляло переходы по рекламным меткам,
// и «Источники» показывали ноль там, где на самом деле были заходы.
async function loadVisits(
  supabase: Supabase,
  range: StatsRange,
): Promise<{ code: string | null; src: string | null }[]> {
  const query = (columns: string, from: number) =>
    supabase
      .from("ref_visits")
      .select(columns)
      .gte("created_at", range.fromIso)
      .lt("created_at", range.toIso)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);

  const rows: { code: string | null; src: string | null }[] = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await query("code, src", from);
    if (error) {
      // «Источники» — экран справочный (переходы и конверсия), деньги по нему
      // не выдают, поэтому роняем не страницу, а показываем, что есть. Но в
      // логи пишем: молчащая аналитика — это тоже поломка, просто дешёвая.
      console.error("[sources] переходы прочитаны не полностью:", error.message);
      break;
    }

    const page = (data ?? []) as unknown as {
      code: string | null;
      src: string | null;
    }[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  return rows;
}

// Заявки периода — тоже страницами (было `.limit(5000)`).
async function loadBookings(
  supabase: Supabase,
  range: StatsRange,
): Promise<{ data: unknown[] }> {
  const rows: unknown[] = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("bookings")
      .select("location, status, src, ref_code, client_id")
      .gte("created_at", range.fromIso)
      .lt("created_at", range.toIso)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) {
      console.error("[sources] заявки прочитаны не полностью:", error.message);
      break;
    }

    const page = (data ?? []) as unknown[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  return { data: rows };
}

// location — одна точка (переключатель админки), null = обе. У перехода на
// сайт своей точки нет: её даёт метка (phuquoc-* = Фукуок, остальное Нячанг),
// так же определяется точка заявки с сайта. Заявки и занятия — по своей точке.
export async function getSourcesReport(
  supabase: Supabase,
  range: StatsRange,
  location: SchoolLocation | null = null,
): Promise<SourcesReport> {
  const [allVisits, allBookingsRes, materialsRes, channelsRes, agentsRes, instructorsRes, clientsRes] =
    await Promise.all([
      loadVisits(supabase, range),
      loadBookings(supabase, range),
      supabase.from("materials").select("src, label"),
      // Справочник каналов (0041). Если не прочитается, останутся старые ключи
      // из LEGACY_CHANNELS — экран справочный, и работать он продолжит.
      supabase.from("booking_channels").select("name"),
      supabase.from("agents").select("ref_code, user:users!user_id(name)"),
      supabase
        .from("users")
        .select("name, ref_code")
        .eq("role", "instructor")
        .not("ref_code", "is", null),
      // Реф-коды клиентов — членов клуба (0063).
      supabase.from("clients").select("name, ref_code").not("ref_code", "is", null),
    ]);
  const here = (tag: string | null) => !location || locationOfTag(tag) === location;
  const visits = allVisits.filter((v) => here(v.src));
  const bookingsRes = {
    data: atLocation(allBookingsRes.data as { location?: unknown }[], location),
  };

  const materials = new Map(
    ((materialsRes.data ?? []) as { src: string; label: string }[]).map((m) => [
      normChannel(m.src),
      m.label,
    ]),
  );

  // Ручные каналы: нижний регистр → как показывать. Старые ключи (beach) тоже
  // тут — заявки до 0041 их ещё помнят, если миграцию накатили не сразу.
  const channels = new Map<string, string>();
  for (const [key, name] of Object.entries(LEGACY_CHANNELS)) {
    channels.set(key, name);
    channels.set(normChannel(name), name);
  }
  for (const c of (channelsRes.data ?? []) as { name: string }[]) {
    channels.set(normChannel(c.name), c.name);
  }

  const naming = channelNaming(
    (materialsRes.data ?? []) as { src: string; label: string }[],
  );

  const refOwners = new Map<string, string>();
  for (const a of (agentsRes.data ?? []) as unknown as {
    ref_code: string;
    user: { name: string } | null;
  }[]) {
    if (a.ref_code) refOwners.set(a.ref_code, `Агент ${a.user?.name ?? "—"}`);
  }
  for (const u of (instructorsRes.data ?? []) as {
    name: string;
    ref_code: string | null;
  }[]) {
    if (u.ref_code) refOwners.set(u.ref_code, `Инструктор ${u.name}`);
  }
  for (const c of (clientsRes.data ?? []) as {
    name: string | null;
    ref_code: string | null;
  }[]) {
    // Агент и инструктор главнее при совпадении кода — как в lib/refOwner.
    if (c.ref_code && !refOwners.has(c.ref_code)) {
      refOwners.set(c.ref_code, `Клиент ${c.name ?? "—"}`);
    }
  }

  // Заготовка строки. Ключ у метки и у реф-кода может совпасть только по злому
  // умыслу, но разводим их по типу — подписи и смысл у них разные.
  const rows = new Map<string, SourceRow>();
  const row = (key: string, kind: SourceKind): SourceRow => {
    const id = `${kind}:${key}`;
    let entry = rows.get(id);
    if (!entry) {
      entry = {
        key,
        label: labelFor(key, kind, materials, channels, refOwners),
        kind,
        hits: 0,
        bookings: 0,
        done: 0,
        cancelled: 0,
        clients: 0,
        revenue: 0,
      };
      rows.set(id, entry);
    }
    return entry;
  };

  // 1. Переходы
  const unknown = new Set<string>();
  for (const v of visits) {
    if (v.code) {
      row(v.code, "ref").hits += 1;
    } else if (v.src) {
      const key = normChannel(v.src);
      row(key, "tag").hits += 1;
      if (!materials.has(key)) unknown.add(key);
    }
  }

  // 2. Заявки. Реф-код перебивает метку: если человек пришёл по личной ссылке,
  // источник — этот человек, а не канал, в котором ссылку опубликовали.
  const clientsBySource = new Map<string, Set<string>>();
  const sourceByClient = new Map<string, string>();
  for (const b of (bookingsRes.data ?? []) as {
    status: string;
    src: string | null;
    ref_code: string | null;
    client_id: string | null;
  }[]) {
    // Метка «Материалов» главнее справочника: канал, заведённый и там и там,
    // должен лечь в одну строку с переходами по своей ссылке. Из справочника
    // приезжает НАЗВАНИЕ («Реклама гугл»), а переходы считаются по метке
    // («gads») — сводим одно к другому через naming.tagOf.
    // Незнакомая метка — тоже метка, а не ручной канал: переходы по ней
    // считаются, и разводить их с заявками нельзя.
    const srcKey = b.src ? (naming.tagOf(b.src) ?? normChannel(b.src)) : null;
    const kind: SourceKind = b.ref_code
      ? "ref"
      : srcKey
        ? materials.has(srcKey)
          ? "tag"
          : channels.has(srcKey)
            ? "manual"
            : "tag"
        : "direct";
    const key = b.ref_code ?? srcKey ?? DIRECT_KEY;
    const entry = row(key, kind);
    entry.bookings += 1;
    if (isClosedDeal(b)) entry.done += 1;
    if (b.status === "cancelled") entry.cancelled += 1;

    if (b.client_id) {
      const id = `${kind}:${key}`;
      const set = clientsBySource.get(id) ?? new Set<string>();
      set.add(b.client_id);
      clientsBySource.set(id, set);
      // Клиент мог оставить две заявки с разных ссылок: деньги отдаём последней
      // (last-touch — тем же правилом живёт вся атрибуция, см. lib/attribution).
      sourceByClient.set(b.client_id, id);
    }
  }

  for (const [id, set] of clientsBySource) {
    const entry = rows.get(id);
    if (entry) entry.clients = set.size;
  }

  // 3. Деньги: занятия этих клиентов за тот же период.
  const clientIds = [...sourceByClient.keys()];
  if (clientIds.length > 0) {
    const { data, error } = await supabase
      .from("sessions")
      .select("location, client_id, amount")
      .in("client_id", clientIds)
      .gte("date", range.fromDay)
      .lt("date", range.toDay);
    failIfReadError(error, "не удалось прочитать выручку по источникам");

    for (const s of atLocation(
      (data ?? []) as { location?: unknown; client_id: string | null; amount: number | null }[],
      location,
    )) {
      if (!s.client_id) continue;
      const id = sourceByClient.get(s.client_id);
      const entry = id ? rows.get(id) : undefined;
      if (entry) entry.revenue += Number(s.amount ?? 0);
    }
  }

  // 4. Метки без единого события за период — показываем нулями: пустая строка
  // «Instagram 0 переходов» это тоже ответ, причём важный.
  for (const [src, label] of materials) {
    if (!here(src)) continue; // метка другой точки — не её ноль
    const id = `tag:${src}`;
    if (!rows.has(id)) {
      rows.set(id, {
        key: src,
        label,
        kind: "tag",
        hits: 0,
        bookings: 0,
        done: 0,
        cancelled: 0,
        clients: 0,
        revenue: 0,
      });
    }
  }

  const list = [...rows.values()].sort((a, b) => {
    const w = (r: SourceRow) => r.revenue * 1e6 + r.bookings * 1e3 + r.hits;
    return w(b) - w(a);
  });

  return {
    rows: list,
    totals: {
      hits: list.reduce((s, r) => s + r.hits, 0),
      bookings: list.reduce((s, r) => s + r.bookings, 0),
      done: list.reduce((s, r) => s + r.done, 0),
      revenue: list.reduce((s, r) => s + r.revenue, 0),
    },
    unknownTags: [...unknown],
  };
}
