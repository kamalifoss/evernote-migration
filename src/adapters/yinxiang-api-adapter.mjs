import Evernote from "evernote";

import { stripHtml } from "../shared/utils.mjs";

function matchesSearchFilters(item, input = {}) {
  const notebookFilter = new Set(input.notebooks ?? []);
  const tagFilter = new Set(input.tags ?? []);
  const updatedAfter = input.updatedAfter ? Date.parse(input.updatedAfter) : null;
  const updatedBefore = input.updatedBefore ? Date.parse(input.updatedBefore) : null;
  const updatedTime = item.updated ? Date.parse(item.updated) : null;

  const matchesNotebook =
    notebookFilter.size === 0 || notebookFilter.has(item.notebook);
  const matchesTags =
    tagFilter.size === 0 || item.tags.some((tag) => tagFilter.has(tag));
  const matchesUpdatedAfter =
    updatedAfter === null || (updatedTime !== null && updatedTime >= updatedAfter);
  const matchesUpdatedBefore =
    updatedBefore === null || (updatedTime !== null && updatedTime <= updatedBefore);

  return matchesNotebook && matchesTags && matchesUpdatedAfter && matchesUpdatedBefore;
}

function tokenLooksLikeEdam(token) {
  return /^S=s\d+:U=[^:]+:E=\d+/.test(token);
}

function noteStoreLooksValid(url, env) {
  if (!url) return false;
  const expectedHost = env === "production" ? "app.yinxiang.com" : "sandbox.yinxiang.com";
  return url.startsWith(`https://${expectedHost}/`) && /\/notestore\/?$/.test(url);
}

export class YinxiangApiAdapter {
  constructor(config) {
    this.config = config;
    this.client = null;
  }

  #getEffectiveToken() {
    return this.config.accessToken || this.config.developerToken;
  }

  getPhase0Report() {
    const checks = [];
    const { source, env, authMode, consumerKey, consumerSecret, developerToken, accessToken, noteStoreUrl } = this.config;

    checks.push({
      id: "source",
      ok: source === "api",
      label: "已切换到 API 数据源",
      detail: source === "api" ? "当前将优先使用真实 API adapter。" : "仍在使用 fixture 数据源。"
    });

    checks.push({
      id: "env",
      ok: ["sandbox", "production"].includes(env),
      label: "环境配置合法",
      detail: `当前环境：${env || "未设置"}`
    });

    checks.push({
      id: "auth_mode",
      ok: ["developer_token", "oauth"].includes(authMode),
      label: "认证模式合法",
      detail: `当前认证模式：${authMode || "未设置"}`
    });

    if (authMode === "developer_token") {
      checks.push({
        id: "developer_token",
        ok: tokenLooksLikeEdam(developerToken),
        label: "Developer Token 看起来合法",
        detail: developerToken
          ? "已提供 token，格式检查已完成。"
          : "尚未提供 developer token。"
      });
    }

    if (authMode === "oauth") {
      checks.push({
        id: "consumer_key",
        ok: Boolean(consumerKey),
        label: "Consumer Key 已配置",
        detail: consumerKey ? "已配置。" : "尚未提供。"
      });
      checks.push({
        id: "consumer_secret",
        ok: Boolean(consumerSecret),
        label: "Consumer Secret 已配置",
        detail: consumerSecret ? "已配置。" : "尚未提供。"
      });
      checks.push({
        id: "access_token",
        ok: tokenLooksLikeEdam(accessToken),
        label: "OAuth Access Token 看起来合法",
        detail: accessToken ? "已配置 access token。" : "尚未提供 access token。"
      });
    }

    checks.push({
      id: "effective_token",
      ok: tokenLooksLikeEdam(this.#getEffectiveToken()),
      label: "当前已具备可用于读取的 token",
      detail: this.#getEffectiveToken() ? "已检测到可用 token。" : "尚未检测到 developer token 或 access token。"
    });

    checks.push({
      id: "note_store_url",
      ok: !noteStoreUrl || noteStoreLooksValid(noteStoreUrl, env),
      label: "NoteStore URL 配置可接受",
      detail: noteStoreUrl
        ? `当前值：${noteStoreUrl}`
        : "未显式提供，将在 probe/getNote 时通过 UserStore.getUserUrls 自动发现。"
    });

    checks.push({
      id: "full_access_hint",
      ok: true,
      label: "已知读取权限要求",
      detail:
        "根据印象笔记开发者 FAQ，findNotes/getNote 需要具备完全访问权限的 key，否则可能返回 PERMISSION_DENIED。"
    });

    const ready = checks.every((item) => item.ok);

    return {
      ready,
      checks,
      nextActions: ready
        ? [
            "可以开始接入真实 NoteStore 调用。",
            "下一步优先验证 getNote 和基础搜索能力。"
          ]
        : [
            "先补齐缺失配置，再进入真实 API 验证。",
            "Phase 0 推荐先用 developer token 验证读取链路，后续再补 OAuth。"
          ]
    };
  }

  #assertApiReady() {
    const report = this.getPhase0Report();
    const blockingChecks = report.checks.filter(
      (item) => !item.ok && !["full_access_hint"].includes(item.id)
    );

    if (blockingChecks.length > 0) {
      const details = blockingChecks.map((item) => `${item.label}: ${item.detail}`).join(" | ");
      throw new Error(`真实 API 配置尚未就绪。${details}`);
    }
  }

  #createClient() {
    if (!this.client) {
      this.#assertApiReady();
      this.client = new Evernote.Client({
        token: this.#getEffectiveToken(),
        sandbox: this.config.env !== "production",
        china: true,
        serviceHost: this.config.env === "production" ? "app.yinxiang.com" : "sandbox.yinxiang.com"
      });
    }
    return this.client;
  }

  #getNoteStore() {
    const client = this.#createClient();
    return client.getNoteStore(this.config.noteStoreUrl || undefined);
  }

  async probeConnection() {
    this.#assertApiReady();
    const client = this.#createClient();
    const userStore = client.getUserStore();
    const userUrls = await userStore.getUserUrls();
    return {
      ok: true,
      env: this.config.env,
      serviceHost: client.serviceHost,
      noteStoreUrl: userUrls.noteStoreUrl
    };
  }

  async #listNotebooksMap() {
    const noteStore = this.#getNoteStore();
    const notebooks = await noteStore.listNotebooks();
    return new Map(notebooks.map((item) => [item.guid, item.name]));
  }

  async #listTagsMap() {
    const noteStore = this.#getNoteStore();
    const tags = await noteStore.listTags();
    return new Map(tags.map((item) => [item.guid, item.name]));
  }

  async listNotebooks() {
    try {
      const noteStore = this.#getNoteStore();
      const notebooks = await noteStore.listNotebooks();
      return notebooks.map((item) => ({
        guid: item.guid,
        name: item.name,
        noteCount: item.numNotes ?? null,
        defaultNotebook: Boolean(item.defaultNotebook)
      }));
    } catch (error) {
      throw this.#wrapApiError(error, "listNotebooks");
    }
  }

  async listTags() {
    try {
      const noteStore = this.#getNoteStore();
      const tags = await noteStore.listTags();
      return tags.map((item) => ({
        guid: item.guid,
        tag: item.name,
        parentGuid: item.parentGuid ?? ""
      }));
    } catch (error) {
      throw this.#wrapApiError(error, "listTags");
    }
  }

  #normalizeApiNote(rawNote, lookup = {}) {
    const notebook = lookup.notebookNames?.get(rawNote.notebookGuid) ?? rawNote.notebookGuid ?? "";
    const tags = (rawNote.tagGuids ?? [])
      .map((guid) => lookup.tagNames?.get(guid) ?? guid)
      .filter(Boolean);
    const images = [];
    const attachments = [];

    for (const resource of rawNote.resources ?? []) {
      const normalized = {
        guid: resource.guid,
        name: resource.attributes?.fileName ?? "",
        mime: resource.mime ?? "",
        size: resource.data?.size ?? 0
      };
      if ((resource.mime ?? "").startsWith("image/")) {
        images.push(normalized);
      } else {
        attachments.push(normalized);
      }
    }

    const contentHtml = rawNote.content ?? "";
    const contentText = stripHtml(contentHtml);

    return {
      noteId: rawNote.guid,
      title: rawNote.title ?? "",
      notebook,
      tags,
      created: new Date(rawNote.created ?? Date.now()).toISOString(),
      updated: new Date(rawNote.updated ?? Date.now()).toISOString(),
      contentHtml,
      contentText,
      attachments,
      images,
      sourceUrl: rawNote.attributes?.sourceURL ?? ""
    };
  }

  #normalizeSearchResult(metadata, lookup = {}) {
    const notebook = lookup.notebookNames?.get(metadata.notebookGuid) ?? metadata.notebookGuid ?? "";
    const tags = (metadata.tagGuids ?? [])
      .map((guid) => lookup.tagNames?.get(guid) ?? guid)
      .filter(Boolean);

    return {
      noteId: metadata.guid,
      title: metadata.title ?? "",
      notebook,
      tags,
      created: metadata.created ? new Date(metadata.created).toISOString() : "",
      updated: metadata.updated ? new Date(metadata.updated).toISOString() : "",
      snippet: "",
      hasAttachment: Boolean(metadata.largestResourceSize),
      isWebclip: Boolean(metadata.attributes?.sourceURL)
    };
  }

  #wrapApiError(error, action) {
    const message = String(error?.message ?? error);
    if (/PERMISSION_DENIED/i.test(message)) {
      return new Error(
        `${action} 调用被拒绝。根据印象笔记开发者 FAQ，findNotes/getNote 需要具备完全访问权限的 key。请确认当前 key 已获得 full access。原始错误：${message}`
      );
    }
    return new Error(`${action} 失败：${message}`);
  }

  async searchNotes(input = {}) {
    try {
      const noteStore = this.#getNoteStore();
      const notebookNames = await this.#listNotebooksMap();
      const tagNames = await this.#listTagsMap();
      const filter = new Evernote.NoteStore.NoteFilter({
        words: input.query || "",
        ascending: false
      });
      const spec = new Evernote.NoteStore.NotesMetadataResultSpec({
        includeTitle: true,
        includeCreated: true,
        includeUpdated: true,
        includeNotebookGuid: true,
        includeTagGuids: true,
        includeAttributes: true,
        includeLargestResourceSize: true
      });
      const offset = input.offset ?? 0;
      const requestedLimit = input.limit ?? 20;
      const maxNotes = Math.max(requestedLimit * 5, 50);
      const result = await noteStore.findNotesMetadata(filter, offset, maxNotes, spec);
      const items = (result.notes ?? [])
        .map((item) => this.#normalizeSearchResult(item, { notebookNames, tagNames }))
        .filter((item) => matchesSearchFilters(item, input))
        .slice(0, requestedLimit);

      return {
        total: items.length,
        items
      };
    } catch (error) {
      throw this.#wrapApiError(error, "searchNotes");
    }
  }

  async getNote(noteId) {
    try {
      const noteStore = this.#getNoteStore();
      const [notebookNames, tagNames, rawNote] = await Promise.all([
        this.#listNotebooksMap(),
        this.#listTagsMap(),
        noteStore.getNote(noteId, true, false, false, false)
      ]);

      return this.#normalizeApiNote(rawNote, { notebookNames, tagNames });
    } catch (error) {
      throw this.#wrapApiError(error, "getNote");
    }
  }
}
