function normalizeLine(line) {
  return line.replace(/\s+/g, " ").trim();
}

function isMeaningful(line) {
  return (
    line.length >= 8 &&
    !/^#/.test(line) &&
    !/^##\s*(来源说明|核心内容|待整理)/.test(line) &&
    !/^-\s*(来源：|原笔记本：|原标签：)/.test(line)
  );
}

export function extractHighlights(markdownBody, options = {}) {
  const limit = options.limit ?? 4;
  const lines = markdownBody
    .split("\n")
    .map(normalizeLine)
    .filter(Boolean);

  const highlights = [];

  for (const line of lines) {
    if (!isMeaningful(line)) {
      continue;
    }

    if (/^##\s+/.test(line)) {
      highlights.push(line.replace(/^##\s+/, ""));
      continue;
    }

    if (/^###\s+/.test(line)) {
      highlights.push(line.replace(/^###\s+/, ""));
      continue;
    }

    if (/^- /.test(line)) {
      highlights.push(line.replace(/^- /, ""));
      continue;
    }

    if (/[。！？]$/.test(line) || line.length <= 60) {
      highlights.push(line);
    }

    if (highlights.length >= limit) {
      break;
    }
  }

  return [...new Set(highlights)].slice(0, limit);
}
