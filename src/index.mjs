import { createAdapter } from "./adapter-factory.mjs";
import { createTools } from "./tools.mjs";

export function createSpike(options = {}) {
  const adapter = options.adapter ?? createAdapter(options);
  return {
    adapter,
    tools: createTools(adapter)
  };
}
