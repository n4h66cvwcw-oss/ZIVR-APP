import { assertHttpsApiOrigin, API_ORIGIN_ENV } from "../utils/endpoint-config.ts";

try {
  const origin = assertHttpsApiOrigin(process.env[API_ORIGIN_ENV]);
  process.stdout.write(origin);
} catch (error) {
  const message = error instanceof Error ? error.message : "Invalid API origin";
  console.error(message);
  process.exit(1);
}
