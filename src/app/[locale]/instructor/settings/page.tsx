import { getAppUser, paysInCrm } from "@/lib/auth";
import { SettingsForm } from "./SettingsForm";
import { PageHeader } from "@/components/cabinet/PageHeader";

// Настройки профиля: отображаемое имя, фото, возраст, личная цель по ЗП
// (питает прогресс-бар на главном экране кабинета).

export default async function SettingsPage() {
  const user = await getAppUser();
  if (!user) return null; // layout уже средиректил бы; страховка для типов

  return (
    <div>
      <PageHeader
        title="Настройки"
        hint={
          paysInCrm(user)
            ? "Имя и фото видны в кабинете. Цель по ЗП — только ваша."
            : "Имя и фото видны в кабинете."
        }
      />
      <div className="mt-6">
        <SettingsForm
          name={user.name}
          photoUrl={user.photo_url}
          age={user.age}
          monthlyGoal={user.monthly_goal}
          // ЗП вне CRM (0079): цели по ЗП нет, её не с чем сравнивать.
          showGoal={paysInCrm(user)}
        />
      </div>
    </div>
  );
}
