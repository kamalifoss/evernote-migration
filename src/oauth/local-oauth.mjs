import http from "node:http";
import path from "node:path";
import { exec } from "node:child_process";

import Evernote from "evernote";

import { loadRuntimeConfig } from "../config/runtime-config.mjs";
import { upsertEnvValue } from "../shared/env-file.mjs";

function openBrowser(url) {
  return new Promise((resolve) => {
    exec(`open "${url}"`, () => resolve());
  });
}

function createOAuthClient(config) {
  if (!config.consumerKey || !config.consumerSecret) {
    throw new Error("缺少 YINXIANG_CONSUMER_KEY 或 YINXIANG_CONSUMER_SECRET，无法启动 OAuth。");
  }

  return new Evernote.Client({
    consumerKey: config.consumerKey,
    consumerSecret: config.consumerSecret,
    sandbox: config.env !== "production",
    china: true,
    serviceHost: config.env === "production" ? "app.yinxiang.com" : "sandbox.yinxiang.com"
  });
}

export async function startLocalOAuthFlow() {
  const config = loadRuntimeConfig();
  const client = createOAuthClient(config);
  const port = config.oauthCallbackPort || 3967;
  const callbackUrl = `http://127.0.0.1:${port}/oauth/callback`;
  const envPath = path.resolve(new URL("../../.env", import.meta.url).pathname);

  const requestToken = await new Promise((resolve, reject) => {
    client.getRequestToken(callbackUrl, (error, oauthToken, oauthTokenSecret) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ oauthToken, oauthTokenSecret });
    });
  });

  const authorizeUrl = client.getAuthorizeUrl(requestToken.oauthToken);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, callbackUrl);
    if (url.pathname !== "/oauth/callback") {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }

    const verifier = url.searchParams.get("oauth_verifier");
    if (!verifier) {
      res.statusCode = 400;
      res.end("Missing oauth_verifier");
      return;
    }

    client.getAccessToken(
      requestToken.oauthToken,
      requestToken.oauthTokenSecret,
      verifier,
      async (error, accessToken) => {
        if (error) {
          res.statusCode = 500;
          res.end(`OAuth failed: ${error.message || error}`);
          server.close();
          return;
        }

        await upsertEnvValue(envPath, "YINXIANG_SOURCE", "api");
        await upsertEnvValue(envPath, "YINXIANG_AUTH_MODE", "oauth");
        await upsertEnvValue(envPath, "YINXIANG_ACCESS_TOKEN", accessToken);

        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(`
          <h1>OAuth success</h1>
          <p>印象笔记 sandbox access token 已写入 .env。</p>
          <p>现在可以回到终端执行 <code>npm run probe</code>。</p>
        `);
        server.close();
      }
    );
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  console.log(`OAuth 回调服务已启动：${callbackUrl}`);
  console.log(`即将打开浏览器授权页面：${authorizeUrl}`);
  await openBrowser(authorizeUrl);

  return {
    callbackUrl,
    authorizeUrl
  };
}
