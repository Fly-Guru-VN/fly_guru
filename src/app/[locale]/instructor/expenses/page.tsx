import { locationFieldProps } from "@/lib/locations";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAppUser, isPointSenior } from "@/lib/auth";
import { paidByLabel, paidByOf } from "@/lib/expensePaidBy";
import { vnMonth, vnToday } from "@/lib/dates";
import { vnd } from "@/lib/stats";
import { getActiveDict } from "@/lib/dictionaries";
import { ExpenseFields } from "@/components/cabinet/ExpenseFields";
import { ExpenseEdit } from "@/components/cabinet/ExpenseEdit";
import { CalMonthNav, resolveCalYm } from "@/components/cabinet/CalMonthNav";
import {
  addInstructorExpenseAction,
  deleteInstructorExpenseAction,
  updateInstructorExpenseAction,
} from "../actions";
import { PageHeader } from "@/components/cabinet/PageHeader";

export const metadata: Metadata = { title: "Инструктор · Расходы" };

// Расходы инструктора (пачка №4, пак A, пункт 3): он вносит рабочие траты сам,
// видит только свои (RLS 0016). Админ видит их в своей вкладке «Расходы» —
// в общем списке дополнительных расходов школы.
//
// Старший точки (0079): видит все расходы своей точки, при внесении выбирает
// «чей расход» (список с именами 0083, как у админа), правит и удаляет только свои. Чужие строки читаем служебным
// ключом (своя RLS отдаёт только свои) и режем по его точке здесь.

export default async function InstructorExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const { m } = await searchParams;
  const ym = resolveCalYm(m);
  const month = vnMonth(ym);

  const user = await getAppUser();
  if (!user) return null; // layout уже средиректил бы; страховка для типов

  const supabase = await createClient();
  const senior = isPointSenior(user);
  let expensesQuery = (senior ? createAdminClient() : supabase)
    .from("expenses")
    .select(
      "id, date, amount, comment, paid_by, created_by, category_id, category:expense_categories!category_id(name), author:users!created_by(name)",
    )
    .gte("date", month.fromDay)
    .lt("date", month.toDay);
  expensesQuery = senior
    ? expensesQuery.eq("location", user.location)
    : expensesQuery.eq("created_by", user.id);
  const [categories, expensesRes] = await Promise.all([
    getActiveDict(supabase, "expense_categories"),
    expensesQuery.order("date", { ascending: false }),
  ]);

  const rows = (expensesRes.data ?? []).map((e) => ({
    id: e.id as string,
    date: e.date as string,
    amount: Number(e.amount ?? 0),
    comment: (e.comment as string | null) ?? null,
    categoryId: (e.category_id as string | null) ?? null,
    category:
      (e.category as unknown as { name: string } | null)?.name ?? null,
    paidBy: paidByOf(e.paid_by),
    mine: e.created_by === user.id,
    author: (e.author as unknown as { name: string } | null)?.name ?? null,
  }));
  const total = rows.reduce((s, r) => s + r.amount, 0);

  return (
    <div>
      <PageHeader
        title="Расходы"
        hint={
          senior
            ? "Все траты вашей точки. Править и удалять можно свои."
            : "Рабочие траты, которые вы оплатили сами. Видны только свои."
        }
        action={
          <div className="hidden sm:block">
            <CalMonthNav ym={ym} basePath="/instructor/expenses" className="mt-0" />
          </div>
        }
      />

      <div className="sm:hidden">
        <CalMonthNav ym={ym} basePath="/instructor/expenses" />
      </div>

      <div className="mt-3 rounded-2xl border border-line bg-surface p-4">
        <p className="text-xs text-muted">
          {senior ? "Расходы точки" : "Ваши расходы"} за {month.label}
        </p>
        <p className="mt-1 text-3xl font-bold text-primary">{vnd(total)}</p>
      </div>

      <section className="mt-3 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-bold">Список</h2>
        {rows.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            За этот месяц расходов нет.
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {rows.map((e) => (
              <div key={e.id}>
                <div className="flex items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">
                      {e.category ?? "Без категории"}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {e.date}
                      {senior && ` · ${paidByLabel(e.paidBy, e.author)}`}
                      {senior && !e.mine && e.author && ` · внёс: ${e.author}`}
                      {e.comment && ` · ${e.comment}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-baseline gap-3">
                    <span className="font-semibold">{vnd(e.amount)}</span>
                    {e.mine && (
                      <form action={deleteInstructorExpenseAction}>
                        <input type="hidden" name="id" value={e.id} />
                        <button
                          type="submit"
                          className="text-xs font-semibold text-muted transition-colors hover:text-red-500"
                        >
                          Удалить
                        </button>
                      </form>
                    )}
                  </div>
                </div>
                {senior && e.mine && (
                  <ExpenseEdit
                    action={updateInstructorExpenseAction}
                    today={vnToday()}
                    categories={categories}
                    location={locationFieldProps(user)}
                    initial={e}
                  />
                )}
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 border-t border-line pt-4">
          <h3 className="text-sm font-bold">Добавить расход</h3>
          <div className="mt-3">
            <ExpenseFields
              action={addInstructorExpenseAction}
              today={vnToday()}
              categories={categories}
              location={locationFieldProps(user)}
              paidBy={senior ? "shared" : undefined}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
