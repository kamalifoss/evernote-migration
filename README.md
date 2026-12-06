# 印象笔记迁移 (Evernote Migration)

## English

A Node.js toolkit for previewing and migrating Yinxiang Biji (Evernote China) notes. It includes a CLI, an MCP stdio server, a Markdown exporter, and archive workflows that preserve original note content and attachments alongside the readable export.

**Screenshot placeholder** · Fictional note review with a Markdown export preview.

Requires Node.js 22 or newer. Python 3.9 or newer is used by the native-cache and filename utilities.

```sh
npm ci
npm run demo
npm test
python3 test/filename-cleanup.test.py
npm run mcp:stdio
```

The default fixture mode uses the synthetic notes under `fixtures/`. Copy `.env.example` to a local `.env` only to configure your own account. Set `YINXIANG_SOURCE=api`, choose sandbox or production in `YINXIANG_ENV`, and supply the credential fields for your chosen `YINXIANG_AUTH_MODE`. Keep your account details and exported notes outside version control. `npm run doctor` reports whether required fields are set.

| Option | Purpose |
| --- | --- |
| `YINXIANG_SOURCE`, `YINXIANG_ENV`, `YINXIANG_AUTH_MODE` | Source, environment and authentication mode. |
| `YINXIANG_*_TOKEN`, `YINXIANG_CONSUMER_KEY`, `YINXIANG_CONSUMER_SECRET` | Credentials for account-backed use. |
| `YINXIANG_NOTE_STORE_URL`, `YINXIANG_WEB_API_PREFIX`, `YINXIANG_OAUTH_CALLBACK_PORT` | Service settings and local OAuth callback. |
| `YINXIANG_ENV_FILE` | Optional explicit local environment file. |
| `YINXIANG_ARCHIVE_DIR`, `YINXIANG_VAULT_DIR` | Archive and approved import roots. Defaults under project `output/`. |

Run `npm run archive:inventory`, `npm run archive:run` and `npm run archive:verify` to inventory, migrate and verify a production archive. The native-cache helper accepts the cache root, matching account key and numeric account ID as arguments. Run `python3 scripts/build-native-cache.py --help` or `python3 scripts/clean-archive-filenames.py --help` for their options. Filename cleanup previews changes by default and writes only with `--apply`.

AI agents helped develop the migration, Markdown conversion and verification workflows and exercise them with synthetic fixtures.

## 中文

提供印象笔记中国版的 CLI、MCP stdio 服务、笔记筛选和 Markdown 导出，也可将原始正文与附件归档到本地并校验。

**截图占位** · 虚构笔记的筛选和 Markdown 导出预览。

安装 Node.js 22 或更新版本后，运行 `npm ci` 和 `npm run demo` 即可用虚构笔记试用。需要连接自己的印象笔记账号时，再根据 `.env.example` 配置环境变量。归档和笔记默认写到 `output/`，可通过上表变量换目录；接入原生缓存时，需显式提供缓存目录、账号键和账号 ID。文件名整理默认只预览，传入 `--apply` 才会写入。

AI 智能体协助实现了迁移、Markdown 转换、恢复校验，并通过虚构样例验证这些流程。
