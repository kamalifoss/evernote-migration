function yamlValue(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => `"${String(item).replace(/"/g, '\\"')}"`).join(", ")}]`;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return String(value);
  }
  return `"${String(value ?? "").replace(/"/g, '\\"')}"`;
}

export function buildFrontmatter(note, context, evaluation) {
  return {
    title: note.title,
    source: "yinxiang",
    source_guid: note.noteId,
    source_url: note.sourceUrl ?? "",
    source_notebook: note.notebook,
    source_tags: note.tags,
    created: note.created.slice(0, 10),
    updated: note.updated.slice(0, 10),
    imported: new Date().toISOString().slice(0, 10),
    migrate_status: "inbox",
    content_type: evaluation.suggestedContentType,
    tags: evaluation.suggestedTags,
    migration_score: evaluation.migrationScore,
    has_attachment: context.hasAttachment,
    has_image: context.hasImage,
    is_webclip: context.isWebclip,
    summary: evaluation.reasons[0]
  };
}

export function renderFrontmatter(frontmatter) {
  const body = Object.entries(frontmatter)
    .map(([key, value]) => `${key}: ${yamlValue(value)}`)
    .join("\n");
  return `---\n${body}\n---`;
}
