-- ============================================================================
-- 0075 — согласие гостя с документами в заявке.
-- Накатывается вручную через Supabase SQL Editor, ПЕРЕД деплоем кода: форма
-- записи начнёт писать эти поля сразу после выкатки, и без колонок каждая
-- заявка с сайта падала бы с ошибкой.
--
-- ── Зачем ────────────────────────────────────────────────────────────────────
-- С этой версии сайт публикует Политику конфиденциальности и Правила катания,
-- а форма записи требует две галочки. Доказывать, что согласие было, обязан
-- оператор данных (декрет Вьетнама 356/2025, ст. 6.2), поэтому в заявке
-- остаётся, КОГДА гость согласился и с КАКИМИ версиями документов. Время
-- ставит сервер, версии берутся из констант кода (src/lib/legal.ts), а не из
-- того, что прислал браузер.
--
-- ── NULL ─────────────────────────────────────────────────────────────────────
-- Все три поля пустые у заявок до этой миграции и у заявок, которые заводят
-- агент, админ или механик из кабинета: там гость форму не заполнял. Либо
-- заполнены все три, либо ни одно: согласие без версии ничего не доказывает.
-- ============================================================================

begin;

alter table public.bookings
  add column if not exists consent_at timestamptz,
  add column if not exists privacy_version text,
  add column if not exists terms_version text;

alter table public.bookings
  drop constraint if exists bookings_consent_complete;
alter table public.bookings
  add constraint bookings_consent_complete check (
    (consent_at is null and privacy_version is null and terms_version is null)
    or (consent_at is not null and privacy_version is not null and terms_version is not null)
  );

comment on column public.bookings.consent_at is
  'Когда гость отметил согласие в форме сайта (время сервера). NULL: заявка из кабинета или до 0075.';
comment on column public.bookings.privacy_version is
  'Версия Политики конфиденциальности, с которой согласился гость.';
comment on column public.bookings.terms_version is
  'Версия Правил катания, которые принял гость.';

commit;
