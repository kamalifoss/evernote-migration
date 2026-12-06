import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { createSpike } from "./index.mjs";

function asJsonResult(data) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

export async function startMcpServer() {
  const { tools } = createSpike();
  const server = new McpServer({
    name: "yinxiang-migration-mcp",
    version: "0.1.0"
  });

  server.registerTool(
    "search_notes",
    {
      description: "搜索印象笔记候选笔记，支持关键词、笔记本、标签和更新时间过滤。",
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().positive().max(100).optional(),
        notebooks: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        updatedAfter: z.string().optional(),
        updatedBefore: z.string().optional()
      }
    },
    async (args) => asJsonResult(await tools.searchNotes(args))
  );

  server.registerTool(
    "get_note",
    {
      description: "读取单条印象笔记的完整正文、图片和元数据。",
      inputSchema: {
        noteId: z.string()
      }
    },
    async ({ noteId }) => asJsonResult(await tools.getNote({ noteId }))
  );

  server.registerTool(
    "get_note_context",
    {
      description: "提取迁移判断上下文，例如字数、图片数、附件数和内容类型提示。",
      inputSchema: {
        noteId: z.string()
      }
    },
    async ({ noteId }) => asJsonResult(await tools.getNoteContext({ noteId }))
  );

  server.registerTool(
    "list_notebooks",
    {
      description: "列出当前印象笔记账号下的笔记本。"
    },
    async () => asJsonResult(await tools.listNotebooks())
  );

  server.registerTool(
    "list_tags",
    {
      description: "列出当前印象笔记账号下的标签。"
    },
    async () => asJsonResult(await tools.listTags())
  );

  server.registerTool(
    "suggest_tag_mapping",
    {
      description: "把印象笔记原始标签映射为 Obsidian 规范标签建议。",
      inputSchema: {
        sourceTags: z.array(z.string())
      }
    },
    async ({ sourceTags }) => asJsonResult(await tools.suggestTagMapping({ sourceTags }))
  );

  server.registerTool(
    "evaluate_migration_candidate",
    {
      description: "对单条或多条笔记做迁移价值评估，输出分桶、分数、风险与建议。",
      inputSchema: {
        noteId: z.string().optional(),
        noteIds: z.array(z.string()).optional()
      }
    },
    async (args) => asJsonResult(await tools.evaluateMigrationCandidate(args))
  );

  server.registerTool(
    "preview_migration_batch",
    {
      description: "对一批笔记输出迁移批次摘要与风险汇总。",
      inputSchema: {
        noteIds: z.array(z.string())
      }
    },
    async ({ noteIds }) => asJsonResult(await tools.previewMigrationBatch({ noteIds }))
  );

  server.registerTool(
    "export_note_markdown",
    {
      description: "把单条印象笔记导出为 Obsidian 友好的 Markdown 草稿。",
      inputSchema: {
        noteId: z.string()
      }
    },
    async ({ noteId }) => asJsonResult(await tools.exportNoteMarkdown({ noteId }))
  );

  server.registerTool(
    "review_search",
    {
      description: "先搜索再批量评估候选笔记，适合主题化迁移筛选。",
      inputSchema: {
        query: z.string(),
        limit: z.number().int().positive().max(100).optional(),
        notebooks: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        updatedAfter: z.string().optional(),
        updatedBefore: z.string().optional()
      }
    },
    async ({ query, limit, notebooks, tags, updatedAfter, updatedBefore }) => {
      const searchResult = await tools.searchNotes({
        query,
        limit,
        notebooks,
        tags,
        updatedAfter,
        updatedBefore
      });
      const noteIds = searchResult.items.map((item) => item.noteId);
      const evaluation = await tools.evaluateMigrationCandidate({ noteIds });
      const batchPreview = await tools.previewMigrationBatch({ noteIds });

      return asJsonResult({
        filters: { query, limit, notebooks, tags, updatedAfter, updatedBefore },
        searchTotal: searchResult.total,
        reviewedCount: searchResult.items.length,
        batchSummary: batchPreview.batchSummary,
        candidates: evaluation.items
      });
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startMcpServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
