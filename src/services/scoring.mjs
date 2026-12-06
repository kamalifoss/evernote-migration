function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function slugifyTag(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isPersonalSynthesis(note, context) {
  const combinedText = `${note.title} ${note.notebook} ${note.contentText ?? ""}`;
  const personalNotebook = /思考|复盘|写作|知识管理|规划/.test(note.notebook);
  const synthesisTitle = /思考|SOP|复盘|总结|心得|方向|反馈|经验|方法论|整理/.test(note.title);
  const textLooksOriginal = context.wordCount >= 80 && !context.isWebclip && !context.hasAttachment;
  const notCaptureShell = !/剪藏的笔记|快照|照片|截图汇总|配图/.test(note.title);

  return personalNotebook && synthesisTitle && textLooksOriginal && notCaptureShell;
}

function isDailyReflection(note, context) {
  const notebookMatch = /每日反思|日记|晨间日记|晚间反思/.test(note.notebook);
  const titleMatch = /^\d{8}$/.test(note.title) || /日反|反思/.test(note.title);
  const usableBody = context.wordCount >= 120 && !context.isWebclip && !context.hasAttachment;

  return usableBody && (notebookMatch || titleMatch || context.contentTypeHint === "raw_reflection");
}

function deriveSuggestedTags(note, context, tagMapping, options = {}) {
  const tags = new Set(tagMapping.mappedTags);
  const { personalSynthesis = false, dailyReflection = false } = options;

  tags.add(`type/${context.contentTypeHint ?? "reference"}`);

  if (/知识管理|知识库|双链|卡片盒/.test(note.title + note.contentText + note.notebook)) {
    tags.add("topic/knowledge-management");
  }
  if (personalSynthesis) {
    tags.add("topic/personal-synthesis");
  }
  if (dailyReflection) {
    tags.add("topic/daily-reflection");
  }
  if (/AI|人工智能|Agent|MCP|Obsidian/.test(note.title + note.contentText + note.notebook)) {
    if (/AI|人工智能/.test(note.title + note.contentText + note.notebook)) {
      tags.add("topic/ai");
    }
    if (/Agent/.test(note.title + note.contentText)) {
      tags.add("topic/agent");
    }
    if (/MCP/.test(note.title + note.contentText)) {
      tags.add("topic/mcp");
    }
    if (/Obsidian/.test(note.title + note.contentText)) {
      tags.add("topic/obsidian");
    }
  }

  if (/知识管理|思考|写作|复盘|规划|AI资讯|流程体系|培训体系|每日反思/.test(note.notebook)) {
    tags.add(`area/${slugifyTag(note.notebook)}`);
  }

  if (context.isWebclip) {
    tags.add("quality/needs-cleanup");
  }
  if (context.hasAttachment) {
    tags.add("quality/attachment-backed");
  }
  if (context.hasImage && context.wordCount < 80) {
    tags.add("quality/image-heavy");
  }

  for (const unresolvedTag of tagMapping.unresolvedTags) {
    tags.add(unresolvedTag);
  }

  return [...tags];
}

export function bucketFromScore(score) {
  if (score >= 80) return "A";
  if (score >= 60) return "B";
  if (score >= 40) return "C";
  return "D";
}

export function evaluateMigrationCandidate(note, context, tagMapping) {
  const titleAndTags = `${note.title} ${note.tags.join(" ")}`;
  const notebookAndTitle = `${note.notebook} ${titleAndTags}`;
  const personalSynthesis = isPersonalSynthesis(note, context);
  const dailyReflection = isDailyReflection(note, context);

  let valueScore = /总结|方案|复盘|方法|知识库|流程|体系|框架|清单/.test(notebookAndTitle) ? 30 : 14;
  let reuseScore = /AI|Obsidian|MCP|方法|方案|流程|体系|写作|知识管理|复盘/.test(notebookAndTitle) ? 24 : 10;
  let aiScore = context.isWebclip ? 8 : 18;
  let structureScore = clamp(context.structureScoreHint, 0, 15);
  let cleanupPenalty = 0;

  const reasons = [];
  const risks = [];
  const anomalyFlags = [];

  if (context.contentTypeHint === "summary") {
    reasons.push("属于总结/方案类内容，适合沉淀为长期知识");
  }
  if (context.contentTypeHint === "raw_reflection") {
    reasons.push("属于日反/原始反思沉淀，适合作为后续主题提炼的高价值原料");
  }

  if (personalSynthesis) {
    valueScore += 16;
    reuseScore += 12;
    aiScore += 8;
    reasons.push("识别为个人原创思考/总结沉淀，这类内容外部不可替代，应高优先迁移");
  }

  if (dailyReflection) {
    valueScore += 12;
    reuseScore += 10;
    aiScore += 6;
    reasons.push("识别为高价值日反原料，虽然未必已提炼成专题，但值得迁入后续加工");
  }

  if (/知识管理|写作|复盘|思考|流程体系|培训体系|AI资讯|规划|每日反思/.test(note.notebook)) {
    valueScore += 8;
    reuseScore += 6;
    reasons.push("来源笔记本与长期知识沉淀高度相关");
  }

  if (/备份|剪贴板|默认收集箱|冲突的修改/.test(note.notebook)) {
    valueScore -= 6;
    cleanupPenalty -= 6;
    risks.push("来源笔记本偏收集/备份属性，建议谨慎迁移");
  }

  if (/剪藏的笔记|快照|照片|截图汇总/.test(note.title)) {
    cleanupPenalty -= 10;
    risks.push("标题显示更像抓取或素材壳子，不像完成整理后的知识笔记");
    anomalyFlags.push("raw_capture");
  }

  if (note.tags.includes("重要")) {
    reasons.push("原始标签中包含“重要”，说明已有较高主观价值");
    valueScore += 4;
  }

  if (context.isWebclip) {
    cleanupPenalty -= 10;
    risks.push("检测到网页剪藏特征，需确认是否有足够个人整理");
    anomalyFlags.push("webclip");
  }

  if (context.hasImage && context.imageCount >= 3 && context.wordCount < 40) {
    cleanupPenalty -= 12;
    risks.push("图片较多而正文较少，主要信息可能在图片中");
    anomalyFlags.push("image_heavy");
  }

  if (context.hasImage && context.wordCount === 0) {
    cleanupPenalty -= 10;
    risks.push("正文为空且主要依赖图片，当前不适合直接迁入知识库");
    anomalyFlags.push("image_only");
  }

  if (context.hasAttachment) {
    cleanupPenalty -= 8;
    risks.push("存在附件，核心信息可能不在正文中");
    anomalyFlags.push("attachment_heavy");
  }

  if (context.wordCount > 1500) {
    risks.push("正文较长，迁入后可能需要拆分");
    anomalyFlags.push("long_note");
  }

  if (context.wordCount >= 400) {
    valueScore += 4;
    reuseScore += 4;
  }

  if (personalSynthesis && context.wordCount >= 180) {
    valueScore += 6;
    reuseScore += 4;
  }

  if (dailyReflection && context.wordCount >= 250) {
    valueScore += 4;
    reuseScore += 4;
  }

  if (context.wordCount >= 800 && !context.isWebclip) {
    aiScore += 4;
  }

  if (context.wordCount < 80 && !context.hasAttachment && !context.hasImage) {
    cleanupPenalty -= 6;
    risks.push("正文较短，知识密度可能不足");
  }

  if (/复盘|总结/.test(note.title + note.notebook) && context.wordCount < 120) {
    cleanupPenalty -= 12;
    risks.push("标题像总结/复盘，但正文较弱，建议先人工补充摘要后再迁移");
    anomalyFlags.push("weak_summary_body");
  }

  if (tagMapping.unresolvedTags.length > 0) {
    risks.push("存在未映射标签，后续可能需要人工校正");
  }

  if (reasons.length === 0) {
    reasons.push("内容具有基础保存价值，但仍需进一步筛选");
  }

  const migrationScore = clamp(
    valueScore + reuseScore + aiScore + structureScore + cleanupPenalty,
    0,
    100
  );

  return {
    noteId: note.noteId,
    title: note.title,
    migrationScore,
    bucket: bucketFromScore(migrationScore),
    valueScore,
    reuseScore,
    aiScore,
    structureScore,
    cleanupPenalty,
    reasons,
    risks,
    anomalyFlags,
    suggestedContentType: context.contentTypeHint,
    suggestedArea: note.tags.includes("课程") ? "learning" : "personal-knowledge",
    suggestedTags: deriveSuggestedTags(note, context, tagMapping, {
      personalSynthesis,
      dailyReflection
    }),
    suggestedFolder: "00 Inbox"
  };
}
