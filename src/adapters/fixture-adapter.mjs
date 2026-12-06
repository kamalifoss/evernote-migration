import { readJson, normalizeWhitespace } from "../shared/utils.mjs";

export class FixtureAdapter {
  constructor(options = {}) {
    this.fixturePath = options.fixturePath ?? "fixtures/sample-notes.json";
  }

  async #loadNotes() {
    return readJson(this.fixturePath);
  }

  async searchNotes(input = {}) {
    const notes = await this.#loadNotes();
    const query = normalizeWhitespace((input.query ?? "").toLowerCase());
    const notebooks = new Set(input.notebooks ?? []);
    const tags = new Set(input.tags ?? []);
    const updatedAfter = input.updatedAfter ? Date.parse(input.updatedAfter) : null;
    const updatedBefore = input.updatedBefore ? Date.parse(input.updatedBefore) : null;
    const limit = input.limit ?? 20;

    const items = notes.filter((note) => {
      const matchesQuery =
        !query ||
        note.title.toLowerCase().includes(query) ||
        note.contentText.toLowerCase().includes(query) ||
        note.tags.some((tag) => tag.toLowerCase().includes(query));
      const matchesNotebook =
        notebooks.size === 0 || notebooks.has(note.notebook);
      const matchesTags =
        tags.size === 0 || note.tags.some((tag) => tags.has(tag));
      const updatedTime = Date.parse(note.updated);
      const matchesUpdatedAfter =
        updatedAfter === null || updatedTime >= updatedAfter;
      const matchesUpdatedBefore =
        updatedBefore === null || updatedTime <= updatedBefore;
      return (
        matchesQuery &&
        matchesNotebook &&
        matchesTags &&
        matchesUpdatedAfter &&
        matchesUpdatedBefore
      );
    });

    return {
      total: items.length,
      items: items.slice(0, limit).map((note) => ({
        noteId: note.noteId,
        title: note.title,
        notebook: note.notebook,
        tags: note.tags,
        created: note.created,
        updated: note.updated,
        snippet: note.contentText.slice(0, 120),
        hasAttachment: note.attachments.length > 0,
        isWebclip: Boolean(note.sourceUrl)
      }))
    };
  }

  async getNote(noteId) {
    const notes = await this.#loadNotes();
    const note = notes.find((item) => item.noteId === noteId);
    if (!note) {
      throw new Error(`Note not found: ${noteId}`);
    }
    return note;
  }

  async listNotebooks() {
    const notes = await this.#loadNotes();
    const counter = new Map();

    for (const note of notes) {
      counter.set(note.notebook, (counter.get(note.notebook) ?? 0) + 1);
    }

    return [...counter.entries()].map(([name, noteCount]) => ({
      name,
      noteCount
    }));
  }

  async listTags() {
    const notes = await this.#loadNotes();
    const counter = new Map();

    for (const note of notes) {
      for (const tag of note.tags) {
        counter.set(tag, (counter.get(tag) ?? 0) + 1);
      }
    }

    return [...counter.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count);
  }
}
