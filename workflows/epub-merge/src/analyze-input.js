import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeVolumes, listVolumes, runEpubcheck } from './volume-merge.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inputDir = path.join(root, 'input');
const reportFile = path.join(root, 'reports', 'input-analysis.json');

const files = listVolumes(inputDir);
const analysis = analyzeVolumes(files);
const pdfFiles = fs.readdirSync(inputDir).filter((name) => name.toLowerCase().endsWith('.pdf'));
const epubcheck = [];

for (const source of analysis.sources) {
  const checked = runEpubcheck(source.path);
  epubcheck.push({ volume: source.volume, ...checked });
  console.log(`Volume ${source.volume}: ${checked.errorCount} erro(s), ${checked.warningCount} aviso(s) no EPUBCheck`);
}

const report = { generatedAt: new Date().toISOString(), ...analysis, ignoredPdfs: pdfFiles, epubcheck };
fs.mkdirSync(path.dirname(reportFile), { recursive: true });
fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${files.length} EPUBs analisados. Relatório: ${reportFile}`);
if (analysis.errors.length) {
  analysis.errors.forEach((error) => console.error(error));
  process.exitCode = 1;
}
