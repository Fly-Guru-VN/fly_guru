import { getAppUser } from "@/lib/auth";
import { locationFieldProps } from "@/lib/locations";
import { viewLocation } from "@/lib/viewLocation";
import { createClient } from "@/lib/supabase/server";
import { getFullDict } from "@/lib/dictionaries";
import { getFullEquipment } from "@/lib/equipment";
import { SettingsForm } from "@/app/[locale]/instructor/settings/SettingsForm";
import { DictionaryManager } from "./DictionaryManager";
import { EquipmentManager } from "./EquipmentManager";
import { StaffManager, type StaffRow } from "./StaffManager";
import { AddStaffForm } from "./AccountControls";
import { loginLabel } from "@/lib/staffAccount";
import { employmentLabel, isFired, loadEmployees } from "@/lib/staff";
import { vnToday } from "@/lib/dates";
import { PageHeader } from "@/components/cabinet/PageHeader";
import { PageNote } from "@/components/cabinet/PageNote";

// Штат: старшинство (0033) плюс трудовой период (0036). С 01.10.2026 здесь же
// СММщики, с 02.10.2026 — механик: их тоже принимают и увольняют датами.
async function loadStaff(
  supabase: Awaited<ReturnType<typeof createClient>>,
  today: string,
): Promise<StaffRow[]> {
  const staff = await loadEmployees(supabase);
  return staff.map((m) => ({
    id: m.id,
    role: m.role,
    name: m.name || "Без имени",
    senior: m.senior,
    hiredAt: m.hiredAt,
    leftAt: m.leftAt,
    fired: isFired(m, today),
    label: employmentLabel(m, today),
    hasLogin: m.hasLogin,
    login: loginLabel(m.phone, m.email),
    phone: m.phone,
    sickLeaves: m.sickLeaves ?? [],
    noSubsShareFrom: m.noSubsShareFrom ?? null,
    location: m.location,
    noCrmPayFrom: m.noCrmPayFrom ?? null,
  }));
}

// Настройки админа: профиль (имя и фото — видны в карточке сайдбара кабинета)
// и справочники школы (пак A). Форму профиля переиспользуем инструкторскую —
// экшен updateProfileAction self-scoped (пишет строку залогиненного юзера,
// requireStaff пускает и админа). Поле «Цель по ЗП» скрыто (showGoal=false):
// у админа нет прогресс-бара.

export default async function AdminSettingsPage() {
  const user = await getAppUser();
  if (!user) return null; // layout уже средиректил бы; страховка для типов
  // Новая единица инвентаря: в режиме одной точки сразу в неё.
  const equipmentLocation = locationFieldProps(user, await viewLocation(user));

  const supabase = await createClient();
  const today = vnToday();
  const [methods, channels, equipment, staff] = await Promise.all([
    getFullDict(supabase, "payment_methods"),
    getFullDict(supabase, "booking_channels"),
    getFullEquipment(supabase),
    loadStaff(supabase, today),
  ]);

  const instructors = staff.filter((s) => s.role === "instructor");
  const smm = staff.filter((s) => s.role === "smm");
  const mechanics = staff.filter((s) => s.role === "mechanic");

  return (
    <div>
      <PageHeader
        title="Настройки"
        hint="Профиль, штат, справочники форм, инвентарь"
      />
      <PageNote>Имя и фото видны всем в кабинете. Категории расходов редактируются не здесь, а во вкладке «Расходы».</PageNote>
      <div className="mt-6">
        <SettingsForm
          name={user.name}
          photoUrl={user.photo_url}
          age={user.age}
          monthlyGoal={user.monthly_goal}
          showGoal={false}
        />
      </div>

      {/* Штат: новый сотрудник одним нажатием — строка и вход в кабинет
          (09.11.2026, раньше только скриптом из терминала). */}
      <div className="mt-8">
        <h2 className="text-xl font-bold text-ink">Штат</h2>
        <p className="mt-1 text-sm text-slate-700">
          Инструкторы, СММ и механик. Добавить человека, выдать вход, уволить.
        </p>
        <div className="mt-3">
          <AddStaffForm today={today} />
        </div>
      </div>

      {instructors.length > 0 && (
        <div className="mt-4">
          <StaffManager kind="instructor" staff={instructors} today={today} />
        </div>
      )}

      {smm.length > 0 && (
        <div className="mt-6">
          <StaffManager kind="smm" staff={smm} today={today} />
        </div>
      )}

      {mechanics.length > 0 && (
        <div className="mt-6">
          <StaffManager kind="mechanic" staff={mechanics} today={today} />
        </div>
      )}

      <div className="mt-6 space-y-3">
        <DictionaryManager
          table="payment_methods"
          title="Форматы оплаты"
          hint="Чем платил клиент. Обязателен при записи сессии, необязателен в заявке."
          placeholder="QR"
          items={methods}
        />
        <DictionaryManager
          table="booking_channels"
          title="Каналы записи"
          hint="Откуда пришёл гость. Выпадашка в «Новой заявке» и в «Записать клиента»; канал из «Материалов» добавляйте с тем же названием — тогда переходы по ссылке и записи руками сойдутся в одну строку «Источников»."
          placeholder="Instagram"
          items={channels}
        />
      </div>

      <div className="mt-6">
        <h2 className="text-lg font-bold">Инвентарь</h2>
        <p className="mt-1 text-sm text-muted">
          Доски и крылья поштучно. Из этого списка инструктор выбирает единицу,
          когда фотографирует смену при открытии и закрытии.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <EquipmentManager
            kind="board"
            title="Доски"
            hint="По одной на строку — «Доска №1», «Fanatic 5.8»…"
            placeholder="Доска №1"
            items={equipment}
            location={equipmentLocation}
          />
          <EquipmentManager
            kind="wing"
            title="Крылья"
            hint="По одному на строку — «Крыло 4.0», «Duotone Unit 5»…"
            placeholder="Крыло 4.0"
            items={equipment}
            location={equipmentLocation}
          />
        </div>
      </div>
    </div>
  );
}
