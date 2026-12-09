import { formatCalendarDate, formatClock as formatWallClock } from "../../../js/visual-system.js";
import { centralToday, centralWallTime } from "../central-time.ts";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatDay(date: Date): string {
  return formatCalendarDate(centralToday(date))?.replace(/, \d{4}$/u, "") ?? "";
}

export function formatClock(date: Date): string {
  return formatWallClock(`${centralWallTime(date)}:00Z`) ?? "";
}

export function formatMoney(cents: number): string {
  return usd.format(cents / 100);
}
