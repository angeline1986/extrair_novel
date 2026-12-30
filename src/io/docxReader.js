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

function stripMarkdownHeading(line) {
  return line.replace(/^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/, "$1");
}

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
    const headingText = stripMarkdownHeading(line);
    if (/^Volume\s+\d+/i.test(headingText) || /^Extras\s+Volume\s+\d+/i.test(headingText)) {
      volumeTitle = headingText;
      continue;
    }

    if (/^Cap[ií]tulo\s+\d+/i.test(headingText)) {
      if (currentChapter) chapters.push(currentChapter);
      currentChapter = { title: headingText, paragraphs: [] };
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

function plainHeading(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function parseStandaloneChapter(fileName, fullText) {
  const fileTitle = path.parse(fileName).name.normalize('NFC');
  if (/^(?:extras[\s_-]*)?volume[\s_-]*\d+/i.test(plainHeading(fileTitle))) return null;
  const lines = String(fullText || '').split(/\r?\n/).map(cleanText).filter(Boolean);
  const firstLine = lines[0] || '';
  const firstHeading = stripMarkdownHeading(firstLine);
  const heading = /^(?:episodio|capitulo|episode|chapter)\s*\d+\b/i;
  const firstIsHeading = heading.test(plainHeading(firstHeading));
  if (!firstIsHeading && !heading.test(plainHeading(fileTitle))) return null;
  if (parseVolumeFromText(fileName, fullText).chapters.length > 1) return null;
  return {
    title: (firstIsHeading ? firstHeading : fileTitle).normalize('NFC'),
    paragraphs: firstIsHeading ? lines.slice(1) : lines
  };
}
