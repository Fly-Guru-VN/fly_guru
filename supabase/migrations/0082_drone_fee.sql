-- ============================================================================
-- 0082: комиссия стороннего дронщика у занятия (квест drone-commission).
-- Накатывается вручную через Supabase SQL Editor ДО деплоя кода: новый код
-- читает эти колонки в каждом денежном расчёте и без них падает.
--
-- ── Зачем ────────────────────────────────────────────────────────────────────
-- На Фукуоке работает сторонний дронщик, не сотрудник школы. Он снимает
-- клиента на тандеме или обучении, клиент платит ему напрямую, а он в тот же
-- день отдаёт школе комиссию (сейчас 100 000 ₫) с каждой съёмки. Решения
-- David от 17.12.2026:
--  • это комиссия, а не услуга и не чек клиента: sessions.amount не трогаем,
--    нячангскую услугу «Съёмка с дрона» (services.code = 'drone', 0035) тоже;
--  • все деньги школе: в котёл сменщиков, дележ дня и 1% СММ не идут;
--  • сумму ставит система по ставке на дату съёмки (lib/drone) и запоминает
--    здесь, поэтому смена ставки прошлые занятия не пересчитает;
--  • способ, которым дронщик отдал деньги, выбирают рядом с галочкой
--    (по умолчанию «Перевод»): касса дня сводится по способам оплаты.
--
-- drone_fee null = съёмки не было. Только у занятий Фукуока: проверка ниже
-- держит это и против запроса в обход интерфейса.
-- ============================================================================

begin;

set local lock_timeout = '5s';

alter table public.sessions
  add column if not exists drone_fee bigint,
  add column if not exists drone_payment_method_id uuid references public.payment_methods(id);

alter table public.sessions drop constraint if exists sessions_drone_fee_check;
-- «drone_fee is not null» во второй ветке не лишнее: без него при пустой
-- сумме и заполненном способе выражение даёт NULL, а NULL в CHECK = «прошло».
alter table public.sessions add constraint sessions_drone_fee_check check (
  (drone_fee is null and drone_payment_method_id is null)
  or (
    drone_fee is not null and drone_fee > 0
    and drone_payment_method_id is not null
    and location = 'phuquoc'
  )
);

commit;
