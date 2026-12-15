// «Чей расход» (0079, решение David от 15.12.2026). Только пометка для
// информации: учёта возмещения нет, на деньги школы не влияет.
//   own    — человек потратил из своих;
//   shared — из денег точки;
//   owner  — внёс от имени владельца школы.
// Обычный инструктор, механик и СММ выбора не видят: их форма и есть «рабочие
// траты, которые вы оплатили сами» (own). Выбирают старший точки и админ.

export const EXPENSE_PAID_BY = ["own", "shared", "owner"] as const;

export type ExpensePaidBy = (typeof EXPENSE_PAID_BY)[number];

// Подпись в списках и выгрузке.
export const PAID_BY_LABELS: Record<ExpensePaidBy, string> = {
  own: "свои",
  shared: "общий",
  owner: "за Дениса",
};

// Подпись в форме: что именно выбирают.
export const PAID_BY_OPTIONS: { value: ExpensePaidBy; label: string }[] = [
  { value: "own", label: "Мой: потратил из своих" },
  { value: "shared", label: "Общий: из денег точки" },
  { value: "owner", label: "За Дениса" },
];

export function isExpensePaidBy(value: unknown): value is ExpensePaidBy {
  return typeof value === "string" && (EXPENSE_PAID_BY as readonly string[]).includes(value);
}

// Значение из базы → тип; мусор и старое пустое считаем «общим».
export function paidByOf(value: unknown): ExpensePaidBy {
  return isExpensePaidBy(value) ? value : "shared";
}
