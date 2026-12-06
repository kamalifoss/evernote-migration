import fs from "node:fs/promises";

export async function upsertEnvValue(envPath, key, value) {
  let contents = "";
  try {
    contents = await fs.readFile(envPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const lines = contents ? contents.split(/\r?\n/) : [];
  let updated = false;
  const nextLines = lines.map((line) => {
    if (line.startsWith(`${key}=`)) {
      updated = true;
      return `${key}=${value}`;
    }
    return line;
  });

  if (!updated) {
    nextLines.push(`${key}=${value}`);
  }

  const finalContents = `${nextLines.filter(Boolean).join("\n")}\n`;
  await fs.writeFile(envPath, finalContents, "utf8");
}
