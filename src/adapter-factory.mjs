import { FixtureAdapter } from "./adapters/fixture-adapter.mjs";
import { YinxiangApiAdapter } from "./adapters/yinxiang-api-adapter.mjs";
import { loadRuntimeConfig } from "./config/runtime-config.mjs";

export function createAdapter() {
  const config = loadRuntimeConfig();

  if (config.source === "api") {
    return new YinxiangApiAdapter(config);
  }

  return new FixtureAdapter();
}

export function createApiAdapterForDiagnostics() {
  return new YinxiangApiAdapter(loadRuntimeConfig());
}
