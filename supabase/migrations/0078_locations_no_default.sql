-- 0078: снять временное умолчание 'nhatrang' с точки (квест crm-two-locations).
-- Накатывается вручную через Supabase SQL Editor ПОСЛЕ деплоя кода, который
-- передаёт точку явно (коммиты этапов 2-6). Порядок обратный обычному: старый
-- код точку не передаёт, и без умолчания каждая его запись падала бы.
--
-- ── Зачем ────────────────────────────────────────────────────────────────────
-- В 0077 умолчание стояло, чтобы старый код на проде не падал до деплоя. Теперь
-- код пишет точку сам, а умолчание стало опасным: запись, в которую точку
-- забыли передать, молча уезжала бы в деньги Нячанга. Без умолчания такая
-- запись падает с ошибкой not null, и её видно сразу (fail-closed).
--
-- ── Что меняется ─────────────────────────────────────────────────────────────
-- 1. У location восьми таблиц снимается default (not null и CHECK остаются).
-- 2. У функций списания минут, бонусных минут и продления p_location теперь
--    default null вместо 'nhatrang'. Совсем без умолчания нельзя: перед ним
--    стоят параметры с умолчанием (p_note, p_pool_share), а Postgres требует,
--    чтобы после такого параметра у всех было умолчание. null тоже fail-closed:
--    функция сама отвечает «Укажите точку», если точку не передали. Убрать
--    умолчание у функции можно только пересозданием, поэтому drop + create.
--    Тела функций те же, что в 0077, права те же (только service_role).
--
-- Повторный запуск безопасен: drop default и drop function if exists.

begin;

-- Как в 0077: все таблицы сразу, иначе можно поймать deadlock с живым сайтом.
-- Если за 5 секунд не освободились — откат целиком, просто запустить ещё раз.
set local lock_timeout = '5s';
lock table public.bookings, public.sessions, public.shifts, public.subscriptions,
  public.subscription_extensions, public.expenses, public.salary_payouts,
  public.equipment
  in access exclusive mode;

-- ── 1. Таблицы ───────────────────────────────────────────────────────────────
alter table public.bookings alter column location drop default;
alter table public.sessions alter column location drop default;
alter table public.shifts alter column location drop default;
alter table public.subscriptions alter column location drop default;
alter table public.subscription_extensions alter column location drop default;
alter table public.expenses alter column location drop default;
alter table public.salary_payouts alter column location drop default;
alter table public.equipment alter column location drop default;

-- ── 2. Функции: p_location default null ──────────────────────────────────────
drop function if exists public.write_off_subscription(uuid, integer, date, uuid, uuid, text, text);

create or replace function public.write_off_subscription(
  p_subscription_id uuid, p_minutes integer, p_date date,
  p_instructor_id uuid, p_actor_id uuid, p_note text default null,
  p_location text default null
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

drop function if exists public.write_off_bonus_minutes(uuid, integer, date, uuid, uuid, text, text);

create or replace function public.write_off_bonus_minutes(
  p_client_id uuid, p_minutes integer, p_date date,
  p_instructor_id uuid, p_actor_id uuid, p_note text default null,
  p_location text default null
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

drop function if exists public.extend_subscription(uuid, integer, uuid, uuid, boolean, text);

create or replace function public.extend_subscription(
  p_subscription_id uuid, p_price integer, p_payment_method_id uuid,
  p_actor_id uuid, p_pool_share boolean default false,
  p_location text default null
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
