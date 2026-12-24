import { z } from "zod";
import { services } from "../../../shared/relationships-core-wire.ts";
import type { DealOriginCommand } from "../../../shared/relationships-origin-wire.ts";
import type {
  SeatAnswerCommand,
  SeatChoiceCommand,
  SeatOfferCommand,
} from "../../../shared/relationships-team-wire.ts";

// What the Engine accepts, so a made-up Engine refuses anything else the App sends.
const base = { idempotency_key: z.uuid(), version: z.string().regex(/^[0-9a-f]{64}$/), deal_id: z.guid() };
const seat = { ...base, service: z.enum(services) };
export const seatAnswerCommand = z.discriminatedUnion("answer", [
  z.strictObject({ ...seat, answer: z.literal("has_own"), provider_party_id: z.guid().optional() }),
  z.strictObject({ ...seat, answer: z.enum(["wants_names", "declined", "open"]) }),
]) satisfies z.ZodType<SeatAnswerCommand>;
export const seatOfferCommand = z.strictObject({
  ...seat,
  provider_party_ids: z.array(z.guid()).min(1).max(3),
}) satisfies z.ZodType<SeatOfferCommand>;
export const seatChoiceCommand = z.strictObject({
  ...seat,
  provider_party_id: z.guid(),
}) satisfies z.ZodType<SeatChoiceCommand>;
export const dealOriginCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("referred"),
    source_party_id: z.guid(),
    introduction_id: z.guid().optional(),
  }),
  z.strictObject({ ...base, kind: z.enum(["returning", "direct", "unknown", "disputed", "unanswered"]) }),
]) satisfies z.ZodType<DealOriginCommand>;
