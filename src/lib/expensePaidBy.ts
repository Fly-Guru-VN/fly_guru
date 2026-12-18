// «Чей расход»: откуда взяли деньги. Только пометка для информации: учёта
// возмещения нет, на деньги школы не влияет.
//   shared  — из выручки точки;
//   owner   — Денис, владелец школы;
//   partner — Алексей, партнёр Дениса (0083, решение David от 18.12.2026);
//   own     — из своих денег того, кто внёс.
//
// Выбор (0083, по просьбе Дениса): у старшего точки и у админа один и тот же
// список с именами — «Выручка с точки», «Денис», «Алексей». Раньше было
// «Мой / Общий / За Дениса», и у Дениса «Мой» значило то же, что «За Дениса».
// Обычный инструктор, механик и СММ выбора не видят: их форма и есть «рабочие
// траты, которые вы оплатили сами» (own), в списке у такой траты имя автора.

export const EXPENSE_PAID_BY = ["own", "shared", "owner", "partner"] as const;

export type ExpensePaidBy = (typeof EXPENSE_PAID_BY)[number];

// Что можно выбрать в форме, в этом порядке.
export const PAID_BY_CHOICES = ["shared", "owner", "partner"] as const satisfies readonly ExpensePaidBy[];

export type ExpensePaidByChoice = (typeof PAID_BY_CHOICES)[number];

// Подпись выбора: одна и та же в форме, в списке и в Excel.
export const PAID_BY_CHOICE_LABELS: Record<ExpensePaidByChoice, string> = {
  shared: "Выручка с точки",
  owner: "Денис",
  partner: "Алексей",
};

export const PAID_BY_OPTIONS: { value: ExpensePaidByChoice; label: string }[] =
  PAID_BY_CHOICES.map((value) => ({ value, label: PAID_BY_CHOICE_LABELS[value] }));

export function isExpensePaidBy(value: unknown): value is ExpensePaidBy {
  return typeof value === "string" && (EXPENSE_PAID_BY as readonly string[]).includes(value);
}

export function isExpensePaidByChoice(value: unknown): value is ExpensePaidByChoice {
  return typeof value === "string" && (PAID_BY_CHOICES as readonly string[]).includes(value);
}

// Значение из базы → тип; мусор и старое пустое считаем выручкой точки.
export function paidByOf(value: unknown): ExpensePaidBy {
  return isExpensePaidBy(value) ? value : "shared";
}

// Подпись в списках и выгрузке. «Из своих» — это деньги автора, поэтому
// пишем его имя (первое слово): «Иван», а не безликое «свои».
export function paidByLabel(paidBy: ExpensePaidBy, author: string | null): string {
  if (paidBy !== "own") return PAID_BY_CHOICE_LABELS[paidBy];
  const first = author?.trim().split(/\s+/)[0];
  return first || "Из своих";
}
