import { logger } from "@/lib/logger";
import { getTargets } from "@/lib/targets";

// The browser sends only a target name. The URL is looked up here, so this
// route can't be used to call arbitrary addresses.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const target = getTargets().find((t) => t.name === body?.target);
  if (!target) {
    return Response.json({ error: "Unknown target" }, { status: 400 });
  }

  const url = `${target.url}/hello`;
  logger.info(`ddotelcaller => Calling ${url}`);
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return Response.json({ url, status: res.status, body: await res.text() });
  } catch (error) {
    logger.error(`Request to ${url} failed`, error);
    return Response.json({ url, error: "Request failed" }, { status: 502 });
  }
}
