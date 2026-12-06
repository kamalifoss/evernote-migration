import fs from "node:fs";

function loadDotEnvFile() {
  const envPath = process.env.YINXIANG_ENV_FILE || new URL("../../.env", import.meta.url);
  if (!fs.existsSync(envPath)) {
    return;
  }

  const contents = fs.readFileSync(envPath, "utf8");
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function readEnv(name, fallback = "") {
  return (process.env[name] ?? fallback).trim();
}

export function loadRuntimeConfig() {
  loadDotEnvFile();
  return {
    source: readEnv("YINXIANG_SOURCE", "fixture"),
    env: readEnv("YINXIANG_ENV", "sandbox"),
    authMode: readEnv("YINXIANG_AUTH_MODE", "developer_token"),
    consumerKey: readEnv("YINXIANG_CONSUMER_KEY"),
    consumerSecret: readEnv("YINXIANG_CONSUMER_SECRET"),
    developerToken: readEnv("YINXIANG_DEVELOPER_TOKEN"),
    accessToken: readEnv("YINXIANG_ACCESS_TOKEN"),
    noteStoreUrl: readEnv("YINXIANG_NOTE_STORE_URL"),
    webApiPrefix: readEnv("YINXIANG_WEB_API_PREFIX"),
    oauthCallbackPort: Number(readEnv("YINXIANG_OAUTH_CALLBACK_PORT", "3967"))
  };
}

export function summarizeRuntimeConfig(config) {
  return {
    source: config.source,
    env: config.env,
    authMode: config.authMode,
    hasConsumerKey: Boolean(config.consumerKey),
    hasConsumerSecret: Boolean(config.consumerSecret),
    hasDeveloperToken: Boolean(config.developerToken),
    hasAccessToken: Boolean(config.accessToken),
    hasNoteStoreUrl: Boolean(config.noteStoreUrl),
    hasWebApiPrefix: Boolean(config.webApiPrefix),
    oauthCallbackPort: config.oauthCallbackPort
  };
}
