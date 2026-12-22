import mammoth from "mammoth";
import fs from "fs";
import path from "path";
import { cleanText } from "./fileUtils.js";

export function slugNumber(text, fallback = 999) {
  const match = String(text).match(/volume[_\s-]*(\d+)/i) || String(text).match(/(\d+)/);
  return match ? Number(match[1]) : fallback;
}

export function sortVolumeFiles(files) {
  return [...files].sort((a, b) => {
    const na = slugNumber(a, 999);
    const nb = slugNumber(b, 999);
    return na - nb || a.localeCompare(b, "pt-BR", { sensitivity: "base" });
  });
}

export const sortDocxFiles = sortVolumeFiles;

export async function readDocxText(filePath) {
  const result = await mammoth.extractRawText({ path: filePath });
  return result.value || "";
}

export async function readVolumeText(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".docx") return readDocxText(filePath);
  if (extension === ".txt") {
    const buffer = fs.readFileSync(filePath);
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      const bytes = Buffer.from(buffer.subarray(2));
      bytes.swap16();
      return bytes.toString("utf16le");
    }
    return buffer.toString("utf8").replace(/^\uFEFF/, "");
  }
  throw new Error(`Formato de entrada não suportado: ${filePath}`);
}

export function parseVolumeFromText(fileName, fullText) {
  const lines = fullText
    .split(/\r?\n/)
    .map(cleanText)
    .filter(Boolean);

  let volumeTitle = null;
  const chapters = [];
  let currentChapter = null;

  for (const line of lines) {
    if (/^Volume\s+\d+/i.test(line) || /^Extras\s+Volume\s+\d+/i.test(line)) {
      volumeTitle = line;
      continue;
    }

    if (/^Cap[ií]tulo\s+\d+/i.test(line)) {
      if (currentChapter) chapters.push(currentChapter);
      currentChapter = { title: line, paragraphs: [] };
      continue;
    }

    if (currentChapter) {
      currentChapter.paragraphs.push(line);
    }
  }

  if (currentChapter) chapters.push(currentChapter);

  if (!volumeTitle) {
    const byFile = fileName.match(/volume[_\s-]*(\d+)/i);
    volumeTitle = byFile ? `Volume ${byFile[1]}` : path.parse(fileName).name;
  }

  return { title: volumeTitle, chapters };
}

export const parseVolumeFromDocx = parseVolumeFromText;
