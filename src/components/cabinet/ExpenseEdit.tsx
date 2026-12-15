import type { ComponentProps } from "react";
import { ExpenseFields, type ExpenseInitial } from "@/components/cabinet/ExpenseFields";

// «Изменить» под строкой своего расхода (старший точки, 0079). Свёрнуто:
// правят редко, а развёрнутая форма у каждой строки делала бы список длинным.
export function ExpenseEdit({
  initial,
  ...props
}: Omit<ComponentProps<typeof ExpenseFields>, "initial" | "paidBy" | "submitLabel"> & {
  initial: ExpenseInitial;
}) {
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-xs font-semibold text-muted hover:text-primary">
        Изменить
      </summary>
      <div className="mt-2 rounded-xl border border-line bg-line/10 p-3">
        <ExpenseFields {...props} initial={initial} paidBy={initial.paidBy} submitLabel="Сохранить" />
      </div>
    </details>
  );
}
