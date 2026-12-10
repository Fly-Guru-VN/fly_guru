"use client";

import { useState } from "react";
import { BookingModal } from "@/components/BookingModal";
import type { ServiceOption } from "@/components/BookingForm";

// Форма записи по ссылке канала (/b/…, /i/… с целью «форма записи»): та же
// модалка, что открывает кнопка «Записаться», только открыта сразу (решение
// David, 10.12.2026). Под ней настоящая главная с размытым фоном: закрыл
// форму — и ты на сайте, а не на пустой странице.
//
// Модалка рисуется ещё на сервере, поэтому видна с первого кадра, без вспышки
// главной до загрузки скриптов. Своя, а не из BookingProvider: тот открывает
// форму только из браузера.
export function LandingBookingModal({
  services,
  defaultServiceId,
}: {
  services: ServiceOption[];
  defaultServiceId?: string;
}) {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <BookingModal
      services={services}
      defaultServiceId={defaultServiceId}
      onClose={() => setOpen(false)}
    />
  );
}
