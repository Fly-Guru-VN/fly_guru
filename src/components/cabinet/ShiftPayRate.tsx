import { vnToday } from "@/lib/dates";
import { nextShiftPayStep, shiftPayOn } from "@/lib/salary";
import { vnd } from "@/lib/stats";

// Сколько стоит выход по правилам, для подписей-объяснений («200 000 ₫ за
// смену по регламенту»). Ставка идёт ступенями по дате (lib/salary →
// SHIFT_PAY_STEPS), поэтому здесь сегодняшняя цифра, а если смена ставки уже
// назначена, то и она: «200 000 ₫ (с 01.02.2027: 250 000 ₫)» (пример).
// Для конкретного выхода эта подпись не годится: там shiftPayOn(дата смены).
export function ShiftPayRate() {
  const today = vnToday();
  const next = nextShiftPayStep(today);
  const from = next?.from.split("-").reverse().join(".");
  return (
    <>
      {vnd(shiftPayOn(today))}
      {next && ` (с ${from}: ${vnd(next.pay)})`}
    </>
  );
}
