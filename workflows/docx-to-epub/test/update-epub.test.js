import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import { writeZipFile, auditZipMimetype } from '../../epub-structuring/src/utils/zip-writer.js';
import { updateEpub } from '../scripts/updateEpub.js';

function fixture(file, chapters, css = 'p { color: black; }', options = {}) {
  const bookTitle = options.title || 'Livro';
  const titlePageItem = options.titlePage ? '<item id="titlepage" href="title_page.xhtml" media-type="application/xhtml+xml"/>' : '';
  const titlePageRef = options.titlePage ? '<itemref idref="titlepage"/>' : '';
  const items = chapters.map(({ number }) => `<item id="chapter${number}" href="chapter_${String(number).padStart(4, '0')}.xhtml" media-type="application/xhtml+xml"/>`).join('');
  const refs = chapters.map(({ number }) => `<itemref idref="chapter${number}"/>`).join('');
  const navLinks = chapters.map(({ number }) => `<li><a href="chapter_${String(number).padStart(4, '0')}.xhtml">Capítulo ${number}</a></li>`).join('');
  const entries = [
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
    { name: 'OEBPS/content.opf', data: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="BookId">book-id</dc:identifier><dc:title>${bookTitle}</dc:title><dc:language>pt-BR</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="style" href="stylesheet.css" media-type="text/css"/><item id="picture" href="images/pic.png" media-type="image/png"/>${titlePageItem}${items}</manifest><spine toc="ncx">${titlePageRef}${refs}</spine></package>` },
    { name: 'OEBPS/nav.xhtml', data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Índice</title></head><body><nav epub:type="toc" id="toc"><h1>Índice</h1><ol>${navLinks}</ol></nav></body></html>` },
    { name: 'OEBPS/toc.ncx', data: '<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="book-id"/></head><docTitle><text>Livro</text></docTitle><navMap/></ncx>' },
    { name: 'OEBPS/stylesheet.css', data: css },
    { name: 'OEBPS/images/pic.png', data: 'same-picture' },
    ...(options.titlePage ? [{ name: 'OEBPS/title_page.xhtml', data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${bookTitle}</title></head><body class="title-page"><h1>${bookTitle}</h1></body></html>` }] : []),
    ...chapters.map(({ number, body }) => ({ name: `OEBPS/chapter_${String(number).padStart(4, '0')}.xhtml`, data: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Capítulo ${number}</title><link href="stylesheet.css" rel="stylesheet" type="text/css"/></head><body><h2 class="chapter-title">Capítulo ${number}</h2><p>${body}</p></body></html>` }))
  ];
  writeZipFile(file, entries);
}

test('replaces repeated chapters, appends new ones, and moves Notebook marks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-epub-'));
  try {
    const base = path.join(dir, 'base.epub');
    const update = path.join(dir, 'update.epub');
    const output = path.join(dir, 'combined.epub');
    fixture(base, [
      { number: 1, body: 'Texto antigo do capítulo um.' },
      { number: 2, body: '<span class="notebook-bookmark" id="bookmark">◆</span><mark class="notebook-highlight" id="highlight">A filmagem de hoje ocorreu no meio do campo do estádio.</mark>' }
    ], 'p { color: black; } mark.notebook-highlight { background: yellow; }');
    fixture(update, [
      { number: 2, body: 'A gravação de hoje aconteceu no meio do campo do estádio.' },
      { number: 3, body: 'Texto novo do capítulo três.' }
    ], 'p { color: blue; background: url(images/pic.png); }');
    const baseHash = crypto.createHash('sha256').update(fs.readFileSync(base)).digest('hex');
    const updateHash = crypto.createHash('sha256').update(fs.readFileSync(update)).digest('hex');

    const result = await updateEpub(base, update, output);
    assert.deepEqual(result.replaced, [2]);
    assert.deepEqual(result.added, [3]);
    assert.equal(result.chapterCount, 3);
    assert.equal(result.movedAnnotations, 2);
    const zip = new AdmZip(output);
    assert.equal(auditZipMimetype(output).zipMimetypeOk, true);
    assert.match(zip.readAsText('OEBPS/chapter_0001.xhtml'), /Texto antigo do capítulo um/);
    const chapter2 = zip.readAsText('OEBPS/chapter_0002.xhtml');
    assert.match(chapter2, /<mark class="notebook-highlight" id="highlight">A gravação de hoje aconteceu/);
    assert.match(chapter2, /id="bookmark"/);
    assert.doesNotMatch(chapter2, /A filmagem de hoje/);
    assert.match(zip.readAsText('OEBPS/chapter_0003.xhtml'), /Texto novo do capítulo três/);
    const updateStyle = zip.getEntries().find(entry => /^OEBPS\/updates\/[^/]+\/stylesheet\.css$/.test(entry.entryName));
    assert.ok(updateStyle);
    assert.match(updateStyle.getData().toString('utf8'), /url\(\.\.\/\.\.\/images\/pic\.png\)/);
    const opf = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' }).parse(zip.readAsText('OEBPS/content.opf'));
    const manifest = opf.package.manifest.item;
    assert.equal(new Set(manifest.map(item => item['@_id'])).size, manifest.length);
    assert.equal(opf.package.spine.itemref.length, 3);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(base)).digest('hex'), baseHash);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(update)).digest('hex'), updateHash);

    const later = path.join(dir, 'later.epub');
    fixture(later, [{ number: 4, body: 'Texto do capítulo quatro.' }], 'p { color: green; }');
    const next = path.join(dir, 'next.epub');
    const nextResult = await updateEpub(output, later, next);
    assert.deepEqual(nextResult.added, [4]);
    const nextOpf = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' }).parse(new AdmZip(next).readAsText('OEBPS/content.opf'));
    const ids = nextOpf.package.manifest.item.map(item => item['@_id']);
    assert.equal(new Set(ids).size, ids.length);
    await assert.rejects(updateEpub(base, update, output), /Saída já existe/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects a missing chapter before writing output', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-epub-gap-'));
  try {
    const base = path.join(dir, 'base.epub');
    const update = path.join(dir, 'update.epub');
    const output = path.join(dir, 'combined.epub');
    fixture(base, [{ number: 1, body: 'Primeiro.' }]);
    fixture(update, [{ number: 3, body: 'Terceiro.' }]);
    await assert.rejects(updateEpub(base, update, output), /Falta o capítulo 2/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('adds the configured author to the STUN-X metadata and title page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-epub-author-'));
  try {
    const base = path.join(dir, 'base.epub');
    const update = path.join(dir, 'update.epub');
    const output = path.join(dir, 'combined.epub');
    const options = { title: 'Estreando para estabelecer disciplina cósmica: STUN-X', titlePage: true };
    fixture(base, [{ number: 1, body: 'Primeiro.' }], undefined, options);
    fixture(update, [{ number: 2, body: 'Segundo.' }], undefined, options);
    await updateEpub(base, update, output);
    const zip = new AdmZip(output);
    assert.match(zip.readAsText('OEBPS/content.opf'), /<dc:creator>짱르 \(Jjangre\)<\/dc:creator>/);
    assert.match(zip.readAsText('OEBPS/title_page.xhtml'), /<h3>짱르 \(Jjangre\)<\/h3>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
