import { NextRequest, NextResponse } from "next/server";
import { getActiveAppUser, isAdminLike } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { vnCurrentMonth, vnMonth } from "@/lib/dates";
import { failIfReadError } from "@/lib/dbError";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";
import { LOCATION_LABELS, rowLocation } from "@/lib/locations";
import { viewLocation } from "@/lib/viewLocation";
import { paidByLabel, paidByOf } from "@/lib/expensePaidBy";

// Excel прочих трат за месяц: /api/admin/expenses?m=YYYY-MM (квест
// senior-instructor, решение David от 15.12.2026). Тот же месяц и та же точка,
// что на вкладке «Расходы»: точка из переключателя админки (cookie). Колонка
// «Чей» — пометка 0079/0083: выручка с точки, Денис, Алексей или имя автора. /api не проходит через
// proxy.ts, поэтому роль проверяем сами: деньги школы видит только админ.

export async function GET(request: NextRequest) {
  const user = await getActiveAppUser();
  if (!user || !isAdminLike(user.role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const m = request.nextUrl.searchParams.get("m") ?? "";
  const ym = /^\d{4}-\d{2}$/.test(m) ? m : vnCurrentMonth().fromDay.slice(0, 7);
  const month = vnMonth(ym);
  const location = await viewLocation(user);

  const supabase = await createClient();
  let query = supabase
    .from("expenses")
    .select(
      "date, location, amount, comment, paid_by, category:expense_categories!category_id(name), author:users!created_by(name)",
    )
    .gte("date", month.fromDay)
    .lt("date", month.toDay)
    .order("date", { ascending: true });
  if (location) query = query.eq("location", location);
  const { data, error } = await query;
  failIfReadError(error, "не удалось прочитать расходы");

  const header = ["Дата", "Категория", "Сумма, VND", "Чей", "Внёс", "Комментарий", "Точка"];
  const rows = (data ?? []).map((e) => [
    e.date as string,
    (e.category as unknown as { name: string } | null)?.name ?? "Без категории",
    Number(e.amount ?? 0),
    paidByLabel(paidByOf(e.paid_by), (e.author as unknown as { name: string } | null)?.name ?? null),
    (e.author as unknown as { name: string } | null)?.name ?? "",
    (e.comment as string | null) ?? "",
    LOCATION_LABELS[rowLocation(e)],
  ]);
  const total: (string | number)[] = header.map(() => "");
  total[0] = "Итого";
  total[header.indexOf("Сумма, VND")] = rows.reduce((s, r) => s + (r[2] as number), 0);

  const where = location ? `-${location}` : "";
  return new NextResponse(
    new Uint8Array(buildXlsx("Расходы", [header, ...rows, total], { totalRow: true })),
    { headers: xlsxHeaders(`flyguru-expenses-${ym}${where}.xlsx`) },
  );
}
