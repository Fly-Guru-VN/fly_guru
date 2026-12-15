"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmSubmit } from "../ConfirmSubmit";
import { Spinner } from "@/components/Spinner";
import {
  createStaffAction,
  createStaffLoginAction,
  deleteStaffForeverAction,
  resetStaffPasswordAction,
  type AccountState,
} from "./accountActions";
import { btn, btnMuted, btnPrimary, dateInput, fieldLabel, textInput } from "./staffUi";

// Кнопки входа в кабинет и удаления сотрудника (09.11.2026). Клиентские,
// потому что после выдачи пароля его нужно показать на экране один раз.
// Пароль живёт только в памяти этой вкладки: обновили страницу — его нет,
// тогда «Выдать новый пароль».

const INITIAL: AccountState = { error: null };

function ErrorText({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="mt-2 text-xs font-semibold text-red-700">
      {text}
    </p>
  );
}

// Карточка с логином и паролем. Показываем один раз, сразу после выдачи.
function IssuedCard({ issued }: { issued: NonNullable<AccountState["issued"]> }) {
  const [copied, setCopied] = useState(false);
  const loginUrl = `${window.location.origin}/login`;
  const text = `${issued.name}, вход в кабинет FlyGuru\n${loginUrl}\nЛогин: ${issued.login}\nПароль: ${issued.password}`;

  return (
    <div className="mt-3 rounded-xl border-2 border-emerald-400 bg-white p-3">
      <p className="text-sm font-bold text-emerald-800">Вход готов: {issued.name}</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-600">Логин</dt>
        <dd className="font-mono font-semibold text-ink">{issued.login}</dd>
        <dt className="text-slate-600">Пароль</dt>
        <dd className="font-mono text-base font-bold tracking-wider text-ink">
          {issued.password}
        </dd>
      </dl>
      <p className="mt-2 text-xs text-slate-700">
        Перешлите это сотруднику сейчас: пароль больше нигде не сохранится и
        после обновления страницы исчезнет. Забудет: «Выдать новый пароль».
      </p>
      <button
        type="button"
        className={`${btn} mt-2`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "Скопировано ✓" : "Скопировать для отправки"}
      </button>
    </div>
  );
}

// «+ Добавить сотрудника»: строка в штате и вход одним нажатием.
export function AddStaffForm({ today }: { today: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(createStaffAction, INITIAL);

  return (
    <div>
      {!open && (
        <button type="button" className={btnPrimary} onClick={() => setOpen(true)}>
          + Добавить сотрудника
        </button>
      )}

      {open && (
        <form
          action={action}
          className="rounded-xl border border-primary/40 bg-white p-4 shadow-sm"
        >
          <h3 className="font-bold text-ink">Новый сотрудник</h3>
          <p className="mt-1 text-xs text-slate-700">
            Создаётся сотрудник и сразу вход в кабинет. Логин: номер телефона,
            пароль придумает система и покажет один раз.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className={fieldLabel}>
              Имя
              <input name="name" required className={textInput} placeholder="Иван" />
            </label>
            <label className={fieldLabel}>
              Должность
              <select name="role" defaultValue="instructor" className={textInput}>
                <option value="instructor">Инструктор</option>
                <option value="smm">СММ</option>
                <option value="mechanic">Механик</option>
              </select>
            </label>
            <label className={fieldLabel}>
              Телефон (это и будет логин)
              <input
                name="phone"
                required
                inputMode="tel"
                className={textInput}
                placeholder="0901234567"
              />
            </label>
            <label className={`${fieldLabel} min-w-0`}>
              Первый рабочий день
              <input type="date" name="hiredAt" defaultValue={today} className={dateInput} />
            </label>
          </div>
          <ErrorText text={state.error} />
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={pending}>
              {pending && <Spinner />}
              {pending ? "Создаём…" : "Создать сотрудника и вход"}
            </button>
            <button type="button" className={btn} onClick={() => setOpen(false)}>
              Закрыть
            </button>
          </div>
          {state.issued && <IssuedCard issued={state.issued} />}
        </form>
      )}
    </div>
  );
}

// Есть вход: «Выдать новый пароль». Нет входа: «Создать вход» по телефону.
export function LoginControls({
  id,
  name,
  hasLogin,
  phone,
  canCreate,
}: {
  id: string;
  name: string;
  hasLogin: boolean;
  phone: string | null;
  canCreate: boolean;
}) {
  const [resetState, resetAction, resetPending] = useActionState(
    resetStaffPasswordAction,
    INITIAL,
  );
  const [createState, createAction, createPending] = useActionState(
    createStaffLoginAction,
    INITIAL,
  );

  // После «Создать вход» страница перерисуется уже с hasLogin=true, поэтому
  // выданный пароль показываем вне веток, иначе он исчезнет в тот же миг.
  const issued = resetState.issued ?? createState.issued;

  return (
    <div className="mt-2">
      {hasLogin ? (
        <form action={resetAction}>
          <input type="hidden" name="id" value={id} />
          <ConfirmSubmit
            message={`Выдать ${name} новый пароль? Старый сразу перестанет подходить.`}
            className={btn}
          >
            {resetPending && <Spinner className="h-3.5 w-3.5" />}
            Выдать новый пароль
          </ConfirmSubmit>
          <ErrorText text={resetState.error} />
        </form>
      ) : canCreate ? (
        <form action={createAction}>
          <input type="hidden" name="id" value={id} />
          <div className="flex flex-wrap items-end gap-2">
            <label className={fieldLabel}>
              Телефон для входа
              <input
                name="phone"
                required
                inputMode="tel"
                defaultValue={phone ?? ""}
                className={`${textInput} w-44`}
                placeholder="0901234567"
              />
            </label>
            <button type="submit" className={btn} disabled={createPending}>
              {createPending && <Spinner className="h-3.5 w-3.5" />}
              Создать вход
            </button>
          </div>
          <ErrorText text={createState.error} />
        </form>
      ) : null}
      {issued && <IssuedCard issued={issued} />}
    </div>
  );
}

// Имя для сверки: без лишних пробелов и регистра, «ё» как «е». Иначе
// начальник напишет «алексей» вместо «Алексей» и решит, что кнопка сломалась.
function normalizeName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase().replace(/ё/g, "е");
}

// Удалить сотрудника полностью (15.12.2026, двойная проверка по просьбе
// David): серая кнопка только открывает окно, а удалить можно, лишь вписав
// имя сотрудника. Сервер вдобавок пустит, только если истории нет.
// Окно как у Hint: нативный <dialog> порталом в <body>; цвет подложки
// литералом по той же причине (::backdrop не видит переменные :root).
export function DeleteForeverForm({ id, name }: { id: string; name: string }) {
  const [state, action, pending] = useActionState(deleteStaffForeverAction, INITIAL);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const ref = useRef<HTMLDialogElement>(null);
  const matches = normalizeName(typed) === normalizeName(name);

  useEffect(() => {
    if (open) ref.current?.showModal();
  }, [open]);

  return (
    <>
      <button type="button" className={btnMuted} onClick={() => setOpen(true)}>
        Удалить сотрудника полностью
      </button>
      {open &&
        createPortal(
          <dialog
            ref={ref}
            onClose={() => {
              setOpen(false);
              setTyped("");
            }}
            onClick={(e) => {
              if (e.target === ref.current && !pending) ref.current.close();
            }}
            className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-red-200 bg-white p-0 text-base text-ink shadow-xl backdrop:bg-[rgba(15,34,51,0.45)]"
          >
            <form action={action} className="p-4">
              <input type="hidden" name="id" value={id} />
              <p className="font-bold text-red-800">Удалить сотрудника «{name}» навсегда?</p>
              <div className="mt-2 space-y-2 text-sm text-slate-700">
                <p>
                  Сотрудник пропадёт из базы целиком вместе со входом в кабинет.
                  Отменить это нельзя.
                </p>
                <p>
                  Подходит, только если его завели по ошибке. Если у него уже
                  есть занятия, смены или выплаты, система не даст удалить:
                  такого увольняют датой, и история остаётся.
                </p>
              </div>
              <label className={`${fieldLabel} mt-3 block`}>
                Чтобы подтвердить, впишите имя: <b className="text-ink">{name}</b>
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  autoComplete="off"
                  className={textInput}
                  placeholder={name}
                />
              </label>
              <ErrorText text={state.error} />
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  className={btn}
                  disabled={pending}
                  onClick={() => ref.current?.close()}
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={!matches || pending}
                >
                  {pending && <Spinner className="h-3.5 w-3.5" />}
                  Удалить навсегда
                </button>
              </div>
            </form>
          </dialog>,
          document.body,
        )}
    </>
  );
}
