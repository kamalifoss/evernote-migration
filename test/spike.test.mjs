import test from "node:test";
import assert from "node:assert/strict";

import { createSpike } from "../src/index.mjs";
import { FixtureAdapter } from "../src/adapters/fixture-adapter.mjs";
import { htmlToMarkdown } from "../src/services/html-to-markdown.mjs";
import { inferContentType } from "../src/services/context-builder.mjs";
import { evaluateMigrationCandidate as scoreCandidate } from "../src/services/scoring.mjs";

function createFixtureSpike() {
  return createSpike({
    adapter: new FixtureAdapter()
  });
}

test("evaluate high-value note into A bucket", async () => {
  const { tools } = createFixtureSpike();
  const result = await tools.evaluateMigrationCandidate({ noteId: "sample-note-001" });
  assert.equal(result.items[0].bucket, "A");
  assert.ok(result.items[0].migrationScore >= 80);
});

test("web clipping gets lowered score with risk", async () => {
  const { tools } = createFixtureSpike();
  const result = await tools.evaluateMigrationCandidate({ noteId: "sample-note-002" });
  assert.ok(result.items[0].migrationScore < 80);
  assert.ok(result.items[0].risks.some((item) => item.includes("网页剪藏")));
});

test("export returns frontmatter markdown", async () => {
  const { tools } = createFixtureSpike();
  const result = await tools.exportNoteMarkdown({ noteId: "sample-note-001" });
  assert.ok(result.markdown.startsWith("---"));
  assert.ok(result.markdown.includes("# 公共图书馆 AI 归档方案"));
  assert.ok(result.markdown.includes("## 提炼"));
  assert.ok(result.highlights.length > 0);
});

test("list notebooks and tags from fixture adapter", async () => {
  const { tools } = createFixtureSpike();
  const notebooks = await tools.listNotebooks();
  const tags = await tools.listTags();

  assert.ok(notebooks.items.some((item) => item.name === "AI"));
  assert.ok(tags.items.some((item) => item.tag === "AI"));
});

test("htmlToMarkdown removes duplicate heading and promotes section labels", () => {
  const html = "<h1>虚构示例：如何整理公共图书馆目录？</h1><p>第一段。</p><p>把评论中的内容加进来：</p><p>第二段。</p><p>人生总有些目标，印象笔记助你全力以赴</p>";
  const result = htmlToMarkdown(html, {
    title: "知识管理 | 虚构示例：如何整理公共图书馆目录？"
  });

  assert.ok(!result.startsWith("# 虚构示例：如何整理公共图书馆目录？"));
  assert.ok(result.includes("## 把评论中的内容加进来："));
  assert.ok(!result.includes("人生总有些目标"));
});

test("inferContentType prefers summary for knowledge-management synthesis notes", () => {
  const note = {
    title: "知识管理 | 虚构示例：如何整理公共图书馆目录？",
    notebook: "知识管理",
    tags: [],
    sourceUrl: "",
    attachments: [],
    contentText: "虚构示例：如何整理公共图书馆目录？这是一个总结与经验整理。"
  };

  assert.equal(inferContentType(note), "summary");
});

test("scoring adds semantic suggested tags for high-value knowledge note", async () => {
  const { tools } = createFixtureSpike();
  const result = await tools.evaluateMigrationCandidate({ noteId: "sample-note-001" });

  assert.ok(result.items[0].suggestedTags.includes("type/summary"));
  assert.ok(result.items[0].suggestedTags.includes("topic/ai"));
  assert.ok(result.items[0].suggestedTags.includes("topic/obsidian"));
});

test("weak review note gets caution penalty", () => {
  const note = {
    noteId: "weak-review",
    title: "虚构读书会年终复盘",
    notebook: "规划与复盘",
    tags: [],
    contentText: "今年做了不少事情。",
    contentHtml: "<p>今年做了不少事情。</p>",
    attachments: [],
    images: []
  };
  const context = {
    wordCount: 10,
    hasAttachment: false,
    attachmentCount: 0,
    hasImage: false,
    imageCount: 0,
    isWebclip: false,
    contentTypeHint: "summary",
    structureScoreHint: 8
  };
  const tagMapping = {
    mappedTags: ["source/yinxiang"],
    unresolvedTags: [],
    ignoredTags: [],
    sourceTags: []
  };

  const result = scoreCandidate(note, context, tagMapping);

  assert.ok(result.risks.some((item) => item.includes("正文较弱")));
  assert.ok(result.anomalyFlags.includes("weak_summary_body"));
});

test("personal synthesis notes get high-priority boost", () => {
  const note = {
    noteId: "personal-synthesis",
    title: "思考：虚构目录整理 SOP",
    notebook: "思考",
    tags: [],
    contentText: "这是我自己沉淀的一套个人思考 SOP，包括准备工作、问题界定、记录方式和复盘方式。",
    contentHtml: "<p>这是我自己沉淀的一套个人思考 SOP，包括准备工作、问题界定、记录方式和复盘方式。</p>",
    attachments: [],
    images: []
  };
  const context = {
    wordCount: 120,
    hasAttachment: false,
    attachmentCount: 0,
    hasImage: false,
    imageCount: 0,
    isWebclip: false,
    contentTypeHint: "summary",
    structureScoreHint: 12
  };
  const tagMapping = {
    mappedTags: ["source/yinxiang"],
    unresolvedTags: [],
    ignoredTags: [],
    sourceTags: []
  };

  const result = scoreCandidate(note, context, tagMapping);

  assert.ok(result.migrationScore >= 80);
  assert.ok(result.reasons.some((item) => item.includes("个人原创思考/总结沉淀")));
  assert.ok(result.suggestedTags.includes("topic/personal-synthesis"));
});

test("daily reflection notes get upgraded from generic material", () => {
  const note = {
    noteId: "daily-reflection",
    title: "20310105",
    notebook: "每日反思",
    tags: [],
    contentText: "虚构测试记录。今天试过两种图书归档办法，接下来会让读书会成员在同一个目录中找资料，再比较每种办法所需的时间。",
    contentHtml: "<p>虚构测试记录。今天试过两种图书归档办法，接下来会让读书会成员在同一个目录中找资料，再比较每种办法所需的时间。</p>",
    attachments: [],
    images: []
  };
  const context = {
    wordCount: 160,
    hasAttachment: false,
    attachmentCount: 0,
    hasImage: false,
    imageCount: 0,
    isWebclip: false,
    contentTypeHint: "raw_reflection",
    structureScoreHint: 12
  };
  const tagMapping = {
    mappedTags: ["source/yinxiang"],
    unresolvedTags: [],
    ignoredTags: [],
    sourceTags: []
  };

  const result = scoreCandidate(note, context, tagMapping);

  assert.ok(result.migrationScore >= 70);
  assert.ok(result.reasons.some((item) => item.includes("高价值日反原料")));
  assert.ok(result.suggestedTags.includes("topic/daily-reflection"));
});
