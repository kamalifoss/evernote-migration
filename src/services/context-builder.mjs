import { stripHtml } from "../shared/utils.mjs";

export function inferContentType(note) {
  const joinedTags = note.tags.join(" ");
  const text = `${note.title} ${note.notebook} ${joinedTags} ${note.contentText ?? ""}`;

  if (note.sourceUrl || joinedTags.includes("网页剪藏")) {
    return "clipping";
  }
  if (/每日反思|日记|晨间日记|晚间反思/.test(note.notebook) || /^\d{8}$/.test(note.title)) {
    return "raw_reflection";
  }
  if (/总结|复盘|方案|误区|思考|经验|心得/.test(text)) {
    return "summary";
  }
  if (/方法|流程|指南|如何|清单|框架/.test(text)) {
    return "howto";
  }
  if (note.attachments.length > 0) {
    return "reference";
  }
  return "reference";
}

export function buildNoteContext(note) {
  const text = note.contentText?.trim() || stripHtml(note.contentHtml || "");
  const wordCount = text ? text.length : 0;
  const imageCount = note.images.length;
  const attachmentCount = note.attachments.length;
  const isWebclip = Boolean(note.sourceUrl) || note.tags.includes("网页剪藏");
  const contentTypeHint = inferContentType(note);
  const hasHeadings = note.contentHtml.includes("<h1>") || note.contentHtml.includes("<h2>") || note.contentHtml.includes("<h3>");
  const hasEnumeratedList = /1、|2、|一、|二、/.test(text);
  const structureScoreHint = hasHeadings || hasEnumeratedList ? 12 : 7;

  return {
    noteId: note.noteId,
    wordCount,
    hasAttachment: attachmentCount > 0,
    attachmentCount,
    hasImage: imageCount > 0,
    imageCount,
    isWebclip,
    contentTypeHint,
    structureScoreHint
  };
}
