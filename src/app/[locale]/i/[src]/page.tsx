import { renderTaggedLink, taggedLinkMetadata } from "../../_tagged/TaggedLink";

// Короткая рекламная ссылка канала: flyguru.pro/i/instagram.
//
// Зачем: раньше в шапку профиля и в описание ролика вставляли
// «flyguru.pro/?src=instagram»: метка торчала у гостя в адресной строке и
// выглядела технической. Теперь ссылка короткая, а сама метка исчезает из
// адреса сразу после загрузки (см. LinkMark).
//
// Куда ведёт, задаёт канал в «Материалах» (08.12.2026): любая страница сайта
// или форма записи. Без настройки, как и раньше, главная. Вся логика в
// _tagged/TaggedLink, общая с /b.

type Props = { params: Promise<{ locale: string; src: string }> };

export function generateMetadata(props: Props) {
  return taggedLinkMetadata(props, "i");
}

export default function TaggedLinkPage(props: Props) {
  return renderTaggedLink(props, "i");
}
