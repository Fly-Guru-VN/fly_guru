import { NextRequest, NextResponse } from "next/server";
import { getActiveAppUser, isOffice } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { vnPeriod, vnWeekToDate } from "@/lib/dates";
import {
  channelKey,
  filterVisits,
  loadVisits,
  paymentKey,
  serviceLabel,
  sortVisits,
} from "@/lib/visits";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";
import { LOCATION_LABELS, rowLocation } from "@/lib/locations";
import { viewLocation } from "@/lib/viewLocation";

// CSV таблицы визитов со «Статистики»: /api/admin/visits?from&to&cat&inst&pay&ch&sort&dir.
// Параметры — те же, что у страницы, и считает всё та же lib/visits: файл не
// может разойтись с экраном. /api не проходит через proxy.ts (см. matcher),
// поэтому роль проверяем сами.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Значение в ячейку: кавычки, если внутри разделитель/кавычки/перенос.
function cell(v: string | number): string {
  const s = String(v);
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(request: NextRequest) {
  // Выгрузку качают и админ, и СММщик: таблица визитов есть в обоих кабинетах,
  // а файл обязан повторять то, что человек видит на экране.
  const user = await getActiveAppUser();
  if (!user || !isOffice(user.role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const p = request.nextUrl.searchParams;
  const from = p.get("from") ?? "";
  const to = p.get("to") ?? "";
  // Без параметров — та же текущая неделя, что открывается на экране.
  const week = vnWeekToDate();
  const custom = DAY_RE.test(from) && DAY_RE.test(to) && from <= to;
  const range = custom ? vnPeriod(from, to) : week;

  const supabase = await createClient();
  // Точка — та же, что на экране: переключатель админки живёт в cookie этого
  // браузера, и файл с ним совпадает (решение David 15.12: фильтр + колонка).
  const location = await viewLocation(user);
  const { rows, visitsOf } = await loadVisits(supabase, range, location);
  const filtered = filterVisits(rows, {
    cat: p.get("cat") ?? "",
    inst: p.get("inst") ?? "",
    pay: p.get("pay") ?? "",
    ch: p.get("ch") ?? "",
  });
  const sorted = sortVisits(
    filtered,
    p.get("sort") ?? "date",
    p.get("dir") ?? "d",
    visitsOf,
  );

  const out: (string | number)[][] = [
    [
      "Дата",
      "Дата оплаты",
      "Клиент",
      "Занятие",
      "Оплата, VND",
      "Дрон, VND",
      "Чем оплатил",
      "Откуда",
      "Откатал",
      "Записал",
      "Списано минут",
      "Визитов всего",
      "Точка",
    ],
  ];
  for (const r of sorted) {
    out.push([
      r.date,
      // Пусто = платили в день занятия (0042). Отдельной колонкой, а не
      // припиской к дате: в Excel по ней фильтруют и сортируют.
      r.paid_on ?? "",
      r.client?.name ?? "",
      serviceLabel(r),
      // Списание минут — это не ноль в кассе, а «денег не было»: пустая ячейка
      // честнее нуля, который в Excel сложится с настоящими чеками.
      r.amount > 0 ? r.amount : "",
      // Комиссия дронщика Фукуока (0082): не чек клиента, отдельной колонкой.
      Number(r.drone_fee ?? 0) > 0 ? Number(r.drone_fee) : "",
      paymentKey(r) === "" ? "не указан" : paymentKey(r),
      channelKey(r),
      r.instructor?.name ?? "",
      r.creator?.name ?? "",
      r.subscription_id ? (r.minutes_used ?? 0) : "",
      visitsOf(r),
      LOCATION_LABELS[rowLocation(r)],
    ]);
  }
  // Итог встаёт под «Оплата, VND» по индексу из шапки: когда в 0042 добавили
  // «Дата оплаты», жёстко заданная позиция съехала под «Занятие».
  const total: (string | number)[] = out[0].map(() => "");
  total[0] = "Итого";
  total[out[0].indexOf("Оплата, VND")] = sorted.reduce((s, r) => s + r.amount, 0);
  total[out[0].indexOf("Дрон, VND")] = sorted.reduce((s, r) => s + Number(r.drone_fee ?? 0), 0);
  out.push(total);

  // В имени файла — последний день периода включительно (range.toDay — граница
  // «строго меньше», то есть уже следующий день).
  const name = `flyguru-visits-${range.fromDay}_${custom ? to : week.lastDay}`;

  // Книга Excel: у David русская Windows, и точку с запятой его Excel за
  // разделитель не считает — весь CSV падал в первый столбец. В .xlsx колонки
  // разложены сразу, суммы приходят числами, а над шапкой стоит фильтр.
  if (p.get("format") === "xlsx") {
    return new NextResponse(new Uint8Array(buildXlsx("Визиты", out, { totalRow: true })), {
      headers: xlsxHeaders(`${name}.xlsx`),
    });
  }

  // BOM — чтобы кириллица не превратилась в кракозябры, если файл всё-таки
  // откроют как текст.
  const csv = "\uFEFF" + out.map((r) => r.map(cell).join(";")).join("\r\n");
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}.csv"`,
    },
  });
}
