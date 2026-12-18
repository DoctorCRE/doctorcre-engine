import { startFixture } from "../scripts/fixture-http.ts";

export async function unreachableCdpEndpoint(): Promise<string> {
  const reservation = await startFixture();
  const endpoint = reservation.origin;
  await reservation.close();
  return endpoint;
}
