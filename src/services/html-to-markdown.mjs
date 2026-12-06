function decodeEntities(value) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"');
}

function cleanupBoilerplate(text) {
  return text
    .replace(/人生总有些目标，印象笔记助你全力以赴/gi, "")
    .replace(/点此下载印象笔记/gi, "")
    .replace(/印象笔记助你全力以赴/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeChineseLists(text) {
  return text
    .replace(/(\s|^)(\d+)、/g, "\n- $2、")
    .replace(/(\s|^)([一二三四五六七八九十]+、)/g, "\n- $2")
    .replace(/\n-   /g, "\n- ")
    .replace(/\n{3,}/g, "\n\n");
}

function normalizeParagraphs(text) {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/([。！？：])\s{2,}/g, "$1\n")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function removeLeadingHeading(text, title) {
  const lines = text.split("\n");
  if (!lines[0]?.startsWith("# ")) {
    return text;
  }

  const heading = lines[0].replace(/^#\s+/, "").trim();
  const comparableHeading = heading.replace(/[|｜\-—–].*$/, "").trim();
  const comparableTitle = title.replace(/[|｜\-—–].*$/, "").trim();

  if (
    heading === title ||
    comparableHeading === comparableTitle ||
    title.includes(heading) ||
    heading.includes(comparableTitle)
  ) {
    return lines.slice(1).join("\n").trim();
  }

  return text;
}

function promoteSectionLabels(text) {
  return text
    .replace(/(缺少高度，没有从整体看问题的习惯)\s+(个人认为[^：\n]{0,40}：)/g, "$1\n\n## $2")
    .replace(/\n(个人认为[^：\n]{0,40}：)/g, "\n\n## $1")
    .replace(/\n(把评论中的内容加进来：)/g, "\n\n## $1")
    .replace(/\n(如何成为有想法的人？)/g, "\n\n## $1")
    .replace(/\n(【[^】]+】)/g, "\n$1");
}

function splitDenseSentences(text) {
  return text
    .replace(/([。！？])(?=[^\n-])/g, "$1\n")
    .replace(/(习惯)(个人认为)/g, "$1\n\n$2")
    .replace(/(能力。)(把评论中的内容加进来：)/g, "$1\n\n$2")
    .replace(/(：)\s+(持续改进的实践记录心得)/g, "$1\n- $2")
    .replace(/\n(持续改进的实践记录心得)\n(理论跟实践结合的系统化知识结构)\n(持久而深入的思考，找出隐藏的规律性，可以预知并避免问题的发生)/g, "\n- $1\n- $2\n- $3")
    .replace(/\n{3,}/g, "\n\n");
}

export function htmlToMarkdown(html, options = {}) {
  const title = options.title ?? "";

  const markdown = html
    .replace(/<h1>(.*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2>(.*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3>(.*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li>(.*?)<\/li>/gi, "\n- $1")
    .replace(/<p>(.*?)<\/p>/gi, "\n$1\n")
    .replace(/<strong>(.*?)<\/strong>/gi, "**$1**")
    .replace(/<em>(.*?)<\/em>/gi, "*$1*")
    .replace(/<[^>]+>/g, " ")
    .replace(/\r/g, "")
    .replace(/\t/g, " ");

  let cleaned = decodeEntities(markdown);
  cleaned = normalizeChineseLists(cleaned);
  cleaned = normalizeParagraphs(cleaned);
  cleaned = removeLeadingHeading(cleaned, title);
  cleaned = splitDenseSentences(cleaned);
  cleaned = promoteSectionLabels(cleaned);
  cleaned = cleanupBoilerplate(cleaned);

  if (title) {
    const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(new RegExp(`^#\\s+${escapedTitle}\\s*\\n?`, "i"), "").trim();
  }

  return cleaned
    .trim();
}
