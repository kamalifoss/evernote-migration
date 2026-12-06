import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function projectPath(...parts) {
  return path.resolve(__dirname, "..", "..", ...parts);
}

export function vaultPath(...parts) {
  return path.resolve(process.env.YINXIANG_VAULT_DIR || projectPath("output", "obsidian"), ...parts);
}

export async function readJson(relativePath) {
  const fullPath = projectPath(relativePath);
  const contents = await fs.readFile(fullPath, "utf8");
  return JSON.parse(contents);
}

export async function readJsonFile(filePath) {
  const contents = await fs.readFile(filePath, "utf8");
  return JSON.parse(contents);
}

export async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

export async function writeTextFile(filePath, contents) {
  await ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, contents, "utf8");
}

export async function copyFile(fromPath, toPath) {
  await ensureDir(path.dirname(toPath));
  await fs.copyFile(fromPath, toPath);
}

export function normalizeWhitespace(value) {
  return value.replace(/\s+/g, " ").trim();
}

export function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function stripHtml(html) {
  return normalizeWhitespace(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h1|h2|h3|h4|h5|h6)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  );
}
