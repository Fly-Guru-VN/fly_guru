begin;

-- Срок жизни абонемента 6 месяцев вместо 3 (решение начальника, David
-- 12.12.2026). Повод: клиент, редко бывающий в Нячанге, откатал меньше трети,
-- а минуты сгорели через 3 месяца.
--
-- Новые продажи получают +6 месяцев в коде (lib/dates SUBSCRIPTION_MONTHS).
-- Здесь три вещи:
--   1. журнал изменений срока, которые не являются платным продлением;
--   2. ручное восстановление истёкшего абонемента админом (с причиной);
--   3. разовый пересчёт уже проданных абонементов под новое правило.
--
-- Платное продление (extend_subscription, 0062/0068: +3 месяца и +30 минут за
-- 1 000 000 ₫) НЕ меняется.
--
-- Файл можно запускать повторно: таблица и политика пересоздаются без ошибок,
-- а пересчёт пропускает уже пересчитанные абонементы (см. п. 3).

-- ── 1. Журнал ────────────────────────────────────────────────────────────────
-- kind: 'policy_6m' — разовый пересчёт этой миграцией (actor_id пуст);
--       'restore'   — ручное восстановление админом (кто, причина обязательна).
-- Деньги от срока не зависят (выручка по paid_at), поэтому денег здесь нет.
create table if not exists public.subscription_term_changes (
  id              uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  kind            text not null check (kind in ('policy_6m', 'restore')),
  status_before   public.subscription_status not null,
  status_after    public.subscription_status not null,
  expires_before  timestamptz,
  expires_after   timestamptz not null,
  reason          text not null check (length(btrim(reason)) between 1 and 500),
  -- История действий сотрудника: users не удаляем (0074), отсюда restrict.
  actor_id        uuid references public.users(id) on delete restrict,
  created_at      timestamptz not null default now(),
  check (kind = 'policy_6m' or actor_id is not null)
);

create index if not exists idx_subscription_term_changes_subscription
  on public.subscription_term_changes (subscription_id);
-- Пересчёт под правило 6 месяцев — не больше одного раза на абонемент.
create unique index if not exists uq_subscription_term_changes_policy_6m
  on public.subscription_term_changes (subscription_id) where kind = 'policy_6m';

alter table public.subscription_term_changes enable row level security;

-- Читают те же, кто видит абонементы и продления (0062). Пишут только функция
-- ниже и сам пересчёт.
drop policy if exists subscription_term_changes_select_staff
  on public.subscription_term_changes;
create policy subscription_term_changes_select_staff on public.subscription_term_changes
  for select to authenticated
  using (app_role() in ('instructor', 'smm', 'admin'));

-- ── 2. Ручное восстановление ─────────────────────────────────────────────────
-- Осознанное исключение из «истёкший не воскрешаем» (admin/actions
-- recalcSubscriptionStatus). Только admin/dev. Новый срок — не раньше завтра
-- и не позже чем через 12 месяцев по Нячангу (защита от опечатки в годе).
-- Статус — по остатку минут, как в write_off_subscription (0057).
-- Блокировка строки сериализует восстановление со списанием и повторным кликом.
create or replace function public.restore_subscription(
  p_subscription_id uuid, p_expires_at timestamptz, p_reason text, p_actor_id uuid
)
returns public.subscription_status
language plpgsql security definer
set search_path = public
as $$
declare
  actor_role text;
  sub public.subscriptions%rowtype;
  vn_today date := timezone('Asia/Ho_Chi_Minh', now())::date;
  new_day date;
  remaining bigint;
  next_status public.subscription_status;
  clean_reason text := btrim(coalesce(p_reason, ''));
begin
  select u.role::text into actor_role from public.users u
  where u.id = p_actor_id
    and (u.left_at is null or u.left_at > vn_today);
  if actor_role is null or actor_role not in ('admin', 'dev') then
    raise exception 'Восстановить абонемент может только админ';
  end if;
  if clean_reason = '' then
    raise exception 'Укажите причину восстановления';
  end if;
  if length(clean_reason) > 500 then
    raise exception 'Причина длиннее 500 символов';
  end if;
  if p_expires_at is null then
    raise exception 'Укажите новую дату окончания';
  end if;
  new_day := timezone('Asia/Ho_Chi_Minh', p_expires_at)::date;
  if new_day <= vn_today then
    raise exception 'Новая дата окончания — не раньше завтра';
  end if;
  if new_day > (vn_today + interval '12 months')::date then
    raise exception 'Новая дата окончания — не позже чем через 12 месяцев';
  end if;

  select * into sub from public.subscriptions
    where id = p_subscription_id for update;
  if not found then raise exception 'Абонемент не найден'; end if;
  if sub.status = 'cancelled' then
    raise exception 'Отменённый абонемент не восстанавливается';
  end if;
  if sub.status <> 'expired' and sub.expires_at is not null and sub.expires_at > now() then
    raise exception 'Абонемент ещё действует — восстанавливать нечего';
  end if;

  select sub.total_minutes::bigint
    + coalesce((select sum(delta_minutes) from public.subscription_adjustments
                where subscription_id = sub.id), 0)
    - coalesce((select sum(minutes_used) from public.sessions
                where subscription_id = sub.id), 0)
    into remaining;
  next_status := case when remaining > 0 then 'active' else 'used_up' end;

  update public.subscriptions
    set expires_at = p_expires_at, status = next_status
    where id = sub.id;

  insert into public.subscription_term_changes (subscription_id, kind,
    status_before, status_after, expires_before, expires_after, reason, actor_id)
  values (sub.id, 'restore', sub.status, next_status, sub.expires_at,
    p_expires_at, clean_reason, p_actor_id);

  return next_status;
end;
$$;

-- actor_id берёт сервер из getActiveAppUser, не из входящего FormData.
revoke all on function public.restore_subscription(uuid, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function public.restore_subscription(uuid, timestamptz, text, uuid)
  to service_role;

-- ── 3. Разовый пересчёт проданных абонементов ────────────────────────────────
-- Решения David 12.12.2026:
--   active / used_up → срок +3 месяца (ровно на столько вырос базовый срок;
--     платные продления уже внутри expires_at и учитываются сами), статус тот же;
--   expired → срок +3 месяца; если он ещё не наступил — восстанавливаем:
--     active, если минуты остались, иначе used_up; если и так прошёл — не трогаем;
--   cancelled → не трогаем никогда.
--
-- Защита от двойного продления:
--   а) уже пересчитанный (есть строка policy_6m) пропускаем — повторный запуск
--      ничего не изменит, уникальный индекс не даст записать второй раз;
--   б) пропускаем абонементы, у которых базовый срок (без платных продлений)
--      уже около 6 месяцев: их продал новый код. Порог 4,5 месяца — посередине
--      между старыми ~3 и новыми ~6, с запасом на разницу в днях месяца.
-- Поэтому файл безопасно накатить до деплоя и прогнать ещё раз после: второй
-- прогон подхватит продажу, оформленную старым кодом между миграцией и деплоем.
with cand as (
  select s.id, s.status, s.sold_at, s.expires_at,
    s.total_minutes::bigint
      + coalesce((select sum(a.delta_minutes) from public.subscription_adjustments a
                  where a.subscription_id = s.id), 0)
      - coalesce((select sum(x.minutes_used) from public.sessions x
                  where x.subscription_id = s.id), 0) as left_min,
    (select count(*) from public.subscription_extensions e
      where e.subscription_id = s.id)::int as ext
  from public.subscriptions s
  where s.status in ('active', 'used_up', 'expired')
    and s.expires_at is not null
    and not exists (
      select 1 from public.subscription_term_changes t
      where t.subscription_id = s.id and t.kind = 'policy_6m'
    )
),
plan as (
  select id, status as status_before, expires_at as expires_before,
    expires_at + interval '3 months' as expires_after,
    case when status = 'expired'
      then (case when left_min > 0 then 'active' else 'used_up' end)::public.subscription_status
      else status
    end as status_after
  from cand
  where expires_at - ext * interval '3 months' < sold_at + interval '4 months 15 days'
    and (status <> 'expired' or expires_at + interval '3 months' > now())
),
upd as (
  update public.subscriptions s
    set expires_at = p.expires_after, status = p.status_after
  from plan p
  where s.id = p.id
  returning s.id
)
insert into public.subscription_term_changes (subscription_id, kind,
  status_before, status_after, expires_before, expires_after, reason)
select p.id, 'policy_6m', p.status_before, p.status_after, p.expires_before,
  p.expires_after, 'Срок абонемента 6 месяцев вместо 3 (решение от 12.12.2026)'
from plan p
join upd using (id);

commit;
