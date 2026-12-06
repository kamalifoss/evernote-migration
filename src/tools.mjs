import { buildNoteContext } from "./services/context-builder.mjs";
import { mapSourceTags } from "./services/tag-mapper.mjs";
import { evaluateMigrationCandidate } from "./services/scoring.mjs";
import { exportNoteMarkdown } from "./services/export-markdown.mjs";
import { previewMigrationBatch } from "./services/batch-preview.mjs";

export function createTools(adapter) {
  return {
    async searchNotes(input) {
      return adapter.searchNotes(input);
    },

    async listNotebooks() {
      if (typeof adapter.listNotebooks !== "function") {
        throw new Error("当前 adapter 不支持 listNotebooks");
      }
      return {
        items: await adapter.listNotebooks()
      };
    },

    async listTags() {
      if (typeof adapter.listTags !== "function") {
        throw new Error("当前 adapter 不支持 listTags");
      }
      return {
        items: await adapter.listTags()
      };
    },

    async getNote(input) {
      return adapter.getNote(input.noteId);
    },

    async getNoteContext(input) {
      const note = await adapter.getNote(input.noteId);
      return buildNoteContext(note);
    },

    async suggestTagMapping(input) {
      return mapSourceTags(input.sourceTags ?? []);
    },

    async evaluateMigrationCandidate(input) {
      const noteIds = input.noteIds ?? [input.noteId];
      const results = [];

      for (const noteId of noteIds) {
        const note = await adapter.getNote(noteId);
        const context = buildNoteContext(note);
        const tagMapping = await mapSourceTags(note.tags);
        const evaluation = evaluateMigrationCandidate(note, context, tagMapping);

        results.push({
          ...evaluation,
          context,
          tagMapping
        });
      }

      return {
        items: results
      };
    },

    async previewMigrationBatch(input) {
      const evaluation = await this.evaluateMigrationCandidate({
        noteIds: input.noteIds
      });
      return previewMigrationBatch(evaluation.items);
    },

    async exportNoteMarkdown(input) {
      const note = await adapter.getNote(input.noteId);
      const context = buildNoteContext(note);
      const tagMapping = await mapSourceTags(note.tags);
      const evaluation = evaluateMigrationCandidate(note, context, tagMapping);
      return exportNoteMarkdown(note, context, evaluation);
    }
  };
}
