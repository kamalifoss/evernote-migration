export function previewMigrationBatch(items) {
  const summary = {
    total: items.length,
    aCount: items.filter((item) => item.bucket === "A").length,
    bCount: items.filter((item) => item.bucket === "B").length,
    cCount: items.filter((item) => item.bucket === "C").length,
    dCount: items.filter((item) => item.bucket === "D").length,
    needsCleanup: items.filter((item) => item.anomalyFlags.length > 0).length
  };

  const risks = [...new Set(items.flatMap((item) => item.risks))];

  return {
    batchSummary: summary,
    items: items.map((item) => ({
      noteId: item.noteId,
      title: item.title,
      bucket: item.bucket,
      migrationScore: item.migrationScore,
      suggestedFolder: item.suggestedFolder,
      warnings: item.risks
    })),
    risks
  };
}
