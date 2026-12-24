import { centralToday } from "./central-time.ts";

export const plannedTourDateCue = (day: string, now = new Date()) =>
  day < centralToday(now) ? "Past date — update or mark completed" : "";
