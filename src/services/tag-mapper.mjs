import { readJson, slugify } from "../shared/utils.mjs";

let mappingCache;
let ignoreCache;

async function loadMapping() {
  if (!mappingCache) {
    mappingCache = await readJson("src/config/tag-mapping.json");
  }
  if (!ignoreCache) {
    ignoreCache = new Set(await readJson("src/config/tag-ignore.json"));
  }
  return { mapping: mappingCache, ignored: ignoreCache };
}

export async function mapSourceTags(sourceTags = []) {
  const { mapping, ignored } = await loadMapping();
  const mapped = [];
  const unresolved = [];
  const ignoredTags = [];

  for (const sourceTag of sourceTags) {
    if (ignored.has(sourceTag)) {
      ignoredTags.push(sourceTag);
      continue;
    }
    if (mapping[sourceTag]) {
      mapped.push(mapping[sourceTag]);
      continue;
    }
    unresolved.push(sourceTag);
  }

  return {
    sourceTags,
    mappedTags: [...new Set(["source/yinxiang", ...mapped])],
    unresolvedTags: unresolved.map((tag) => `source-tag/${slugify(tag)}`),
    ignoredTags
  };
}
