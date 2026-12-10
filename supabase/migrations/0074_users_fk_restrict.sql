-- 0074: строку сотрудника с историей нельзя удалить из базы.
-- Накатывается вручную через Supabase SQL Editor (как 0001–0073).
--
-- ── Зачем ────────────────────────────────────────────────────────────────────
-- Четыре таблицы ссылались на users с on delete cascade: удаление строки
-- сотрудника молча сносило его смены (с фото), отметки выплат, больничные и
-- агентскую карточку. В августе 2026 так потеряли историю одного сотрудника.
-- Правило проекта: строку users не удаляют, у уволенного удаляется только вход
-- (Supabase Auth). Теперь база сама не даст удалить строку, пока на неё
-- ссылается хоть одна из этих записей.
--
-- Что не меняется:
--   * «Удалить без истории» в «Настройках» и откат при неудачном создании
--     агента удаляют строку только без этих записей, они работают как раньше.
--   * Ссылки «кто создал / кто принял» остаются on delete set null.
--   * Удаление входа (auth.users) строку users не трогает: FK между ними нет.
--
-- FK ищем по каталогу, а не по имени: имя на проде не проверялось. Если у
-- колонки не ровно одна ссылка на users, миграция падает и ничего не меняет.
-- Повторный запуск безопасен: ограничение просто пересоздаётся тем же.

do $$
declare
  target   record;
  fk_name  text;
  fk_count int;
begin
  for target in
    select * from (values
      ('agents',         'user_id'),
      ('shifts',         'instructor_id'),
      ('salary_payouts', 'instructor_id'),
      ('sick_leaves',    'user_id')
    ) as t(tbl, col)
  loop
    select count(*), min(c.conname::text)
      into fk_count, fk_name
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f'
       and c.conrelid = format('public.%I', target.tbl)::regclass
       and c.confrelid = 'public.users'::regclass
       and cardinality(c.conkey) = 1
       and a.attname = target.col;

    if fk_count <> 1 then
      raise exception '0074: у %.% ожидалась одна ссылка на users, найдено %',
        target.tbl, target.col, fk_count;
    end if;

    execute format('alter table public.%I drop constraint %I', target.tbl, fk_name);
    execute format(
      'alter table public.%I add constraint %I foreign key (%I) references public.users(id) on delete restrict',
      target.tbl, fk_name, target.col);
  end loop;
end $$;
