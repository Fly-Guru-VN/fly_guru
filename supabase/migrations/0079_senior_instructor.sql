-- 0079: старший инструктор точки, ЗП вне CRM, «чей расход», история точек
-- сотрудника (квест senior-instructor, решения David от 15.12.2026).
-- Накатывается вручную через Supabase SQL Editor ДО деплоя кода: новый код
-- читает эти колонки и без них падает. Старому коду миграция не мешает: новые
-- колонки он не трогает, а paid_by получает умолчание.
--
-- ── Зачем ────────────────────────────────────────────────────────────────────
-- На Фукуоке один человек, Алексей: старший инструктор и партнёр владельца.
-- Админа там нет, поэтому старшему нужно чуть больше, чем инструктору: вести
-- заявки своей точки и вносить расходы с пометкой, из чьих денег. Зарплата у
-- него по своей схеме с владельцем, CRM её не считает.
--
-- ── Что меняется ─────────────────────────────────────────────────────────────
-- 1. users.senior получает новый смысл: «старший точки» (права на заявки и
--    расходы своей точки). До этого флаг (0033) был пометкой «кто на смене
--    старший» и с 27.07.2026 ни на что не влиял. Чтобы права никому не
--    достались по старой пометке, флаг снимается у всех; админ ставит его
--    заново в «Настройках».
-- 2. users.no_crm_pay_from — с этого дня (включительно) ЗП сотрудника не
--    считается в CRM. Дата, а не галочка, как у no_subs_share_from (0070):
--    галочка пересчитала бы задним числом уже выплаченные недели.
-- 3. expenses.paid_by — чей расход: own (потратил из своих), shared (из денег
--    точки), owner (внёс за владельца). Только пометка, учёта возмещения нет.
--    Старые строки: внёс инструктор, механик или СММ = own (форма у них и была
--    «рабочие траты, оплаченные сами»), остальные = shared. Умолчание shared
--    нужно на минуты между миграцией и деплоем; новый код передаёт значение
--    всегда.
-- 4. staff_locations — история точек сотрудника: с какого дня он числится в
--    точке. Котёл абонементов делится по точке, где человек был В ДЕНЬ оплаты;
--    без истории перевод пересчитывал бы котёл за все прошлые месяцы.
--    users.location остаётся текущей точкой (по ней кабинет показывает
--    данные). Перенос: каждому сотруднику одна строка «с начала времён» с его
--    текущей точкой, только если истории у него ещё нет.
--
-- Повторный запуск безопасен.

begin;

-- ── 1. Старший точки ─────────────────────────────────────────────────────────
-- Снимаем один раз: повторный прогон не должен стирать уже назначенных
-- старших. Признак первого прогона — колонки no_crm_pay_from ещё нет.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'no_crm_pay_from'
  ) then
    update public.users set senior = false where senior;
  end if;
end $$;

comment on column public.users.senior is
  'Старший точки (0079): ведёт заявки своей точки и видит её расходы. Ставит админ в Настройках.';

-- ── 2. ЗП вне CRM ────────────────────────────────────────────────────────────
alter table public.users
  add column if not exists no_crm_pay_from date;

comment on column public.users.no_crm_pay_from is
  'С этого дня (включительно) ЗП сотрудника не считается в CRM. NULL = считается.';

-- ── 3. Чей расход ────────────────────────────────────────────────────────────
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'expenses' and column_name = 'paid_by'
  ) then
    alter table public.expenses
      add column paid_by text not null default 'shared'
      constraint expenses_paid_by_check check (paid_by in ('own', 'shared', 'owner'));
    update public.expenses e set paid_by = 'own'
    from public.users u
    where u.id = e.created_by and u.role::text in ('instructor', 'mechanic', 'smm');
  end if;
end $$;

comment on column public.expenses.paid_by is
  'Чей расход: own = потратил из своих, shared = из денег точки, owner = за владельца. Пометка.';

-- ── 4. История точек сотрудника ──────────────────────────────────────────────
create table if not exists public.staff_locations (
  id uuid primary key default gen_random_uuid(),
  -- restrict, как все ссылки на users с 0074. История точки не деньги:
  -- «Удалить сотрудника полностью» (сотрудник без истории) сначала удаляет
  -- её строки сам, в коде.
  user_id uuid not null references public.users(id) on delete restrict,
  -- null = без точки (видит обе), как users.location.
  location text constraint staff_locations_location_check
    check (location is null or location in ('nhatrang', 'phuquoc')),
  from_day date not null,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint staff_locations_user_day_key unique (user_id, from_day)
);

comment on table public.staff_locations is
  'С какого дня (включительно) сотрудник числится в точке. Последняя строка с from_day <= день = точка в этот день.';

insert into public.staff_locations (user_id, location, from_day)
select u.id, u.location, date '2000-01-01'
from public.users u
where u.role::text in ('instructor', 'mechanic', 'smm')
  and not exists (select 1 from public.staff_locations s where s.user_id = u.id);

-- Читают все сотрудники: котёл абонементов считается и в кабинете самого
-- инструктора (так же, как больничные в 0069). Пишет только сервер.
alter table public.staff_locations enable row level security;

drop policy if exists staff_locations_select_staff on public.staff_locations;
create policy staff_locations_select_staff on public.staff_locations
  for select to authenticated
  using (app_role() in ('admin', 'instructor', 'smm', 'mechanic'));

commit;
