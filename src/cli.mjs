import { createSpike } from "./index.mjs";
import { createApiAdapterForDiagnostics } from "./adapter-factory.mjs";
import { loadRuntimeConfig, summarizeRuntimeConfig } from "./config/runtime-config.mjs";
import { startLocalOAuthFlow } from "./oauth/local-oauth.mjs";
import fs from "node:fs/promises";
import path from "node:path";

import {
  copyFile,
  ensureDir,
  projectPath,
  readJsonFile,
  vaultPath,
  writeTextFile
} from "./shared/utils.mjs";

const { tools } = createSpike();
const [, , command, arg] = process.argv;

function parseLimit(value, fallback = 10) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseReviewSearchArgs(query, rawArgs) {
  let limit = 10;
  let cursor = 0;

  if (rawArgs[0] && !rawArgs[0].startsWith("--")) {
    limit = parseLimit(rawArgs[0], 10);
    cursor = 1;
  }

  const filters = {
    query,
    limit,
    notebooks: [],
    tags: [],
    updatedAfter: "",
    updatedBefore: "",
    exportTop: 0,
    writePreviews: "",
    exportBuckets: ["A", "B"],
    minWords: 0,
    onlyPersonalSynthesis: false
  };

  while (cursor < rawArgs.length) {
    const token = rawArgs[cursor];
    const next = rawArgs[cursor + 1];

    if (token === "--notebook" && next) {
      filters.notebooks.push(next);
      cursor += 2;
      continue;
    }
    if (token === "--tag" && next) {
      filters.tags.push(next);
      cursor += 2;
      continue;
    }
    if (token === "--updated-after" && next) {
      filters.updatedAfter = next;
      cursor += 2;
      continue;
    }
    if (token === "--updated-before" && next) {
      filters.updatedBefore = next;
      cursor += 2;
      continue;
    }
    if (token === "--export-top" && next) {
      filters.exportTop = parseLimit(next, 0);
      cursor += 2;
      continue;
    }
    if (token === "--write-previews" && next) {
      filters.writePreviews = next;
      cursor += 2;
      continue;
    }
    if (token === "--export-buckets" && next) {
      filters.exportBuckets = next
        .split(",")
        .map((item) => item.trim().toUpperCase())
        .filter(Boolean);
      cursor += 2;
      continue;
    }
    if (token === "--min-bucket" && next) {
      const normalized = next.trim().toUpperCase();
      const allowedBuckets = ["A", "B", "C", "D"];
      const startIndex = allowedBuckets.indexOf(normalized);
      if (startIndex >= 0) {
        filters.exportBuckets = allowedBuckets.slice(0, startIndex + 1);
      }
      cursor += 2;
      continue;
    }
    if (token === "--min-words" && next) {
      filters.minWords = parseLimit(next, 0);
      cursor += 2;
      continue;
    }
    if (token === "--only-personal-synthesis") {
      filters.onlyPersonalSynthesis = true;
      cursor += 1;
      continue;
    }
    cursor += 1;
  }

  if (filters.exportBuckets.length === 0) {
    filters.exportBuckets = ["A", "B"];
  }

  return filters;
}

function normalizeFilenameForMatch(value) {
  return value.trim().toLowerCase();
}

async function main() {
  switch (command) {
    case "doctor": {
      const config = loadRuntimeConfig();
      console.log(JSON.stringify(summarizeRuntimeConfig(config), null, 2));
      return;
    }
    case "phase0": {
      const adapter = createApiAdapterForDiagnostics();
      console.log(JSON.stringify(adapter.getPhase0Report(), null, 2));
      return;
    }
    case "probe": {
      const adapter = createApiAdapterForDiagnostics();
      const result = await adapter.probeConnection();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "oauth-start": {
      const result = await startLocalOAuthFlow();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "list": {
      const result = await tools.searchNotes({ limit: 20 });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "notebooks": {
      const result = await tools.listNotebooks();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "tags": {
      const result = await tools.listTags();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "context": {
      const result = await tools.getNoteContext({ noteId: arg });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "map-tags": {
      const sourceTags = process.argv.slice(3);
      const result = await tools.suggestTagMapping({ sourceTags });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "review-search": {
      const query = arg;
      if (!query) {
        throw new Error("请提供搜索关键词，例如：npm run review:search -- 知识管理 10 --notebook 知识管理 --export-top 3");
      }
      const filters = parseReviewSearchArgs(query, process.argv.slice(4));

      const searchResult = await tools.searchNotes(filters);
      const noteIds = searchResult.items.map((item) => item.noteId);
      const evaluation = await tools.evaluateMigrationCandidate({ noteIds });
      const filteredCandidates = evaluation.items.filter((item) => {
        if (filters.minWords > 0 && item.context.wordCount < filters.minWords) {
          return false;
        }
        if (
          filters.onlyPersonalSynthesis &&
          !item.suggestedTags.includes("topic/personal-synthesis")
        ) {
          return false;
        }
        return true;
      });
      const batchPreview = await tools.previewMigrationBatch({
        noteIds: filteredCandidates.map((item) => item.noteId)
      });
      const rankedCandidates = [...filteredCandidates].sort(
        (left, right) => right.migrationScore - left.migrationScore
      );
      const exportPreviews = [];
      const writtenFiles = [];
      let manifestPath = "";

      if (filters.exportTop > 0) {
        const exportableCandidates = rankedCandidates.filter((item) =>
          filters.exportBuckets.includes(item.bucket)
        );
        let outputDir = "";
        if (filters.writePreviews) {
          outputDir = projectPath(filters.writePreviews);
          await ensureDir(outputDir);
        }

        for (const candidate of exportableCandidates.slice(0, filters.exportTop)) {
          const exportResult = await tools.exportNoteMarkdown({ noteId: candidate.noteId });
          if (outputDir) {
            const filePath = projectPath(filters.writePreviews, exportResult.targetFilename);
            await writeTextFile(filePath, exportResult.markdown);
            writtenFiles.push(filePath);
          }
          exportPreviews.push({
            noteId: candidate.noteId,
            title: candidate.title,
            bucket: candidate.bucket,
            migrationScore: candidate.migrationScore,
            targetFilename: exportResult.targetFilename,
            targetFolder: exportResult.targetFolder,
            highlights: exportResult.highlights,
            warnings: exportResult.warnings,
            markdownPreview: exportResult.markdown.slice(0, 600)
          });
        }

        if (outputDir) {
          manifestPath = projectPath(filters.writePreviews, "manifest.json");
          await writeTextFile(
            manifestPath,
            JSON.stringify(
              {
                generatedAt: new Date().toISOString(),
                filters,
                batchSummary: batchPreview.batchSummary,
                exportPolicy: {
                  exportTop: filters.exportTop,
                  exportBuckets: filters.exportBuckets
                },
                exports: exportPreviews.map((item) => ({
                  noteId: item.noteId,
                  title: item.title,
                  bucket: item.bucket,
                  migrationScore: item.migrationScore,
                  targetFilename: item.targetFilename,
                  highlights: item.highlights,
                  warnings: item.warnings
                }))
              },
              null,
              2
            )
          );
          writtenFiles.push(manifestPath);
        }
      }

      console.log(
        JSON.stringify(
          {
            filters,
            searchTotal: searchResult.total,
            reviewedCount: rankedCandidates.length,
            batchSummary: batchPreview.batchSummary,
            candidates: rankedCandidates.map((item) => ({
              noteId: item.noteId,
              title: item.title,
              bucket: item.bucket,
              migrationScore: item.migrationScore,
              suggestedContentType: item.suggestedContentType,
              suggestedFolder: item.suggestedFolder,
              suggestedTags: item.suggestedTags,
              reasons: item.reasons,
              risks: item.risks
            })),
            exportPreviews,
            writtenFiles
          },
          null,
          2
        )
      );
      return;
    }
    case "import-approved": {
      const sourceDirArg = arg;
      if (!sourceDirArg) {
        throw new Error("请提供预览目录，例如：npm run import:approved -- output/review-previews");
      }

      const extraArgs = process.argv.slice(4);
      let destinationDir = vaultPath("inbox");
      let importAll = false;
      let selectedFiles = [];
      let cursor = 0;

      while (cursor < extraArgs.length) {
        const token = extraArgs[cursor];
        const next = extraArgs[cursor + 1];

        if (token === "--dest" && next) {
          destinationDir = path.isAbsolute(next) ? next : vaultPath(next);
          cursor += 2;
          continue;
        }
        if (token === "--files" && next) {
          selectedFiles = next
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
          cursor += 2;
          continue;
        }
        if (token === "--all") {
          importAll = true;
          cursor += 1;
          continue;
        }
        cursor += 1;
      }

      const sourceDir = projectPath(sourceDirArg);
      const manifestPath = path.join(sourceDir, "manifest.json");
      let manifest = null;
      try {
        manifest = await readJsonFile(manifestPath);
      } catch {
        manifest = null;
      }

      const exportedFromManifest =
        manifest?.exports?.map((item) => item.targetFilename).filter(Boolean) ?? [];
      const discoveredFiles = (await fs.readdir(sourceDir))
        .filter((name) => name.endsWith(".md"))
        .sort();
      const manifestNameSet = new Set(
        exportedFromManifest.map((item) => normalizeFilenameForMatch(item))
      );
      const importCandidates =
        selectedFiles.length > 0
          ? discoveredFiles.filter((name) =>
              selectedFiles
                .map((item) => normalizeFilenameForMatch(item))
                .includes(normalizeFilenameForMatch(name))
            )
          : importAll
            ? discoveredFiles
            : exportedFromManifest.length > 0
              ? discoveredFiles.filter((name) => manifestNameSet.has(normalizeFilenameForMatch(name)))
              : discoveredFiles;

      await ensureDir(destinationDir);

      const copiedFiles = [];
      for (const fileName of importCandidates) {
        const fromPath = path.join(sourceDir, fileName);
        const toPath = path.join(destinationDir, fileName);
        await copyFile(fromPath, toPath);
        copiedFiles.push({
          fileName,
          fromPath,
          toPath
        });
      }

      if (manifest) {
        const importedAt = new Date().toISOString();
        const importedNames = new Set(importCandidates);
        manifest.importedAt = importedAt;
        manifest.importDestination = destinationDir;
        manifest.importedFiles = copiedFiles.map((item) => item.fileName);
        if (Array.isArray(manifest.exports)) {
          const importedNormalizedNames = new Set(
            copiedFiles.map((item) => normalizeFilenameForMatch(item.fileName))
          );
          manifest.exports = manifest.exports.map((item) => ({
            ...item,
            approved: importedNormalizedNames.has(normalizeFilenameForMatch(item.targetFilename)),
            importedAt: importedNormalizedNames.has(normalizeFilenameForMatch(item.targetFilename))
              ? importedAt
              : item.importedAt ?? null
          }));
        }
        await writeTextFile(manifestPath, JSON.stringify(manifest, null, 2));
      }

      console.log(
        JSON.stringify(
          {
            sourceDir,
            destinationDir,
            importedCount: copiedFiles.length,
            copiedFiles
          },
          null,
          2
        )
      );
      return;
    }
    case "evaluate": {
      const result = await tools.evaluateMigrationCandidate({ noteId: arg });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "export": {
      const result = await tools.exportNoteMarkdown({ noteId: arg });
      console.log(result.markdown);
      if (result.warnings.length > 0) {
        console.error("\nWarnings:");
        for (const warning of result.warnings) {
          console.error(`- ${warning}`);
        }
      }
      return;
    }
    case "demo":
    default: {
      const search = await tools.searchNotes({ query: "知识库" });
      const first = search.items[0];
      const evaluation = await tools.evaluateMigrationCandidate({
        noteId: first.noteId
      });
      const exported = await tools.exportNoteMarkdown({ noteId: first.noteId });

      console.log("== search_notes ==");
      console.log(JSON.stringify(search, null, 2));
      console.log("\n== list_notebooks ==");
      console.log(JSON.stringify(await tools.listNotebooks(), null, 2));
      console.log("\n== get_note_context ==");
      console.log(JSON.stringify(await tools.getNoteContext({ noteId: first.noteId }), null, 2));
      console.log("\n== review_search ==");
      console.log(
        JSON.stringify(
          await (async () => {
            const reviewed = await tools.searchNotes({ query: "知识库", limit: 3 });
            const noteIds = reviewed.items.map((item) => item.noteId);
            return tools.previewMigrationBatch({ noteIds });
          })(),
          null,
          2
        )
      );
      console.log("\n== evaluate_migration_candidate ==");
      console.log(JSON.stringify(evaluation, null, 2));
      console.log("\n== export_note_markdown ==");
      console.log(exported.markdown);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
