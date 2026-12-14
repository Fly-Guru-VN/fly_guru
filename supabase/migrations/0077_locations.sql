-- 0077: точка школы (Нячанг / Фукуок) у записей CRM.
-- Накатывается вручную через Supabase SQL Editor (как 0001–0076), ДО деплоя
-- кода, который пишет точку.
--
-- ── Зачем ────────────────────────────────────────────────────────────────────
-- У школы вторая точка, остров Фукуок (квест crm-two-locations, 14.12.2026).
-- CRM остаётся одна: клиенты, услуги и абонементы общие, а у заявки, занятия,
-- смены, оборудования и каждой денежной строки появляется своя точка. Деньги
-- считаются по точке, где их взяли или потратили; абонемент относится к точке
-- продажи, даже если катать его будут в другой.
--
-- Значения: 'nhatrang' и 'phuquoc', тот же список в src/lib/locations.ts.
-- Отдельной таблицы точек нет: их две, join по всей CRM ничего бы не дал.
--
-- ── Что меняется ─────────────────────────────────────────────────────────────
-- 1. Поле location (not null, CHECK на два значения) у таблиц:
--      bookings, sessions, shifts, subscriptions, subscription_extensions,
--      expenses, salary_payouts, equipment.
--    Умолчание 'nhatrang' ВРЕМЕННОЕ: код на проде до деплоя точку не передаёт,
--    и без умолчания каждая новая заявка падала бы. Когда весь код передаёт
--    точку явно, умолчание снимет отдельная маленькая миграция (0078).
-- 2. users.location может быть пустым: пусто = сотрудник видит обе точки
--    (админ, dev, СММ). Действующим и бывшим инструкторам и механикам ставим
--    Нячанг: других точек у школы до сих пор не было.
-- 3. Перенос: заявки с меткой phuquoc* (как normChannel: trim + lower) и
--    связанные с ними занятия и абонементы уходят в Фукуок, всё остальное
--    остаётся Нячангом. Перенос идёт ТОЛЬКО при первом прогоне: если админ
--    потом поменяет точку руками, повторный запуск файла её не перетрёт.
-- 4. Оборудование: название уникально внутри точки, а не по всей школе
--    («Доска 1» может быть и там, и там).
-- 5. Функции списания минут, бонусных минут и продления получают параметр
--    p_location в конце. Умолчание у него тоже временное ('nhatrang'): старый
--    код вызывает их без этого параметра. Старые сигнатуры удаляем, иначе
--    вызов без p_location стал бы неоднозначным.
--
-- RLS не меняется: админ один и видит всё, а фильтр по точке для инструктора
-- и механика делает приложение (решение David от 14.12.2026).
--
-- Повторный запуск безопасен: колонки и ограничения с if not exists, перенос
-- только при первом прогоне, функции пересоздаются теми же.

begin;

-- Блокировки. Первый накат 14.12 упал с deadlock: миграция брала таблицы по
-- одной, а живой запрос сайта держал следующую и ждал уже занятую. Поэтому
-- все таблицы забираем сразу, в начале, одной командой. lock_timeout: если за
-- 5 секунд таблицы не освободились, миграция падает и откатывается целиком,
-- а не держит очередь, за которой встал бы весь сайт. Тогда просто запустить
-- файл ещё раз.
set local lock_timeout = '5s';
lock table public.bookings, public.sessions, public.shifts, public.subscriptions,
  public.subscription_extensions, public.expenses, public.salary_payouts,
  public.equipment, public.users
  in access exclusive mode;

-- Первый ли это прогон: смотрим до того, как колонки появятся. Флаг живёт
-- до конца транзакции (set_config(..., true)), временной таблицы не нужно.
select set_config('flyguru.m0077_first_run', (not exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'bookings' and column_name = 'location'
))::text, true);

-- ── 1. Поле точки ────────────────────────────────────────────────────────────
alter table public.bookings add column if not exists location text not null default 'nhatrang'
  constraint bookings_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.sessions add column if not exists location text not null default 'nhatrang'
  constraint sessions_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.shifts add column if not exists location text not null default 'nhatrang'
  constraint shifts_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.subscriptions add column if not exists location text not null default 'nhatrang'
  constraint subscriptions_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.subscription_extensions add column if not exists location text not null default 'nhatrang'
  constraint subscription_extensions_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.expenses add column if not exists location text not null default 'nhatrang'
  constraint expenses_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.salary_payouts add column if not exists location text not null default 'nhatrang'
  constraint salary_payouts_location_check check (location in ('nhatrang', 'phuquoc'));
alter table public.equipment add column if not exists location text not null default 'nhatrang'
  constraint equipment_location_check check (location in ('nhatrang', 'phuquoc'));

comment on column public.bookings.location is
  'Точка школы: nhatrang | phuquoc. Заявка с сайта получает точку по метке (phuquoc* = Фукуок).';
comment on column public.sessions.location is
  'Точка, где прошло занятие. Минуты абонемента списываются здесь, где бы абонемент ни продали.';
comment on column public.subscriptions.location is
  'Точка продажи абонемента: к ней относятся его деньги. Катать можно в обеих точках.';
comment on column public.subscription_extensions.location is
  'Точка, где продали продление: к ней относятся его деньги.';

-- ── 2. Точка сотрудника ──────────────────────────────────────────────────────
alter table public.users add column if not exists location text
  constraint users_location_check check (location is null or location in ('nhatrang', 'phuquoc'));
comment on column public.users.location is
  'Точка сотрудника: инструктор и механик видят только её. Пусто = видит обе (админ, dev, СММ).';

update public.users set location = 'nhatrang'
where current_setting('flyguru.m0077_first_run') = 'true'
  and location is null
  and role in ('instructor', 'mechanic');

-- ── 3. Перенос старых данных Фукуока ─────────────────────────────────────────
update public.bookings set location = 'phuquoc'
where current_setting('flyguru.m0077_first_run') = 'true'
  and lower(trim(src)) like 'phuquoc%';

update public.sessions s set location = 'phuquoc'
from public.bookings b
where current_setting('flyguru.m0077_first_run') = 'true'
  and b.session_id = s.id
  and b.location = 'phuquoc';

update public.subscriptions su set location = 'phuquoc'
from public.bookings b
where current_setting('flyguru.m0077_first_run') = 'true'
  and b.subscription_id = su.id
  and b.location = 'phuquoc';

-- ── 4. Оборудование: уникальность внутри точки ───────────────────────────────
-- Имя старого ограничения на проде не проверялось, поэтому ищем по каталогу:
-- уникальность ровно по (kind, name).
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.equipment'::regclass
      and con.contype = 'u'
      and (select array_agg(a.attname::text order by a.attname)
           from pg_attribute a
           where a.attrelid = con.conrelid and a.attnum = any(con.conkey))
          = array['kind', 'name']
  loop
    execute format('alter table public.equipment drop constraint %I', c.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.equipment'::regclass
      and conname = 'equipment_location_kind_name_key'
  ) then
    alter table public.equipment
      add constraint equipment_location_kind_name_key unique (location, kind, name);
  end if;
end;
$$;

-- ── 5. Функции, которые сами пишут занятия и продления ───────────────────────
-- Тела те же, что в 0061, 0063 и 0068; добавлен только p_location.

drop function if exists public.write_off_subscription(uuid, integer, date, uuid, uuid, text);

create or replace function public.write_off_subscription(
  p_subscription_id uuid, p_minutes integer, p_date date,
  p_instructor_id uuid, p_actor_id uuid, p_note text default null,
  p_location text default 'nhatrang'
)
returns table (session_id uuid, left_minutes bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  actor_role text;
  sub public.subscriptions%rowtype;
  remaining bigint;
  written_id uuid;
begin
  select u.role::text into actor_role from public.users u
  where u.id = p_actor_id
    and (u.left_at is null or u.left_at > timezone('Asia/Ho_Chi_Minh', now())::date);
  if actor_role is null or actor_role not in ('admin', 'dev', 'smm', 'instructor') then
    raise exception 'Нет доступа к списанию минут';
  end if;
  if p_minutes is null or p_minutes <= 0 or p_date is null then
    raise exception 'Укажите положительное целое число минут и дату';
  end if;
  if p_location is null or p_location not in ('nhatrang', 'phuquoc') then
    raise exception 'Укажите точку: Нячанг или Фукуок';
  end if;
  if actor_role = 'instructor' and (
    p_instructor_id is distinct from p_actor_id
    or p_date <> timezone('Asia/Ho_Chi_Minh', now())::date
  ) then
    raise exception 'Инструктор может списывать только от своего имени за сегодня';
  end if;

  select * into sub from public.subscriptions
    where id = p_subscription_id for update;
  if not found then raise exception 'Абонемент не найден'; end if;
  if sub.status <> 'active' or (sub.expires_at is not null and sub.expires_at <= now()) then
    raise exception 'Абонемент не активен или истёк — списывать с него нельзя';
  end if;

  -- Новый snapshot ПОСЛЕ блокировки видит завершившееся конкурирующее списание.
  -- SUM в SQL не ограничен max_rows PostgREST.
  select sub.total_minutes::bigint
    + coalesce((select sum(delta_minutes) from public.subscription_adjustments
                where subscription_id = sub.id), 0)
    - coalesce((select sum(minutes_used) from public.sessions
                where subscription_id = sub.id), 0)
    into remaining;
  if p_minutes > remaining then
    raise exception 'Остаток % мин — списать % нельзя', remaining, p_minutes;
  end if;

  insert into public.sessions (client_id, subscription_id, minutes_used, amount,
    instructor_id, created_by, note, date, location)
  values (sub.client_id, sub.id, p_minutes, 0,
    p_instructor_id, p_actor_id, p_note, p_date, p_location)
  returning id into written_id;

  remaining := remaining - p_minutes;
  update public.subscriptions set status = case
    when remaining = 0 then 'used_up'::public.subscription_status
    else 'active'::public.subscription_status end
  where id = sub.id;

  -- Абонемент откатан — клиент в клубе. Уже состоящего не трогаем: дата его
  -- вступления остаётся прежней.
  if remaining = 0 then
    insert into public.memberships (client_id, since)
    values (sub.client_id, p_date::timestamp at time zone 'Asia/Ho_Chi_Minh')
    on conflict (client_id) do nothing;
  end if;

  return query select written_id, remaining;
end;
$$;

revoke all on function public.write_off_subscription(uuid, integer, date, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.write_off_subscription(uuid, integer, date, uuid, uuid, text, text)
  to service_role;

drop function if exists public.write_off_bonus_minutes(uuid, integer, date, uuid, uuid, text);

create or replace function public.write_off_bonus_minutes(
  p_client_id uuid, p_minutes integer, p_date date,
  p_instructor_id uuid, p_actor_id uuid, p_note text default null,
  p_location text default 'nhatrang'
)
returns table (session_id uuid, left_minutes bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  actor_role text;
  bonus_service uuid;
  remaining bigint;
  written_id uuid;
begin
  select u.role::text into actor_role from public.users u
  where u.id = p_actor_id
    and (u.left_at is null or u.left_at > timezone('Asia/Ho_Chi_Minh', now())::date);
  if actor_role is null or actor_role not in ('admin', 'dev', 'smm', 'instructor') then
    raise exception 'Нет доступа к списанию минут';
  end if;
  if p_minutes is null or p_minutes <= 0 or p_date is null or p_client_id is null then
    raise exception 'Укажите клиента, положительное целое число минут и дату';
  end if;
  if p_location is null or p_location not in ('nhatrang', 'phuquoc') then
    raise exception 'Укажите точку: Нячанг или Фукуок';
  end if;
  if actor_role = 'instructor' and (
    p_instructor_id is distinct from p_actor_id
    or p_date <> timezone('Asia/Ho_Chi_Minh', now())::date
  ) then
    raise exception 'Инструктор может списывать только от своего имени за сегодня';
  end if;

  select id into bonus_service from public.services where code = 'bonus-minutes';
  if bonus_service is null then
    raise exception 'Услуга «Бонусные минуты» не найдена';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bonus-minutes:' || p_client_id::text, 0));

  remaining := public.bonus_minutes_left(p_client_id);
  if p_minutes > remaining then
    raise exception 'Бонусных минут % — списать % нельзя', remaining, p_minutes;
  end if;

  insert into public.sessions (client_id, service_id, minutes_used, amount,
    instructor_id, created_by, note, date, location)
  values (p_client_id, bonus_service, p_minutes, 0,
    p_instructor_id, p_actor_id, p_note, p_date, p_location)
  returning id into written_id;

  return query select written_id, remaining - p_minutes;
end;
$$;

revoke all on function public.write_off_bonus_minutes(uuid, integer, date, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.write_off_bonus_minutes(uuid, integer, date, uuid, uuid, text, text)
  to service_role;

drop function if exists public.extend_subscription(uuid, integer, uuid, uuid, boolean);

create or replace function public.extend_subscription(
  p_subscription_id uuid, p_price integer, p_payment_method_id uuid,
  p_actor_id uuid, p_pool_share boolean default false,
  p_location text default 'nhatrang'
)
returns timestamptz
language plpgsql security definer
set search_path = public
as $$
declare
  actor_role text;
  sub public.subscriptions%rowtype;
  new_expiry timestamptz;
begin
  select u.role::text into actor_role from public.users u
  where u.id = p_actor_id
    and (u.left_at is null or u.left_at > timezone('Asia/Ho_Chi_Minh', now())::date);
  if actor_role is null or actor_role not in ('admin', 'dev', 'smm', 'instructor') then
    raise exception 'Нет доступа к продлению абонемента';
  end if;
  if p_price is null or p_price <= 0 then
    raise exception 'Цена продления должна быть больше нуля';
  end if;
  if p_payment_method_id is null then
    raise exception 'Укажите формат оплаты';
  end if;
  if p_location is null or p_location not in ('nhatrang', 'phuquoc') then
    raise exception 'Укажите точку: Нячанг или Фукуок';
  end if;

  select * into sub from public.subscriptions
    where id = p_subscription_id for update;
  if not found then raise exception 'Абонемент не найден'; end if;
  if sub.status <> 'active' or sub.expires_at is null or sub.expires_at <= now() then
    raise exception 'Абонемент не действует — продлить можно только действующий';
  end if;

  new_expiry := sub.expires_at + interval '3 months';
  update public.subscriptions set expires_at = new_expiry where id = sub.id;

  insert into public.subscription_extensions (subscription_id, price,
    payment_method_id, sold_by, pool_share, expires_before, expires_after, location)
  values (sub.id, p_price, p_payment_method_id, p_actor_id,
    coalesce(p_pool_share, false) and actor_role in ('admin', 'dev'),
    sub.expires_at, new_expiry, p_location);

  insert into public.subscription_adjustments (subscription_id, delta_minutes,
    comment, created_by)
  values (sub.id, 30, 'Бонус за продление', p_actor_id);

  return new_expiry;
end;
$$;

revoke all on function public.extend_subscription(uuid, integer, uuid, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.extend_subscription(uuid, integer, uuid, uuid, boolean, text)
  to service_role;

commit;

-- PostgREST должен увидеть новые сигнатуры функций сразу.
notify pgrst, 'reload schema';
