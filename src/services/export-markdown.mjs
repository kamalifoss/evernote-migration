import { slugify } from "../shared/utils.mjs";
import { buildFrontmatter, renderFrontmatter } from "./frontmatter.mjs";
import { extractHighlights } from "./extract-highlights.mjs";
import { htmlToMarkdown } from "./html-to-markdown.mjs";

export function buildTargetFilename(title) {
  return `${slugify(title) || "untitled-note"}.md`;
}

export function exportNoteMarkdown(note, context, evaluation) {
  const frontmatter = buildFrontmatter(note, context, evaluation);
  const markdownBody = htmlToMarkdown(note.contentHtml || note.contentText || "", {
    title: note.title
  });
  const highlights = extractHighlights(markdownBody);
  const warnings = [...evaluation.risks];

  if (context.hasImage) {
    warnings.push(`检测到 ${context.imageCount} 张图片，V1 仅做占位提示`);
  }
  if (context.hasAttachment) {
    warnings.push(`检测到 ${context.attachmentCount} 个附件，V1 尚未导出附件资源`);
  }

  const markdown = [
    renderFrontmatter(frontmatter),
    "",
    `# ${note.title}`,
    "",
    "## 来源说明",
    `- 来源：印象笔记中国版`,
    `- 原笔记本：${note.notebook}`,
    `- 原标签：${note.tags.join("、") || "无"}`,
    "",
    "## 提炼",
    ...(highlights.length > 0
      ? highlights.map((item) => `- ${item}`)
      : ["- 待后续人工提炼核心观点"]),
    "",
    "## 核心内容",
    markdownBody,
    "",
    "## 待整理",
    "- 检查标签映射是否需要调整",
    "- 检查是否需要拆分、补双链或补附件说明",
    ...(warnings.length > 0 ? warnings.map((item) => `- 风险：${item}`) : [])
  ].join("\n");

  return {
    noteId: note.noteId,
    title: note.title,
    targetFilename: buildTargetFilename(note.title),
    targetFolder: evaluation.suggestedFolder,
    frontmatter,
    markdown,
    highlights,
    warnings,
    attachments: note.attachments
  };
}
