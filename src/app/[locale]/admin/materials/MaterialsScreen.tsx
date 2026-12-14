// Экран «Материалы» — общий для админа и СММщика (кабинет /smm). Логика одна:
// вторая копия шпаргалки с рекламными ссылками разъехалась бы в первый же день.
// Ссылок на конкретный кабинет здесь нет, поэтому базовый путь не нужен.
import { createClient } from "@/lib/supabase/server";
import { CopyLink } from "../CopyLink";
import { ConfirmSubmit } from "../ConfirmSubmit";
import { deleteMaterialAction } from "../actions";
import {
  MaterialCreateForm,
  MaterialEditForm,
  type MaterialServiceOption,
} from "./MaterialForms";
import { sortServicesByType } from "@/lib/serviceOrder";
import { BONUS_SERVICE_CODE } from "@/lib/referralTerms";
import { linkTargetLabel } from "@/lib/materialLinks";
import { LOCATION_LABELS, locationOfTag, type SchoolLocation } from "@/lib/locations";
import { PageHeader } from "@/components/cabinet/PageHeader";
import { PageNote } from "@/components/cabinet/PageNote";

// Шпаргалка владельца: готовые меченые ссылки для рекламы. Метка приклеивается
// к гостю на 30 дней (lib/attribution.ts) и приходит вместе с его заявкой —
// так видно, какой канал реально приводит людей.
//
// Ссылок на канал две (12.08.2026): «на сайт» ведёт на главную, «на запись» —
// сразу к форме, где человек вводит данные (для кнопки в шапке профиля и под
// роликом). Обе короткие: раньше раздавали «/?src=instagram», и метка торчала
// у гостя в адресной строке.
// С 08.12.2026 ссылка у канала одна (/i/<метка>), а куда она ведёт, выбирают
// в настройке канала (0073). Каналы разложены по точкам: Нячанг и Фукуок.
// Каналы живут в таблице materials (0009) — админ добавляет и правит их сам.
// Плюс реф-ссылки активных агентов — раздать не заходя в «Агентов».

interface MaterialRow {
  id: string;
  label: string;
  hint: string | null;
  src: string;
  target: string | null; // куда ведёт ссылка (0073); NULL — как раньше
}

interface AgentLinkRow {
  id: string;
  ref_code: string;
  user: { name: string } | null;
}

export async function MaterialsScreen() {
  const supabase = await createClient();
  const [materialsRes, agentsRes, servicesRes] = await Promise.all([
    supabase
      .from("materials")
      .select("id, label, hint, src, target")
      .order("created_at", { ascending: true }),
    supabase
      .from("agents")
      .select("id, ref_code, user:users!user_id(name)")
      .eq("active", true),
    // Услуги для «Форма записи»: какую выбрать заранее. Только с кодом: канал
    // хранит код (он вечный), у заведённых руками услуг его может не быть.
    supabase
      .from("services")
      .select("code, name, category")
      .eq("active", true)
      .not("code", "is", null),
  ]);

  const materials = (materialsRes.data ?? []) as MaterialRow[];
  // Бонусных минут (0063) в форме записи на сайте нет, выбирать их незачем.
  const services: MaterialServiceOption[] = sortServicesByType(servicesRes.data ?? [])
    .filter((s) => s.code !== BONUS_SERVICE_CODE)
    .map((s) => ({ code: s.code as string, name: s.name as string }));
  const serviceName = (code: string) => services.find((s) => s.code === code)?.name ?? null;
  const byLocation = (loc: SchoolLocation) =>
    materials.filter((m) => locationOfTag(m.src) === loc);
  const agents = ((agentsRes.data ?? []) as unknown as AgentLinkRow[]).sort(
    (a, b) => (a.user?.name ?? "").localeCompare(b.user?.name ?? "", "ru"),
  );

  return (
    <div>
      <PageHeader
        title="Материалы"
        hint="Готовые ссылки для рекламы"
      />
      <PageNote>Метка из ссылки держится за гостем 30 дней и видна в его заявке — так понятно, какой канал сработал. Куда ведёт ссылка, выбирается в канале и меняется в любой момент: уже напечатанный QR поведёт на новое место.</PageNote>

      {(Object.keys(LOCATION_LABELS) as SchoolLocation[]).map((loc) => {
        const list = byLocation(loc);
        return (
          <section key={loc} className="mt-4 rounded-2xl border border-line bg-surface p-4">
            <h2 className="font-bold">Каналы · {LOCATION_LABELS[loc]}</h2>
            {list.length === 0 && (
              <p className="mt-3 text-sm text-muted">
                Каналов пока нет — добавьте первый ниже.
              </p>
            )}
            <div className="mt-3 space-y-4">
              {list.map((m) => {
                const leadsTo = linkTargetLabel(m.target, serviceName);
                return (
                  <div key={m.id}>
                    <p className="text-sm font-semibold">
                      {m.label}
                      {m.hint && <span className="font-normal text-muted"> · {m.hint}</span>}
                    </p>
                    {leadsTo ? (
                      // Обе ссылки канала (/i и /b) ведут туда же; раздаём одну.
                      <div className="mt-1 space-y-1">
                        <p className="text-xs text-muted">
                          Ведёт: <span className="font-semibold text-ink">{leadsTo}</span>
                        </p>
                        <CopyLink path={`/i/${m.src}`} />
                      </div>
                    ) : (
                      // Канал заведён до 08.12.2026 и страницу ему не выбрали.
                      <div className="mt-1 space-y-1">
                        <CopyLink path={`/i/${m.src}`} note="на сайт" />
                        <CopyLink path={`/b/${m.src}`} note="на запись" />
                      </div>
                    )}
                    <details className="mt-1">
                      <summary className="cursor-pointer list-none text-xs font-semibold text-muted hover:text-primary [&::-webkit-details-marker]:hidden">
                        Править ▾
                      </summary>
                      <div className="mt-2 rounded-xl border border-line/70 p-3">
                        <MaterialEditForm material={m} services={services} />
                        <form action={deleteMaterialAction} className="mt-2">
                          <input type="hidden" name="id" value={m.id} />
                          <ConfirmSubmit
                            message={`Удалить канал «${m.label}»? Ссылка перестанет раздаваться отсюда; уже пришедшие заявки метку сохранят.`}
                            className="text-xs font-semibold text-muted transition-colors hover:text-red-500"
                          >
                            Удалить канал
                          </ConfirmSubmit>
                        </form>
                      </div>
                    </details>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-bold">Новый канал</h2>
        <p className="mt-1 text-xs text-muted">
          Выберите точку, придумайте метку и страницу — и раздавайте ссылку в
          новом месте: баннер, чат, обзорщик. Заявки с неё будут подписаны этой
          меткой, а заявки Фукуока получат бейдж «Фукуок».
        </p>
        <div className="mt-3">
          <MaterialCreateForm services={services} />
        </div>
      </section>

      {/* Блок виден, только когда есть живые агенты. */}
      {agents.length > 0 && (
      <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-bold">Ссылки агентов</h2>
        <p className="mt-1 text-xs text-muted">
          Личные ссылки активных агентов. Скидка гостю и награда агенту — по
          условиям каждого агента, они расписаны в его карточке во вкладке
          «Агенты». Записаться можно на любую услугу — на остальных цена обычная.
        </p>
        <div className="mt-3 space-y-3">
          {agents.map((a) => (
            <div key={a.id}>
              <p className="text-sm font-semibold">{a.user?.name ?? "агент"}</p>
              <div className="mt-1">
                <CopyLink path={`/r/${a.ref_code}`} />
              </div>
            </div>
          ))}
        </div>
      </section>
      )}
    </div>
  );
}
