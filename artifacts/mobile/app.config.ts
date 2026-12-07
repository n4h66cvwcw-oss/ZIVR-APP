import type { ConfigContext, ExpoConfig } from "expo/config";
import appJson from "./app.json";
import { assertHttpsApiOrigin, API_ORIGIN_ENV } from "./utils/endpoint-config";

const ENFORCED_PROFILES = new Set(["production", "preview"]);

function enforcedBuild(): boolean {
  const profile = process.env.EAS_BUILD_PROFILE ?? "";
  const appEnv = process.env.APP_ENV ?? "";
  return ENFORCED_PROFILES.has(profile) || ENFORCED_PROFILES.has(appEnv);
}

export default (_context: ConfigContext): ExpoConfig => {
  if (enforcedBuild()) {
    assertHttpsApiOrigin(process.env[API_ORIGIN_ENV]);
  }
  return appJson.expo as ExpoConfig;
};
