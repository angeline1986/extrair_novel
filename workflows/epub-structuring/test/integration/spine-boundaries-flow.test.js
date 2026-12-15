import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { readHtmlDocuments } from '../../src/parsers/html-reader.js';
import { detectChapters } from '../../src/analyzers/chapter-detector.js';
import { analyzeChapterBoundaries } from '../../src/analyzers/chapter-boundary-analyzer.js';
import { buildChapterRanges } from '../../src/analyzers/chapter-range-builder.js';
import { performCanonicalResplit } from '../../src/segmenters/canonical-resplitter.js';

test('spine preserves long titles, decimal extras, restarted numbering and unnumbered chapters', (t) => {
  const titles = [
    'Prólogo, o Início',
    'Capítulo 1 - A Luz no Fim do Túnel',
    'Capítulo 14 - O Que Está Por Vir',
    'Capítulo 14.5 - O Outro Lado',
    'Capítulo 161 - Por Que Você Está Chorando?',
    'Capítulo 221.5 - Túneis Escuros I',
    'Capítulo 1 - Fundo do Poço',
    'Capítulo 329.5 - Extra',
    'Capítulo 337.2 - Extra',
    'Epílogo',
    'Prólogo',
    'Extra 1 - Verdade Antecipada',
    'Epílogo'
  ];
  const { epub, files } = fixture(titles);
  const chapters = detectChapters(epub, readHtmlDocuments(epub), { entries: [] });
  assert.equal(chapters.chapterCount, titles.length);
  assert.deepEqual(chapters.chapters.map((chapter) => chapter.title), titles);

  const boundaries = analyzeChapterBoundaries(epub, chapters);
  assert.equal(boundaries.ok, true);
  assert.deepEqual(boundaries.chapters.map((chapter) => chapter.startFile), epub.spineItems.map((item) => item.href));
  const ranges = buildChapterRanges(boundaries, epub);
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-boundaries-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const result = performCanonicalResplit(ranges, boundaries, epub, output);
  assert.equal(result.ok, true);
  assert.equal(result.chapterCount, titles.length);
  for (const [index, chapter] of result.chapters.entries()) {
    const generated = fs.readFileSync(path.join(output, chapter.outputFile), 'utf8');
    assert.equal(bodyText(generated), bodyText(files.get(epub.spineItems[index].fullPath)));
  }
});

test('spine does not borrow a matching number or title from another file', () => {
  const { epub, files } = fixture(['Capítulo 1 - Primeiro', 'Capítulo 1 - Segundo']);
  const chapters = detectChapters(epub, readHtmlDocuments(epub), { entries: [] });
  files.set(epub.spineItems[1].fullPath, '<html><body><h2>Capítulo 1 - Primeiro</h2><p>Outro texto.</p></body></html>');
  const boundaries = analyzeChapterBoundaries(epub, chapters);
  assert.equal(boundaries.ok, false);
  assert.equal(boundaries.foundCount, 1);
  assert.deepEqual(boundaries.missingChapters, [{ chapterNumber: 2, title: 'Capítulo 1 - Segundo' }]);
});

function bodyText(html) {
  const $ = cheerio.load(html, { xmlMode: true });
  return $('body').text().replace(/\s+/g, ' ').trim();
}

function fixture(titles) {
  const spineItems = titles.map((_, index) => ({
    index,
    href: `part-${index}.xhtml`,
    fullPath: `OEBPS/part-${index}.xhtml`,
    mediaType: 'application/xhtml+xml'
  }));
  const files = new Map(spineItems.map((item, index) => [item.fullPath,
    `<html><head><title>${titles[index]}</title></head><body><h2>${titles[index]}</h2>
    <p><strong>POV ARTHUR LEYWIN</strong></p>
    <p><strong>Nota:</strong> Conteúdo exclusivo da seção ${index}, preservado até o fim.</p></body></html>`
  ]));
  return {
    files,
    epub: {
      spineItems,
      htmlItems: spineItems,
      opf: { metadata: { language: 'pt-BR' } },
      zip: { getEntry: (entry) => files.has(entry) ? { getData: () => Buffer.from(files.get(entry)) } : null }
    }
  };
}
