import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseEpubSelection } from '../../epub-structuring/src/cli/input-selector.js';
import { readEpub } from '../../epub-structuring/src/parsers/epub-reader.js';
import { writeZipFile } from '../../epub-structuring/src/utils/zip-writer.js';
import { buildChapterIndex } from '../src/chapter-index.js';
import { analyzeVolumes, listVolumes, mergeVolumes, outputBaseName, suggestVolumeTitle, validateSourceVolumes } from '../src/volume-merge.js';

test('default title and filename follow the Vol.1-4 pattern', () => {
  const sources = [1, 2, 3, 4].map((volume) => ({ volume }));
  const title = suggestVolumeTitle(sources);
  assert.equal(title, 'Diários de uma Apotecária — Vol.1-4');
  assert.equal(`${outputBaseName(title)}.epub`, 'Diários de uma Apotecária — Vol.1-4.epub');
  assert.equal(suggestVolumeTitle([{ volume: 1 }, { volume: 3 }]), 'Diários de uma Apotecária — Vol.1,3');
});

test('selection accepts only requested volumes and keeps numeric volume order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-selection-'));
  try {
    for (const number of [10, 2, 1]) fs.writeFileSync(path.join(dir, `Livro - Volume ${number}.epub`), '');
    const available = listVolumes(dir);
    assert.deepEqual(available.map((item) => item.volume), [1, 2, 10]);
    const parsed = parseEpubSelection('1,3', available.length);
    assert.deepEqual(parsed.indexes.map((index) => available[index - 1].volume), [1, 10]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('merge preserves separate volumes even when each starts with chapter 1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-merge-'));
  try {
    const inputDir = path.join(dir, 'input');
    fs.mkdirSync(inputDir);
    for (const number of [1, 3]) makeFixture(path.join(inputDir, `Livro - Volume ${number}.epub`), number, { tocUsesFile: true, unaccentedHeading: number === 3 });
    const precheck = validateSourceVolumes(analyzeVolumes(listVolumes(inputDir)));
    assert.equal(precheck.status, 'ready');
    assert.equal(precheck.sourceValidation.length, 2);
    assert.ok(precheck.sourceValidation.every((item) => item.epubcheck.status !== 'unavailable'));
    const outputFile = path.join(dir, 'output', 'livro.epub');
    const result = mergeVolumes(precheck, { outputFile, title: 'Livro unido' });
    assert.equal(result.volumes.length, 2);
    assert.equal(result.validation.before.length, 2);
    assert.equal(result.validation.after.structuringAuditOk, true);
    assert.deepEqual(result.validation.after.chapterNavigation, { volumeCount: 2, entryCount: 2, targetsValid: true });
    assert.equal(result.validation.after.epubcheck.ok, true);
    const epub = readEpub(outputFile);
    assert.equal(epub.spineItems.length, 2);
    assert.equal(epub.navItems.length, 1);
    assert.equal(epub.ncxItems.length, 1);
    assert.deepEqual(epub.spineItems.map((item) => item.fullPath), [
      'OEBPS/volumes/volume-01/chapter.xhtml',
      'OEBPS/volumes/volume-03/chapter.xhtml'
    ]);
    for (const number of [1, 3]) {
      const prefix = `OEBPS/volumes/volume-${String(number).padStart(2, '0')}`;
      assert.match(epub.zip.getEntry(`${prefix}/chapter.xhtml`).getData().toString('utf8'), new RegExp(`Texto do volume ${number}`));
      assert.match(epub.zip.getEntry(`${prefix}/image.svg`).getData().toString(), new RegExp(`imagem-${number}`));
    }
    const nav = epub.zip.getEntry('OEBPS/nav.xhtml').getData().toString('utf8');
    assert.match(nav, /Volume 1/);
    assert.match(nav, /Volume 3/);
    assert.doesNotMatch(nav, /Volume 2/);
    const ncx = epub.zip.getEntry('OEBPS/toc.ncx').getData().toString('utf8');
    assert.match(ncx, /<navPoint id="nav-1" playOrder="1"[\s\S]*<navPoint id="nav-2" playOrder="2"/);
    const jar = path.resolve('..', 'markdown-to-epub', 'tools', 'epubcheck-5.4.0', 'epubcheck.jar');
    if (fs.existsSync(jar)) {
      const checked = spawnSync('java', ['-jar', jar, outputFile], { encoding: 'utf8' });
      assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('final validation blocks publication when inherited XHTML is invalid', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-invalid-'));
  try {
    const inputDir = path.join(dir, 'input');
    fs.mkdirSync(inputDir);
    makeFixture(path.join(inputDir, 'Livro - Volume 1.epub'), 1, { invalidMarkup: true });
    makeFixture(path.join(inputDir, 'Livro - Volume 2.epub'), 2);
    const outputFile = path.join(dir, 'output', 'livro.epub');
    const reportFile = path.join(dir, 'reports', 'merge-report.json');
    const precheck = validateSourceVolumes(analyzeVolumes(listVolumes(inputDir)));
    assert.equal(precheck.sourceValidation.length, 2);
    assert.throws(() => mergeVolumes(precheck, { outputFile, reportFile }), /não passou na validação/);
    assert.equal(fs.existsSync(outputFile), false);
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    assert.equal(report.status, 'blocked');
    assert.equal(report.validation.before.length, 2);
    assert.equal(report.validation.after.epubcheck.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repairs extension CSS and block content inside paragraphs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-repair-'));
  try {
    const inputDir = path.join(dir, 'input');
    fs.mkdirSync(inputDir);
    makeFixture(path.join(inputDir, 'Livro - Volume 1.epub'), 1, { repairableMarkup: true });
    makeFixture(path.join(inputDir, 'Livro - Volume 2.epub'), 2, { sourceNavBroken: true });
    const precheck = validateSourceVolumes(analyzeVolumes(listVolumes(inputDir)));
    assert.equal(precheck.sourceValidation[0].epubcheck.status, 'failed');
    const outputFile = path.join(dir, 'output', 'livro.epub');
    const result = mergeVolumes(precheck, { outputFile, title: 'Livro unido' });
    assert.equal(result.validation.after.epubcheck.ok, true);
    const epub = readEpub(outputFile);
    const html = epub.zip.getEntry('OEBPS/volumes/volume-01/chapter.xhtml').getData().toString('utf8');
    assert.doesNotMatch(html, /immersive-translate/);
    assert.match(html, /<div><h2>Seção preservada<\/h2><ul>/);
    assert.equal(epub.zip.getEntry('OEBPS/volumes/volume-02/source-nav.xhtml'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rebuilds chapter links from body headings when the source TOC is truncated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-chapters-'));
  try {
    const inputDir = path.join(dir, 'input');
    fs.mkdirSync(inputDir);
    for (const number of [1, 2]) makeFixture(path.join(inputDir, `Livro - Volume ${number}.epub`), number, { badSourceToc: true });
    const precheck = validateSourceVolumes(analyzeVolumes(listVolumes(inputDir)));
    const outputFile = path.join(dir, 'output', 'livro.epub');
    mergeVolumes(precheck, { outputFile, title: 'Livro unido' });
    const epub = readEpub(outputFile);
    const nav = epub.zip.getEntry('OEBPS/nav.xhtml').getData().toString('utf8');
    assert.match(nav, /Capítulo 1: O início/);
    assert.match(nav, /Capítulo 2: A continuação/);
    assert.doesNotMatch(nav, /Capítulo 1: O iní</);
    assert.doesNotMatch(nav, /Cover</);
    const chapter = epub.zip.getEntry('OEBPS/volumes/volume-01/chapter.xhtml').getData().toString('utf8');
    assert.match(chapter, /id="merge-chapter-1"/);
    assert.match(chapter, /id="merge-chapter-2"/);
    assert.doesNotMatch(chapter, /Table of Contents/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uses printed chapter list when PDF conversion joins titles and prose', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-printed-toc-'));
  try {
    const inputDir = path.join(dir, 'input');
    fs.mkdirSync(inputDir);
    makeFixture(path.join(inputDir, 'Livro - Volume 9.epub'), 9, { printedTocFused: true });
    makeFixture(path.join(inputDir, 'Livro - Volume 10.epub'), 10);
    const precheck = validateSourceVolumes(analyzeVolumes(listVolumes(inputDir)));
    const outputFile = path.join(dir, 'output', 'livro.epub');
    const result = mergeVolumes(precheck, { outputFile, title: 'Livro unido' });
    assert.equal(result.validation.after.epubcheck.ok, true);
    assert.equal(result.chapterIndex[0].splitHeadings, 5);
    const epub = readEpub(outputFile);
    const nav = epub.zip.getEntry('OEBPS/nav.xhtml').getData().toString('utf8');
    assert.match(nav, /Capítulo 2: A Vila</);
    assert.match(nav, /Capítulo 5: Preparativos</);
    assert.doesNotMatch(nav, /A Vila Maomao chegou/);
    const html = epub.zip.getEntry('OEBPS/volumes/volume-09/chapter.xhtml').getData().toString('utf8');
    assert.match(html, /<h1[^>]*id="merge-chapter-2"[^>]*><a id="chapter-2"\/><span>Capítulo 2: A Vila<\/span><\/h1>/);
    assert.match(html, /<p>Maomao chegou/);
    assert.doesNotMatch(html, /1\. Índice/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restores split titles from a verified reference and keeps existing anchors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epub-volume-title-reference-'));
  try {
    const file = path.join(dir, 'Livro - Volume 12.epub');
    makeFixture(file, 12, { titleOverrideExample: true });
    const index = buildChapterIndex(readEpub(file), 'volume-12', {
      titleOverrides: { 1: 'A Casa da Montanha', 2: 'O Mentiroso' }
    });
    assert.deepEqual(index.children.map((item) => item.label), ['Capítulo 1: A Casa da Montanha', 'Capítulo 2: O Mentiroso']);
    assert.equal(index.correctedHeadings, 2);
    const html = index.xhtmlByPath.get('chapter.xhtml').toString('utf8');
    assert.match(html, /<h1 id="merge-chapter-1"><a id="chapter-1"\/><span>Capítulo 1: A Casa da Montanha<\/span><\/h1>/);
    assert.match(html, /<p>Maomao chegou à montanha/);
    assert.doesNotMatch(html, /<p>Montanha Maomao/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeFixture(file, volume, options = {}) {
  const container = '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0" unique-identifier="uid"><metadata><dc:identifier id="uid">volume-${volume}</dc:identifier><dc:title>Livro ${volume}</dc:title><dc:language>pt-BR</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="image" href="image.svg" media-type="image/svg+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${options.sourceNavBroken ? '<item id="source-nav" href="source-nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' : ''}</manifest><spine toc="ncx"><itemref idref="chapter"/></spine></package>`;
  const extraStyle = options.repairableMarkup ? '<style type="text/css">:root { .immersive-translate-target-inner { font-family: inherit; } }</style>' : '';
  const printedTitles = ['Pedido de Yao', 'A Vila', 'Livro de Kada (Parte 1)', 'Lições Secretas', 'Preparativos'];
  const chapter = options.titleOverrideExample
    ? '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Livro</title></head><body><h1 id="chapter-1">Capítulo 1: A Casa da</h1><p>Montanha Maomao chegou à montanha.</p><h1>Capítulo 2: O Mentir oso</h1><p>Texto do segundo capítulo.</p><img src="image.svg" alt="Imagem"/></body></html>'
    : options.printedTocFused
    ? `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Livro</title></head><body><p>1. Índice</p><p>${printedTitles.map((title, index) => `${index + 7}. Capítulo ${index + 1}: ${title}`).join(' ')}</p><h1>Prólogo</h1><p>Introdução ao livro.</p>${printedTitles.map((title, index) => `<p id="chapter-${index + 1}">Capítulo ${index + 1}: ${title} ${index === 1 ? 'Maomao chegou à vila. '.repeat(20) : 'Texto do capítulo. '.repeat(20)}</p>`).join('')}<img src="image.svg" alt="Imagem"/></body></html>`
    : options.badSourceToc
    ? `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Livro</title></head><body><p>Table of Contents</p><p>Capítulo 1: O início</p><p>Capítulo 2: A continuação</p><h1>Capítulo 1: O início</h1><p>${'Texto do primeiro capítulo. '.repeat(20)}</p><h1>Capítulo 2: A continuação</h1><p>${'Texto do segundo capítulo. '.repeat(20)}</p><img src="image.svg" alt="Imagem"/></body></html>`
    : `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Capítulo 1</title>${extraStyle}</head><body><h1 id="chapter-1">${options.unaccentedHeading ? 'Capitulo 1' : 'Capítulo 1'}</h1>${options.repairableMarkup ? '<p><h2>Seção preservada</h2><ul><li>Item</li></ul></p>' : `<p>Texto do volume ${volume}</p>`}<img src="image.svg" alt="Imagem"/></body></html>`;
  const ncx = `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="chapter-1" playOrder="1"><navLabel><text>${options.badSourceToc ? 'Cover' : 'Capítulo 1'}</text></navLabel><content src="${options.tocUsesFile ? 'chapter.xhtml' : 'chapter.xhtml#chapter-1'}"/></navPoint></navMap></ncx>`;
  writeZipFile(file, [
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: container },
    { name: 'content.opf', data: opf },
    { name: 'chapter.xhtml', data: chapter },
    { name: 'image.svg', data: options.invalidMarkup ? '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>' : `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><title>imagem-${volume}</title><rect width="1" height="1"/></svg>` },
    { name: 'toc.ncx', data: ncx },
    ...(options.sourceNavBroken ? [{ name: 'source-nav.xhtml', data: '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário antigo</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml#missing">Link quebrado</a></li></ol></nav></body></html>' }] : [])
  ]);
}
