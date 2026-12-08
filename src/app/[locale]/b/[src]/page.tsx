import { renderTaggedLink, taggedLinkMetadata } from "../../_tagged/TaggedLink";

// Короткая ссылка СРАЗУ НА ЗАПИСЬ: flyguru.pro/b/instagram.
//
// Просьба от 12.08.2026: рядом с обычными рекламными ссылками нужны такие, что
// ведут прямо к форме, где человек вводит данные. Годится для «Записаться» в
// шапке профиля и для кнопки под роликом.
//
// С 08.12.2026 у канала в «Материалах» есть настройка «куда ведёт»: если она
// задана, /b открывает то же, что и /i (так напечатанный QR можно перевести на
// другую страницу). Без настройки, как и раньше, форма с базовым обучением.
// Вся логика в _tagged/TaggedLink.

type Props = { params: Promise<{ locale: string; src: string }> };

export function generateMetadata(props: Props) {
  return taggedLinkMetadata(props, "b");
}

export default function TaggedBookingPage(props: Props) {
  return renderTaggedLink(props, "b");
}
