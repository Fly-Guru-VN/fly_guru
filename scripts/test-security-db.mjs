// Изолированная PostgreSQL, без DATABASE_URL/.env и доступа к рабочей БД.
// FLYGURU_TEST_PG_PACKAGE — абсолютный путь к embedded-postgres/dist/index.js,
// установленному во временную папку; в зависимости приложения он не входит.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const packagePath = process.env.FLYGURU_TEST_PG_PACKAGE;
if (!packagePath) throw new Error("Укажите FLYGURU_TEST_PG_PACKAGE: см. docs/security-fixes-0055-0057.md");
const { default: EmbeddedPostgres } = await import(pathToFileURL(packagePath).href);

test("security migrations: чистая БД, RLS, телефоны и конкурентное списание", async (t) => {
  const databaseDir = await mkdtemp(join(tmpdir(), "flyguru-security-db-"));
  const pg = new EmbeddedPostgres({
    databaseDir, user: "postgres", password: randomUUID(), port: 55439,
    persistent: true, // Ничего рекурсивно не удаляем; при сбое БД доступна для разбора.
    postgresFlags: ["-h", "127.0.0.1", "-k", databaseDir],
    onLog: () => {}, onError: (error) => console.error(error),
  });
  const connections = [];
  let started = false;
  async function connect() {
    const c = pg.getPgClient("postgres", "127.0.0.1");
    await c.connect();
    connections.push(c);
    return c;
  }
  try {
    await pg.initialise();
    await pg.start();
    started = true;
    const db = await connect();
    // Минимальная инфраструктура Supabase; таблицы/политики самого проекта
    // создаются исключительно настоящими миграциями, без подмены их SQL.
    await db.query(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
      grant usage on schema auth to anon, authenticated, service_role;
      create schema storage;
      create table storage.buckets (id text primary key, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      create publication supabase_realtime;
    `);
    const migrationsDir = new URL("../supabase/migrations/", import.meta.url);
    for (const file of (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort()) {
      await db.query(await readFile(new URL(file, migrationsDir), "utf8"));
    }
    await db.query(await readFile(new URL("../supabase/seed.sql", import.meta.url), "utf8"));
    await db.query(`grant usage on schema public to anon, authenticated, service_role;
      grant all on all tables in schema public to anon, authenticated, service_role;
      grant all on all sequences in schema public to anon, authenticated, service_role;`);
    // Прайс из seed: 13 услуг на 0057, затем 0063 (bonus-minutes) и 0065 (excursion-kid).
    assert.equal((await db.query("select count(*) from services")).rows[0].count, "15");

    const users = {};
    for (const role of ["admin", "dev", "instructor", "mechanic", "smm", "member"]) {
      users[role] = randomUUID();
      await db.query("insert into users(id,auth_id,role,name) values($1,$1,$2::text::user_role,$2::text)", [users[role], role]);
    }
    const clientId = randomUUID();
    await db.query("insert into clients(id,name,phone,source) values($1,'Клиент','+84 90 123 45 67','offline')", [clientId]);
    async function asRole(role, authId, sql, args = []) {
      assert.ok(["authenticated", "anon", "service_role"].includes(role));
      await db.query("begin");
      try {
        await db.query(`set local role ${role}`);
        await db.query("select set_config('request.jwt.claim.sub', $1, true)", [authId ?? ""]);
        const result = await db.query(sql, args);
        await db.query("commit");
        return result;
      } catch (error) { await db.query("rollback"); throw error; }
    }

    await t.test("JWT сотрудников не может писать занятия, заявки механика и расходы напрямую", async () => {
      await assert.rejects(asRole("authenticated", users.instructor,
        "insert into sessions(date,amount,instructor_id,created_by,location) values(current_date,0,$1,$1,'nhatrang')", [users.instructor]), /row-level security/);
      await assert.rejects(asRole("authenticated", users.mechanic,
        "insert into bookings(client_name,phone,location) values('Подмена','123456789','nhatrang')"), /row-level security/);
      for (const role of ["instructor", "mechanic", "smm"]) {
        await assert.rejects(asRole("authenticated", users[role],
          "insert into expenses(date,amount,created_by,location) values(current_date,100,$1,'nhatrang')", [users[role]]), /row-level security/);
        const id = randomUUID();
        await asRole("service_role", null, "insert into expenses(id,date,amount,created_by,location) values($1,current_date,100,$2,'nhatrang')", [id, users[role]]);
        assert.equal((await asRole("authenticated", users[role], "delete from expenses where id=$1", [id])).rowCount, 0);
      }
      await asRole("authenticated", users.admin, "insert into expenses(date,amount,location) values(current_date,1,'nhatrang')");
      await assert.rejects(db.query("insert into expenses(date,amount,location) values(current_date,-1,'nhatrang')"), /expenses_amount_positive/);
      await assert.rejects(db.query("insert into sessions(date,minutes_used,location) values(current_date,-10,'nhatrang')"), /sessions_minutes_positive/);
      await assert.rejects(db.query("insert into sessions(date,amount,location) values(current_date,-1,'nhatrang')"), /sessions_amount_nonnegative/);
    });

    await t.test("полный телефон: форматирование, разные страны, дубликаты, больше 1000 клиентов", async () => {
      for (const phone of ["84901234567", "+84 (90) 123-45-67", "0084901234567", "0901234567"]) {
        assert.equal((await db.query("select member_phone_key($1) as key", [phone])).rows[0].key, "84901234567");
        assert.equal((await asRole("service_role", null, "select * from find_member_client_by_phone($1)", [phone])).rows[0].id, clientId);
      }
      assert.equal((await db.query("select * from find_member_client_by_phone('+7 990 123 45 67')")).rowCount, 0);
      for (const phone of ["", "123", "+0901234567", "abc84901234567", "++84901234567"]) {
        assert.equal((await db.query("select member_phone_key($1) as key", [phone])).rows[0].key, null);
      }
      await db.query("insert into clients(name,phone,source) select 'Без телефона',null,'offline' from generate_series(1,1100)");
      await db.query("insert into clients(name,phone,source) values('Вторая страна','+7 990 123 45 67','offline')");
      assert.equal((await db.query("select * from find_member_client_by_phone('79901234567')")).rows[0].name, "Вторая страна");
      await db.query("insert into clients(name,phone,source) values('Дубликат','0901234567','offline')");
      assert.equal((await db.query("select * from find_member_client_by_phone('84901234567')")).rowCount, 2);
      await assert.rejects(asRole("authenticated", users.instructor, "select * from find_member_client_by_phone('84901234567')"), /permission denied/);
    });

    async function subscription(minutes = 60, status = "active", expired = false) {
      const id = randomUUID();
      await db.query(`insert into subscriptions(id,client_id,total_minutes,status,expires_at,location)
        values($1,$2,$3,$4, now() + case when $5 then interval '-1 day' else interval '1 day' end,'nhatrang')`,
      [id, clientId, minutes, status, expired]);
      return id;
    }
    const debitSql = `select * from write_off_subscription($1,$2,
      timezone('Asia/Ho_Chi_Minh',now())::date,$3,$4,null,'nhatrang')`;
    const debitArgs = (id, minutes, actor = users.instructor) => [id, minutes, actor, actor];

    await t.test("списание отклоняет истёкшие, отменённые и исчерпанные абонементы", async () => {
      for (const [status, expired] of [["active", true], ["expired", false], ["cancelled", false], ["used_up", false]]) {
        const id = await subscription(60, status, expired);
        await assert.rejects(asRole("service_role", null, debitSql, debitArgs(id, 10, users.admin)), /не активен или истёк/);
        assert.equal((await db.query("select count(*) from sessions where subscription_id=$1", [id])).rows[0].count, "0");
      }
    });

    await t.test("корректировки входят в остаток; офисные роли и инструктор могут списывать", async () => {
      for (const role of ["admin", "dev", "smm", "instructor"]) {
        const id = await subscription();
        await db.query("insert into subscription_adjustments(subscription_id,delta_minutes,comment) values($1,-15,'Сверка')", [id]);
        const result = await asRole("service_role", null, debitSql, debitArgs(id, 40, users[role]));
        assert.equal(result.rows[0].left_minutes, "5");
      }
    });

    await t.test("RPC закрыт для JWT; повторно проверяет роль, увольнение и автора инструктора", async () => {
      const id = await subscription();
      await assert.rejects(asRole("authenticated", users.instructor, debitSql, debitArgs(id, 10)), /permission denied/);
      await assert.rejects(asRole("anon", null, debitSql, debitArgs(id, 10)), /permission denied/);
      await assert.rejects(asRole("service_role", null, debitSql, debitArgs(id, 10, users.mechanic)), /Нет доступа/);
      await assert.rejects(asRole("service_role", null, debitSql, [id, 10, users.admin, users.instructor]), /от своего имени/);
      await db.query("update users set left_at=timezone('Asia/Ho_Chi_Minh',now())::date where id=$1", [users.instructor]);
      await assert.rejects(asRole("service_role", null, debitSql, debitArgs(id, 10)), /Нет доступа/);
      await db.query("update users set left_at=null where id=$1", [users.instructor]);
    });

    await t.test("два соединения: из 60 минут два списания по 40 пропускают только одно", async () => {
      const id = await subscription();
      const first = await connect();
      const second = await connect();
      await first.query("begin");
      assert.equal((await first.query(debitSql, debitArgs(id, 40))).rows[0].left_minutes, "20");
      let settled = false;
      const pending = second.query(debitSql, debitArgs(id, 40, users.admin))
        .then(() => { settled = true; return null; }, (error) => { settled = true; return error; });
      try {
        let blocked = false;
        for (let i = 0; i < 100 && !settled; i++) {
          const activity = await db.query("select wait_event_type from pg_stat_activity where pid=$1", [second.processID]);
          if (activity.rows[0]?.wait_event_type === "Lock") { blocked = true; break; }
          await delay(10);
        }
        assert.ok(blocked, "второе соединение должно ждать блокировку абонемента");
      } finally { await first.query("commit"); }
      assert.match((await pending)?.message ?? "", /Остаток 20 мин/);
      assert.equal((await db.query("select sum(minutes_used) from sessions where subscription_id=$1", [id])).rows[0].sum, "40");
      assert.equal((await db.query(debitSql, debitArgs(id, 20))).rows[0].left_minutes, "0");
      assert.equal((await db.query("select status from subscriptions where id=$1", [id])).rows[0].status, "used_up");
    });

    await t.test("ошибка обновления статуса откатывает и вставленное списание", async () => {
      const id = await subscription(30);
      await db.query(`create function test_reject_status() returns trigger language plpgsql as
        $$ begin raise exception 'test status failure'; end $$;
        create trigger test_reject_status before update on subscriptions
        for each row execute function test_reject_status();`);
      try {
        await assert.rejects(db.query(debitSql, debitArgs(id, 30)), /test status failure/);
        assert.equal((await db.query("select count(*) from sessions where subscription_id=$1", [id])).rows[0].count, "0");
      } finally { await db.query("drop trigger test_reject_status on subscriptions; drop function test_reject_status()"); }
    });

    await t.test("0074: строку сотрудника с историей база удалить не даёт", async () => {
      const cascade = await db.query(`select conrelid::regclass::text as tbl from pg_constraint
        where contype = 'f' and confrelid = 'public.users'::regclass and confdeltype = 'c'`);
      assert.deepEqual(cascade.rows, [], "ни одна ссылка на users не должна быть on delete cascade");

      const history = {
        "смена": "insert into shifts(instructor_id,date,location) values($1,current_date,'nhatrang')",
        "выплата": `insert into salary_payouts(instructor_id,period_from,period_to,amount,paid_on,location)
          values($1,current_date-7,current_date-1,1,current_date,'nhatrang')`,
        "больничный": "insert into sick_leaves(user_id,starts_on) values($1,current_date)",
        "агентская карточка": "insert into agents(user_id,ref_code) values($1,'T0074')",
      };
      await db.query("begin");
      try {
        for (const [what, sql] of Object.entries(history)) {
          const id = randomUUID();
          await db.query("insert into users(id,role,name) values($1,'instructor','0074')", [id]);
          await db.query(sql, [id]);
          await db.query("savepoint s");
          await assert.rejects(db.query("delete from users where id=$1", [id]),
            (error) => error.code === "23503", `${what}: удаление должно упасть с 23503`);
          await db.query("rollback to savepoint s");
        }
        const clean = randomUUID();
        await db.query("insert into users(id,role,name) values($1,'instructor','0074')", [clean]);
        assert.equal((await db.query("delete from users where id=$1", [clean])).rowCount, 1);
      } finally { await db.query("rollback"); }
    });

    await t.test("0075: согласие в заявке либо целиком, либо пусто", async () => {
      await db.query("begin");
      try {
        // Заявка из кабинета: согласия нет, все три поля пустые.
        await db.query("insert into bookings(client_name,phone,location) values('0075','0901234567','nhatrang')");
        // Заявка с сайта: время и обе версии.
        await db.query(`insert into bookings(client_name,phone,consent_at,privacy_version,terms_version,location)
          values('0075','0901234567',now(),'1.0','1.0','nhatrang')`);
        await db.query("savepoint s");
        await assert.rejects(
          db.query("insert into bookings(client_name,phone,consent_at,location) values('0075','0901234567',now(),'nhatrang')"),
          (error) => error.code === "23514", "время без версий должно упасть с 23514");
        await db.query("rollback to savepoint s");
      } finally { await db.query("rollback"); }
    });

    await t.test("0076: пересчёт под 6 месяцев, повторный прогон и ручное восстановление", async () => {
      const file = await readFile(new URL("../supabase/migrations/0076_subscription_six_months.sql", import.meta.url), "utf8");
      const client = randomUUID();
      await db.query("insert into clients(id,name,source) values($1,'0076','offline')", [client]);
      const pm = (await db.query("insert into payment_methods(name) values('0076') returning id")).rows[0].id;
      // sold/exp — смещения от now() в SQL-интервалах.
      async function sub(status, sold, exp, minutes = 60, used = 0) {
        const id = randomUUID();
        await db.query(`insert into subscriptions(id,client_id,total_minutes,status,sold_at,expires_at,location)
          values($1,$2,$3,$4,now() + $5::interval, now() + $6::interval,'nhatrang')`, [id, client, minutes, status, sold, exp]);
        if (used) await db.query(`insert into sessions(client_id,subscription_id,minutes_used,amount,date,location)
          values($1,$2,$3,0,current_date,'nhatrang')`, [client, id, used]);
        return id;
      }
      const state = async (id) => (await db.query(
        "select status::text, expires_at from subscriptions where id=$1", [id])).rows[0];
      const subs = {
        active: await sub("active", "-1 month", "2 months"),
        usedUp: await sub("used_up", "-2 months", "1 month", 60, 60),
        extended: await sub("active", "-4 months", "2 months"),
        burnedLeft: await sub("expired", "-4 months", "-1 month", 100, 40),
        burnedEmpty: await sub("expired", "-4 months", "-1 month", 60, 60),
        tooOld: await sub("expired", "-8 months", "-5 months"),
        cancelled: await sub("cancelled", "-4 months", "-1 month"),
        newRule: await sub("active", "0 days", "6 months"),
      };
      // Платное продление: срок в базе = продажа + 3 + 3 месяца.
      await db.query(`insert into subscription_extensions(subscription_id,price,payment_method_id,sold_by,expires_before,expires_after,location)
        values($1,1000000,$2,$3,now(),now(),'nhatrang')`, [subs.extended, pm, users.admin]);
      const before = {};
      for (const [k, id] of Object.entries(subs)) before[k] = await state(id);

      await db.query(file);
      const plus3 = async (id) => (await db.query(
        "select $1::timestamptz + interval '3 months' as t", [before[Object.keys(subs).find((k) => subs[k] === id)].expires_at])).rows[0].t;
      for (const [k, status] of [["active", "active"], ["usedUp", "used_up"], ["extended", "active"],
        ["burnedLeft", "active"], ["burnedEmpty", "used_up"]]) {
        const now = await state(subs[k]);
        assert.equal(now.status, status, `${k}: статус`);
        assert.equal(now.expires_at.getTime(), (await plus3(subs[k])).getTime(), `${k}: +3 месяца`);
        const log = await db.query("select status_before::text, actor_id from subscription_term_changes where subscription_id=$1 and kind='policy_6m'", [subs[k]]);
        assert.equal(log.rowCount, 1, `${k}: одна запись журнала`);
        assert.equal(log.rows[0].status_before, before[k].status);
        assert.equal(log.rows[0].actor_id, null);
      }
      for (const k of ["tooOld", "cancelled", "newRule"]) {
        assert.deepEqual(await state(subs[k]), before[k], `${k}: не тронут`);
        assert.equal((await db.query("select count(*) from subscription_term_changes where subscription_id=$1", [subs[k]])).rows[0].count, "0");
      }

      // Повторный прогон файла ничего не меняет.
      const snapshot = {};
      for (const [k, id] of Object.entries(subs)) snapshot[k] = await state(id);
      const logCount = (await db.query("select count(*) from subscription_term_changes")).rows[0].count;
      await db.query(file);
      for (const [k, id] of Object.entries(subs)) assert.deepEqual(await state(id), snapshot[k], `${k}: второй прогон`);
      assert.equal((await db.query("select count(*) from subscription_term_changes")).rows[0].count, logCount);

      // Ручное восстановление: только admin/dev, через service_role, с причиной.
      const restoreSql = "select restore_subscription($1, $2::timestamptz, $3, $4) as status";
      const inDays = async (n) => (await db.query(
        "select ((timezone('Asia/Ho_Chi_Minh', now())::date + $1::int)::text || 'T23:59:59+07:00')::timestamptz as t", [n])).rows[0].t;
      const month = await inDays(30);
      await assert.rejects(asRole("authenticated", users.admin, restoreSql, [subs.tooOld, month, "x", users.admin]), /permission denied/);
      for (const role of ["instructor", "smm", "mechanic"]) {
        await assert.rejects(asRole("service_role", null, restoreSql, [subs.tooOld, month, "x", users[role]]), /только админ/);
      }
      await assert.rejects(db.query(restoreSql, [subs.tooOld, month, "   ", users.admin]), /причину/);
      await assert.rejects(db.query(restoreSql, [subs.tooOld, await inDays(0), "x", users.admin]), /не раньше завтра/);
      await assert.rejects(db.query(restoreSql, [subs.tooOld, await inDays(400), "x", users.admin]), /не позже/);
      await assert.rejects(db.query(restoreSql, [subs.cancelled, month, "x", users.admin]), /Отменённый/);
      await assert.rejects(db.query(restoreSql, [subs.active, month, "x", users.admin]), /ещё действует/);
      assert.deepEqual(await state(subs.tooOld), before.tooOld, "отказы ничего не меняют");

      const restored = await asRole("service_role", null, restoreSql, [subs.tooOld, month, "  пилот  ", users.dev]);
      assert.equal(restored.rows[0].status, "active");
      assert.equal((await state(subs.tooOld)).expires_at.getTime(), month.getTime());
      const log = (await db.query(`select kind, status_before::text, status_after::text, expires_before, reason, actor_id
        from subscription_term_changes where subscription_id=$1`, [subs.tooOld])).rows;
      assert.equal(log.length, 1);
      assert.equal(log[0].kind, "restore");
      assert.equal(log[0].status_before, "expired");
      assert.equal(log[0].status_after, "active");
      assert.equal(log[0].expires_before.getTime(), before.tooOld.expires_at.getTime());
      assert.equal(log[0].reason, "пилот");
      assert.equal(log[0].actor_id, users.dev);
      // Истёкший без минут восстанавливается как used_up.
      const empty = await sub("expired", "-8 months", "-5 months", 60, 60);
      assert.equal((await db.query(restoreSql, [empty, month, "x", users.admin])).rows[0].status, "used_up");

      // Журнал читают роли, которые видят абонементы; писать напрямую нельзя.
      assert.ok((await asRole("authenticated", users.instructor, "select * from subscription_term_changes")).rowCount > 0);
      assert.equal((await asRole("authenticated", users.mechanic, "select * from subscription_term_changes")).rowCount, 0);
      await assert.rejects(asRole("authenticated", users.admin,
        `insert into subscription_term_changes(subscription_id,kind,status_before,status_after,expires_after,reason,actor_id)
         values($1,'restore','expired','active',now(),'x',$2)`, [subs.tooOld, users.admin]), /row-level security/);
    });

    await t.test("0077: точка у записей, перенос Фукуока только при первом прогоне, функции с точкой", async () => {
      const file = await readFile(new URL("../supabase/migrations/0077_locations.sql", import.meta.url), "utf8");
      const tables = ["bookings", "sessions", "shifts", "subscriptions", "subscription_extensions",
        "expenses", "salary_payouts", "equipment"];

      // Прод до 0077: колонок нет, у оборудования уникальность по (kind, name).
      for (const tbl of [...tables, "users"]) await db.query(`alter table ${tbl} drop column location cascade`);
      await db.query("alter table equipment add constraint equipment_kind_name_key unique (kind, name)");

      const client = randomUUID();
      await db.query("insert into clients(id,name,source) values($1,'0077','offline')", [client]);
      const pm = (await db.query("insert into payment_methods(name) values('0077') returning id")).rows[0].id;
      async function subscription() {
        const id = randomUUID();
        await db.query(`insert into subscriptions(id,client_id,total_minutes,status,sold_at,expires_at)
          values($1,$2,120,'active',now(),now() + interval '6 months')`, [id, client]);
        return id;
      }
      async function session() {
        return (await db.query(`insert into sessions(client_id,amount,date) values($1,2000000,current_date)
          returning id`, [client])).rows[0].id;
      }
      async function booking(src, link = {}) {
        return (await db.query(`insert into bookings(client_name,phone,src,session_id,subscription_id)
          values('0077','0901234567',$1,$2,$3) returning id`,
          [src, link.session ?? null, link.subscription ?? null])).rows[0].id;
      }
      const pqSession = await session();
      const pqSub = await subscription();
      const ntSession = await session();
      const ntSub = await subscription();
      const b = {
        banner: await booking("phuquoc-banner", { session: pqSession }),
        flyer: await booking(" PhuQuoc-Flyer ", { subscription: pqSub }),
        ads: await booking("facebook-ads", { session: ntSession, subscription: ntSub }),
        none: await booking(null),
      };
      await db.query("insert into equipment(kind,name) values('board','Доска 0077')");

      await db.query(file);
      const loc = async (tbl, id) => (await db.query(`select location from ${tbl} where id=$1`, [id])).rows[0].location;
      assert.equal(await loc("bookings", b.banner), "phuquoc");
      assert.equal(await loc("bookings", b.flyer), "phuquoc", "метка с пробелами и в другом регистре");
      assert.equal(await loc("bookings", b.ads), "nhatrang");
      assert.equal(await loc("bookings", b.none), "nhatrang");
      assert.equal(await loc("sessions", pqSession), "phuquoc", "занятие заявки Фукуока");
      assert.equal(await loc("subscriptions", pqSub), "phuquoc", "абонемент, проданный по заявке Фукуока");
      assert.equal(await loc("sessions", ntSession), "nhatrang");
      assert.equal(await loc("subscriptions", ntSub), "nhatrang");
      for (const role of ["instructor", "mechanic"]) assert.equal(await loc("users", users[role]), "nhatrang", role);
      for (const role of ["admin", "dev", "smm", "member"]) assert.equal(await loc("users", users[role]), null, role);

      // Повторный прогон не перетирает ручную правку точки.
      await db.query("update bookings set location='nhatrang' where id=$1", [b.banner]);
      await db.query("update users set location='phuquoc' where id=$1", [users.instructor]);
      await db.query("update users set location=null where id=$1", [users.mechanic]);
      await db.query(file);
      assert.equal(await loc("bookings", b.banner), "nhatrang", "второй прогон: заявка");
      assert.equal(await loc("users", users.instructor), "phuquoc", "второй прогон: инструктор");
      assert.equal(await loc("users", users.mechanic), null, "второй прогон: механик");

      // Третьей точки нет нигде; у записей точка обязательна, у сотрудника нет.
      for (const tbl of tables) {
        const col = (await db.query(`select column_default, is_nullable from information_schema.columns
          where table_schema='public' and table_name=$1 and column_name='location'`, [tbl])).rows[0];
        assert.equal(col.is_nullable, "NO", `${tbl}: not null`);
        assert.match(col.column_default, /nhatrang/, `${tbl}: временное умолчание`);
        const check = (await db.query(`select pg_get_constraintdef(oid) as def from pg_constraint
          where conrelid=$1::regclass and conname=$2`, [tbl, `${tbl}_location_check`])).rows[0];
        assert.match(check?.def ?? "", /'nhatrang'.*'phuquoc'/, `${tbl}: CHECK на две точки`);
      }
      await assert.rejects(db.query("insert into bookings(client_name,phone,location) values('0077','0901234567','hanoi')"),
        (error) => error.code === "23514");
      await assert.rejects(db.query("update users set location='hanoi' where id=$1", [users.smm]),
        (error) => error.code === "23514");

      // Оборудование: одно имя в разных точках можно, в одной точке нельзя.
      const constraints = (await db.query("select conname from pg_constraint where conrelid='equipment'::regclass and contype='u'"))
        .rows.map((r) => r.conname);
      assert.deepEqual(constraints, ["equipment_location_kind_name_key"]);
      await db.query("insert into equipment(kind,name,location) values('board','Доска 0077','phuquoc')");
      await assert.rejects(db.query("insert into equipment(kind,name,location) values('board','Доска 0077','phuquoc')"),
        (error) => error.code === "23505");

      // У каждой функции одна сигнатура: вызов без p_location не двусмысленный.
      const overloads = (await db.query(`select proname, count(*)::int as n from pg_proc
        where proname in ('write_off_subscription','write_off_bonus_minutes','extend_subscription') group by proname`)).rows;
      assert.equal(overloads.length, 3);
      for (const o of overloads) assert.equal(o.n, 1, o.proname);

      // Списание: точка из параметра; старый вызов без неё = Нячанг; чужое значение отклоняется.
      const sub = await subscription();
      const writeOff = (args) => asRole("service_role", null, `select session_id from write_off_subscription(
        p_subscription_id => $1, p_minutes => 10, p_date => current_date, p_instructor_id => $2,
        p_actor_id => $2${args})`, [sub, users.admin]);
      const pqWrite = (await writeOff(", p_location => 'phuquoc'")).rows[0].session_id;
      assert.equal(await loc("sessions", pqWrite), "phuquoc");
      const oldWrite = (await writeOff("")).rows[0].session_id;
      assert.equal(await loc("sessions", oldWrite), "nhatrang", "старый код без точки");
      await assert.rejects(writeOff(", p_location => 'hanoi'"), /Укажите точку/);
      await assert.rejects(writeOff(", p_location => null"), /Укажите точку/);

      // Бонусные минуты: то же правило.
      await db.query(`insert into referral_rewards(referrer_type,referrer_id,client_id,reward_type,amount,status)
        values('member',$1,$1,'minutes',30,'confirmed')`, [client]);
      const bonus = (args) => asRole("service_role", null, `select session_id from write_off_bonus_minutes(
        p_client_id => $1, p_minutes => 10, p_date => current_date, p_instructor_id => $2,
        p_actor_id => $2${args})`, [client, users.admin]);
      assert.equal(await loc("sessions", (await bonus(", p_location => 'phuquoc'")).rows[0].session_id), "phuquoc");
      assert.equal(await loc("sessions", (await bonus("")).rows[0].session_id), "nhatrang");
      await assert.rejects(bonus(", p_location => 'hanoi'"), /Укажите точку/);

      // Продление: деньги ложатся в точку продажи продления.
      const extend = (args) => asRole("service_role", null, `select extend_subscription(
        p_subscription_id => $1, p_price => 1000000, p_payment_method_id => $2, p_actor_id => $3${args})`,
        [sub, pm, users.admin]);
      await extend(", p_location => 'phuquoc'");
      await extend("");
      const ext = (await db.query("select location from subscription_extensions where subscription_id=$1 order by created_at, location",
        [sub])).rows.map((r) => r.location).sort();
      assert.deepEqual(ext, ["nhatrang", "phuquoc"]);
      await assert.rejects(extend(", p_location => 'hanoi'"), /Укажите точку/);

      // Функции по-прежнему закрыты для JWT.
      await assert.rejects(asRole("authenticated", users.admin, `select * from write_off_subscription(
        p_subscription_id => $1, p_minutes => 10, p_date => current_date, p_instructor_id => $2,
        p_actor_id => $2, p_location => 'phuquoc')`, [sub, users.admin]), /permission denied/);
    });

    await t.test("0078: без умолчания точки запись без неё падает, функции требуют точку", async () => {
      const tables = ["bookings", "sessions", "shifts", "subscriptions", "subscription_extensions",
        "expenses", "salary_payouts", "equipment"];
      // Тест 0077 выше вернул временные умолчания: проверяем ровно переход 0077 → 0078.
      const file = await readFile(new URL("../supabase/migrations/0078_locations_no_default.sql", import.meta.url), "utf8");
      await db.query(file);
      await db.query(file); // повторный прогон безопасен
      for (const tbl of tables) {
        const col = (await db.query(`select column_default, is_nullable from information_schema.columns
          where table_schema='public' and table_name=$1 and column_name='location'`, [tbl])).rows[0];
        assert.equal(col.column_default, null, `${tbl}: умолчания нет`);
        assert.equal(col.is_nullable, "NO", `${tbl}: not null остался`);
      }
      await assert.rejects(db.query("insert into bookings(client_name,phone) values('0078','0901234567')"),
        (error) => error.code === "23502", "заявка без точки");
      await assert.rejects(db.query("insert into expenses(date,amount) values(current_date,1)"),
        (error) => error.code === "23502", "расход без точки");

      const overloads = (await db.query(`select proname, count(*)::int as n from pg_proc
        where proname in ('write_off_subscription','write_off_bonus_minutes','extend_subscription') group by proname`)).rows;
      assert.equal(overloads.length, 3);
      for (const o of overloads) assert.equal(o.n, 1, o.proname);

      const client = randomUUID();
      await db.query("insert into clients(id,name,source) values($1,'0078','offline')", [client]);
      const pm = (await db.query("insert into payment_methods(name) values('0078') returning id")).rows[0].id;
      const sub = randomUUID();
      await db.query(`insert into subscriptions(id,client_id,total_minutes,status,sold_at,expires_at,location)
        values($1,$2,120,'active',now(),now() + interval '6 months','phuquoc')`, [sub, client]);
      const loc = async (tbl, id) => (await db.query(`select location from ${tbl} where id=$1`, [id])).rows[0].location;

      const writeOff = (args) => asRole("service_role", null, `select session_id from write_off_subscription(
        p_subscription_id => $1, p_minutes => 10, p_date => current_date, p_instructor_id => $2,
        p_actor_id => $2${args})`, [sub, users.admin]);
      await assert.rejects(writeOff(""), /Укажите точку/, "списание без точки больше не уходит в Нячанг");
      assert.equal(await loc("sessions", (await writeOff(", p_location => 'phuquoc'")).rows[0].session_id), "phuquoc");

      await db.query(`insert into referral_rewards(referrer_type,referrer_id,client_id,reward_type,amount,status)
        values('member',$1,$1,'minutes',30,'confirmed')`, [client]);
      const bonus = (args) => asRole("service_role", null, `select session_id from write_off_bonus_minutes(
        p_client_id => $1, p_minutes => 10, p_date => current_date, p_instructor_id => $2,
        p_actor_id => $2${args})`, [client, users.admin]);
      await assert.rejects(bonus(""), /Укажите точку/);
      assert.equal(await loc("sessions", (await bonus(", p_location => 'nhatrang'")).rows[0].session_id), "nhatrang");

      const extend = (args) => asRole("service_role", null, `select extend_subscription(
        p_subscription_id => $1, p_price => 1000000, p_payment_method_id => $2, p_actor_id => $3${args})`,
        [sub, pm, users.admin]);
      await assert.rejects(extend(""), /Укажите точку/);
      await extend(", p_location => 'phuquoc'");

      // Права те же: JWT по-прежнему не может вызвать функции напрямую.
      for (const fn of ["write_off_subscription", "write_off_bonus_minutes", "extend_subscription"]) {
        const ok = (await db.query(`select has_function_privilege('authenticated', p.oid, 'execute') as a,
          has_function_privilege('service_role', p.oid, 'execute') as s from pg_proc p where proname=$1`, [fn])).rows[0];
        assert.deepEqual(ok, { a: false, s: true }, fn);
      }
    });

    await t.test("0079: старший сброшен, чей расход по автору, история точек, повторный прогон", async () => {
      const file = await readFile(new URL("../supabase/migrations/0079_senior_instructor.sql", import.meta.url), "utf8");
      // Откатываем 0079 до состояния «до миграции», чтобы проверить первый прогон.
      await db.query(`drop table if exists staff_locations;
        alter table expenses drop column if exists paid_by;
        alter table users drop column if exists no_crm_pay_from;`);
      const senior = randomUUID();
      await db.query("insert into users(id,role,name,senior,location) values($1,'instructor','0079 старший',true,'phuquoc')", [senior]);
      const both = randomUUID();
      await db.query("insert into users(id,role,name) values($1,'smm','0079 без точки')", [both]);
      const own = randomUUID();
      const shared = randomUUID();
      const nobody = randomUUID();
      await db.query("insert into expenses(id,date,amount,created_by,location) values($1,current_date,1,$2,'nhatrang')", [own, users.mechanic]);
      await db.query("insert into expenses(id,date,amount,created_by,location) values($1,current_date,1,$2,'nhatrang')", [shared, users.admin]);
      await db.query("insert into expenses(id,date,amount,location) values($1,current_date,1,'nhatrang')", [nobody]);

      await db.query(file);
      // В Supabase права на новую таблицу выдают default privileges; здесь
      // таблицу пересоздали после общего grant в начале теста.
      await db.query("grant all on staff_locations to anon, authenticated, service_role");
      const paidBy = async (id) => (await db.query("select paid_by from expenses where id=$1", [id])).rows[0].paid_by;
      assert.equal(await paidBy(own), "own", "расход механика = свои");
      assert.equal(await paidBy(shared), "shared", "расход админа = общий");
      assert.equal(await paidBy(nobody), "shared", "без автора = общий");
      assert.equal((await db.query("select count(*)::int as n from users where senior")).rows[0].n, 0, "старший снят у всех");
      const hist = async (id) => (await db.query("select location, from_day::text from staff_locations where user_id=$1", [id])).rows;
      assert.deepEqual(await hist(senior), [{ location: "phuquoc", from_day: "2000-01-01" }]);
      assert.deepEqual(await hist(both), [{ location: null, from_day: "2000-01-01" }]);
      assert.deepEqual(await hist(users.admin), [], "админу история не нужна");

      // Повторный прогон: назначенного старшего и правленую пометку не трогает.
      await db.query("update users set senior=true where id=$1", [senior]);
      await db.query("update expenses set paid_by='owner' where id=$1", [shared]);
      await db.query("insert into staff_locations(user_id,location,from_day) values($1,'nhatrang',current_date)", [senior]);
      await db.query(file);
      assert.equal((await db.query("select senior from users where id=$1", [senior])).rows[0].senior, true);
      assert.equal(await paidBy(shared), "owner");
      assert.equal((await hist(senior)).length, 2, "история не задваивается");

      await assert.rejects(db.query("insert into expenses(date,amount,location,paid_by) values(current_date,1,'nhatrang','boss')"),
        /expenses_paid_by_check/);
      await assert.rejects(db.query("insert into staff_locations(user_id,location,from_day) values($1,'hanoi',current_date)", [senior]),
        /staff_locations_location_check/);
      await assert.rejects(db.query("insert into staff_locations(user_id,location,from_day) values($1,'phuquoc',current_date)", [senior]),
        (error) => error.code === "23505", "один перевод в день");

      // RLS: сотрудники читают, писать может только сервер.
      for (const role of ["instructor", "mechanic", "smm"]) {
        assert.ok((await asRole("authenticated", users[role], "select * from staff_locations")).rowCount > 0, role);
        await assert.rejects(asRole("authenticated", users[role],
          "insert into staff_locations(user_id,location,from_day) values($1,'phuquoc',current_date + 1)", [users[role]]),
          /row-level security/, role);
      }
      assert.equal((await asRole("authenticated", users.member, "select * from staff_locations")).rowCount, 0);
      // Ссылка на users restrict (0074): сотрудника с историей точки база не удалит.
      await assert.rejects(db.query("delete from users where id=$1", [both]), (error) => error.code === "23503");
    });

    await t.test("0082: комиссия дронщика только на Фукуоке, парой со способом, повторный прогон", async () => {
      const file = await readFile(new URL("../supabase/migrations/0082_drone_fee.sql", import.meta.url), "utf8");
      await db.query(file); // повторный прогон безопасен
      const pm = (await db.query("insert into payment_methods(name) values('0082') returning id")).rows[0].id;
      const session = async (location) => (await db.query(
        "insert into sessions(date,amount,location) values(current_date,1000000,$1) returning id", [location])).rows[0].id;
      const pq = await session("phuquoc");
      const nt = await session("nhatrang");
      const mark = (id, fee, method) =>
        db.query("update sessions set drone_fee=$2, drone_payment_method_id=$3 where id=$1", [id, fee, method]);

      await mark(pq, 100000, pm);
      assert.equal((await db.query("select drone_fee from sessions where id=$1", [pq])).rows[0].drone_fee, "100000");
      await assert.rejects(mark(nt, 100000, pm), /sessions_drone_fee_check/, "на Нячанге нельзя");
      await assert.rejects(mark(pq, 100000, null), /sessions_drone_fee_check/, "без способа нельзя");
      await assert.rejects(mark(pq, null, pm), /sessions_drone_fee_check/, "способ без суммы нельзя");
      await assert.rejects(mark(pq, 0, pm), /sessions_drone_fee_check/, "ноль нельзя");
      await assert.rejects(mark(pq, -100000, pm), /sessions_drone_fee_check/, "минус нельзя");
      // Отмеченное занятие база в Нячанг не перенесёт, снятое — перенесёт.
      await assert.rejects(db.query("update sessions set location='nhatrang' where id=$1", [pq]),
        /sessions_drone_fee_check/);
      await mark(pq, null, null);
      await db.query("update sessions set location='nhatrang' where id=$1", [pq]);
      // Справочник способов: использованный дроном способ не удалить.
      await mark(nt, null, null);
      const pq2 = await session("phuquoc");
      await mark(pq2, 100000, pm);
      await assert.rejects(db.query("delete from payment_methods where id=$1", [pm]), (error) => error.code === "23503");
      // JWT сотрудников по-прежнему не пишут занятия напрямую (0055).
      assert.equal((await asRole("authenticated", users.instructor,
        "update sessions set drone_fee=200000 where id=$1", [pq2])).rowCount, 0);
    });
  } finally {
    await Promise.allSettled(connections.map((c) => c.end()));
    if (started) await pg.stop();
    console.log(`Тестовая БД остановлена; временные данные: ${databaseDir}`);
  }
});
