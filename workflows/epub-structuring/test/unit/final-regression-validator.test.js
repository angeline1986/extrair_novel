import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { writeZipFile } from '../../src/utils/zip-writer.js';
import { runFinalRegressionValidation } from '../../src/validators/final-regression-validator.js';
import { buildValidationBaseline } from '../../src/validators/validation-baseline.js';
import { buildNavXhtml } from '../../src/builders/nav-builder.js';
import { buildNcx } from '../../src/builders/ncx-builder.js';
import { analyzeToc } from '../../src/analyzers/toc-analyzer.js';

test('final regression validator reads dynamic expectation from persistent baseline', () => {
  const dir = fixtureDir();
  writeReports(dir, 3);
  const baselinePath = writeBaseline(dir, 3);
  const epub = path.join(dir, 'final.epub');
  writeMinimalFinalEpub(epub, 3);

  const report = runFinalRegressionValidation(dir, epub, { baselinePath });
  assert.equal(report.ok, true);
  assert.ok(report.checks.some((check) => check.code === 'VALIDATION_BASELINE' && check.ok));
  assert.ok(report.checks.some((check) => check.code === 'CHAPTER_COUNT' && /3 capítulos|= 3/.test(check.message)));
  assert.equal(report.summary.chapterCount, 3);
});

test('final regression validator supports large approved chapter counts', () => {
  const dir = fixtureDir();
  writeReports(dir, 490);
  const baselinePath = writeBaseline(dir, 490);
  const epub = path.join(dir, 'final.epub');
  writeMinimalFinalEpub(epub, 490);

  const report = runFinalRegressionValidation(dir, epub, { baselinePath });
  assert.equal(report.ok, true);
  assert.ok(report.checks.some((check) => check.code === 'COUNT_CONSISTENCY' && check.message.includes('490 capítulos')));
});

test('final regression validator does not require reports as expectation source', () => {
  const dir = fixtureDir();
  const reportsDir = path.join(dir, 'missing-reports');
  const baselinePath = writeBaseline(dir, 3);
  const epub = path.join(dir, 'final.epub');
  writeMinimalFinalEpub(epub, 3);

  const report = runFinalRegressionValidation(reportsDir, epub, { baselinePath });
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some((warning) => warning.code === 'REPORTS_UNAVAILABLE'));
  assert.ok(report.checks.some((check) => check.code === 'EPUB_CHAPTER_HREFS' && check.ok));
});

test('final regression validator ignores stale reports outside current run directory', () => {
  const root = fixtureDir();
  const staleRootReports = path.join(root, 'reports');
  const runReports = path.join(staleRootReports, '12082026_100000', 'data');
  fs.ensureDirSync(runReports);
  writeReports(staleRootReports, 490);
  writeReports(runReports, 3);
  const baselinePath = writeBaseline(root, 3);
  const epub = path.join(root, 'final.epub');
  writeMinimalFinalEpub(epub, 3);

  const report = runFinalRegressionValidation(runReports, epub, { baselinePath });
  assert.equal(report.ok, true);
  assert.equal(report.summary.chapterCount, 3);
  assert.ok(report.checks.some((check) => check.code === 'COUNT_CONSISTENCY' && check.message.includes('3 capítulos')));
});

test('final regression validator blocks inconsistent persistent baseline', () => {
  const dir = fixtureDir();
  const baselinePath = writeBaseline(dir, 3, { resplitCount: 2 });
  const epub = path.join(dir, 'final.epub');
  writeMinimalFinalEpub(epub, 3);

  const report = runFinalRegressionValidation(dir, epub, { baselinePath });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.code === 'VALIDATION_BASELINE'));
});

test('final regression validates volume hierarchy in both indexes independently of chapter count', () => {
  const dir = fixtureDir();
  writeReports(dir, 3);
  const chapters = [1, 2, 3].map((number) => ({
    chapterNumber: number, title: `Capítulo ${number}`, href: `chapter_00${number}.xhtml`,
    tocAncestors: [{ id: number < 3 ? 'v1' : 'v2', label: number < 3 ? 'Volume 1' : 'Volume 2' }]
  }));
  const baseline = buildValidationBaseline({ root: dir,
    chapterReport: { chapterCount: 3, chapters },
    resplitReport: { chapterCount: 3, chapters: chapters.map((chapter) => ({ ...chapter, outputFile: chapter.href })) }
  });
  assert.equal(baseline.expected.tocHierarchy.length, 3);
  const baselinePath = path.join(dir, 'baseline.json');
  fs.writeJsonSync(baselinePath, baseline);
  const ncx = buildNcx({ chapters }, {});
  const tocReport = analyzeToc({ ncxItems: [{ fullPath: 'toc.ncx' }], navItems: [{}],
    zip: { getEntry: () => ({ getData: () => Buffer.from(ncx) }) } });
  assert.equal(tocReport.entryCount, 5);
  assert.equal(tocReport.chapterEntryCount, 3);
  fs.writeJsonSync(path.join(dir, 'toc_report.json'), tocReport);
  const epub = path.join(dir, 'final.epub');
  const entries = [
    ...chapters.map((chapter) => ({ name: chapter.href, data: Buffer.from('<html/>') })),
    { name: 'toc.ncx', data: Buffer.from(ncx) },
    { name: 'nav.xhtml', data: Buffer.from(buildNavXhtml({ chapters }, 'pt-BR')) }
  ];
  writeZipFile(epub, entries);
  assert.equal(runFinalRegressionValidation(dir, epub, { baselinePath }).ok, true);
  const flatChapters = chapters.map(({ tocAncestors, ...chapter }) => chapter);
  entries.at(-1).data = Buffer.from(buildNavXhtml({ chapters: flatChapters }, 'pt-BR'));
  writeZipFile(epub, entries);
  const report = runFinalRegressionValidation(dir, epub, { baselinePath });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.code === 'TOC_HIERARCHY_NAV'));
  assert.ok(report.checks.some((check) => check.code === 'TOC_HIERARCHY_NCX' && check.ok));
});

function fixtureDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'final-regression-'));
}

function writeReports(dir, count, overrides = {}) {
  const chapters = Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return {
      chapterNumber: number,
      href: `chapter_${String(number).padStart(3, '0')}.xhtml`
    };
  });
  const resplitCount = overrides.resplitCount ?? count;
  const resplitChapters = chapters.slice(0, resplitCount).map((chapter) => ({
    chapterNumber: chapter.chapterNumber,
    outputFile: chapter.href
  }));
  fs.writeJsonSync(path.join(dir, 'chapter_report.json'), { chapterCount: count, chapters }, { spaces: 2 });
  fs.writeJsonSync(path.join(dir, 'toc_report.json'), { entryCount: count, entries: chapters.map((chapter) => ({ src: chapter.href })), hasNav: true, hasNcx: true }, { spaces: 2 });
  fs.writeJsonSync(path.join(dir, 'structure_report.json'), { summary: { chapterCount: count }, chapters }, { spaces: 2 });
  fs.writeJsonSync(path.join(dir, 'validation_report.json'), { ok: true, issues: [] }, { spaces: 2 });
  fs.writeJsonSync(path.join(dir, 'chapter_resplit_report.json'), { chapterCount: resplitCount, chapters: resplitChapters }, { spaces: 2 });
}

function writeBaseline(dir, count, overrides = {}) {
  const chapters = Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return {
      chapterNumber: number,
      href: `chapter_${String(number).padStart(3, '0')}.xhtml`
    };
  });
  const resplitCount = overrides.resplitCount ?? count;
  const resplitChapters = chapters.slice(0, resplitCount).map((chapter) => ({
    chapterNumber: chapter.chapterNumber,
    outputFile: chapter.href
  }));
  const baseline = buildValidationBaseline({
    root: dir,
    inputFile: path.join(dir, 'input', 'books', 'source.epub'),
    chapterReport: { chapterCount: count, chapters },
    resplitReport: { chapterCount: resplitCount, chapters: resplitChapters }
  });
  const baselinePath = path.join(dir, 'expected-structure.json');
  fs.writeJsonSync(baselinePath, baseline, { spaces: 2 });
  return baselinePath;
}

function writeMinimalFinalEpub(epubPath, count) {
  const chapters = Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    const file = `chapter_${String(number).padStart(3, '0')}.xhtml`;
    return { name: `OEBPS/Text/${file}`, data: Buffer.from(`<html><body><h1>Capítulo ${number}</h1></body></html>`) };
  });
  writeZipFile(epubPath, [
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from('<container/>') },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from('<html/>') },
    { name: 'OEBPS/toc.ncx', data: Buffer.from('<ncx/>') },
    ...chapters
  ]);
}
