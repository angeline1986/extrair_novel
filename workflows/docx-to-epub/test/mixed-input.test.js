import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import { Document, Packer, Paragraph } from 'docx';
import { readVolumeText, parseVolumeFromText, parseStandaloneChapter, sortVolumeFiles } from '../../../src/io/docxReader.js';

const workflowDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(workflowDir, 'scripts/buildEpubFromDocx.js');

test('reads TXT with UTF-8 and UTF-16 byte order marks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-to-epub-text-'));
  try {
    const utf8 = path.join(dir, 'volume_1.txt');
    const utf16 = path.join(dir, 'volume_2.txt');
    fs.writeFileSync(utf8, '\uFEFFVolume 1\r\nCapítulo 1: Começo\r\nTexto.');
    fs.writeFileSync(utf16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Volume 2\r\nCapítulo 1: Continuação\r\nTexto.', 'utf16le')]));
    assert.equal(parseVolumeFromText(path.basename(utf8), await readVolumeText(utf8)).chapters[0].title, 'Capítulo 1: Começo');
    assert.equal(parseVolumeFromText(path.basename(utf16), await readVolumeText(utf16)).title, 'Volume 2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sorts mixed formats by volume even when filenames contain another number', () => {
  assert.deepEqual(
    sortVolumeFiles(['book-2026-volume-10.txt', 'book-2026-volume-2.docx']),
    ['book-2026-volume-2.docx', 'book-2026-volume-10.txt']
  );
});

test('reads a standalone episode with a decomposed accent in the filename', () => {
  const chapter = parseStandaloneChapter('Episo\u0301dio 1.txt', 'Episódio 1\nPrimeiro parágrafo.\nSegundo parágrafo.');
  assert.equal(chapter.title, 'Episódio 1');
  assert.deepEqual(chapter.paragraphs, ['Primeiro parágrafo.', 'Segundo parágrafo.']);
  assert.equal(parseStandaloneChapter('volume_1.txt', 'Volume 1\nCapítulo 1\nTexto.'), null);
});

test('recognizes Markdown chapter headings in TXT files', () => {
  const chapter = parseStandaloneChapter('capitulo_12.txt', '# Capítulo 12\n\nPrimeiro parágrafo.\n\nSegundo parágrafo.');
  assert.equal(chapter.title, 'Capítulo 12');
  assert.deepEqual(chapter.paragraphs, ['Primeiro parágrafo.', 'Segundo parágrafo.']);

  const volume = parseVolumeFromText('volume_1.txt', '# Volume 1\n## Capítulo 1: Abertura\nTexto.');
  assert.equal(volume.title, 'Volume 1');
  assert.equal(volume.chapters[0].title, 'Capítulo 1: Abertura');
});

test('builds one EPUB with a flat chapter index and configured book title', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-to-epub-episodes-'));
  try {
    const input = path.join(dir, 'workflows/docx-to-epub/input');
    const assets = path.join(dir, 'workflows/docx-to-epub/assets');
    fs.mkdirSync(input, { recursive: true });
    fs.mkdirSync(assets, { recursive: true });
    fs.writeFileSync(path.join(assets, 'book.json'), JSON.stringify({ title: 'Obra: STUN-X', author: '', language: 'pt-BR' }));
    fs.writeFileSync(path.join(input, 'Episódio 2.txt'), 'Episódio 2\nTexto do segundo episódio.\n');
    fs.writeFileSync(path.join(input, 'Episo\u0301dio 1.txt'), 'Episódio 1\nTexto do primeiro episódio.\n');

    const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const epubFile = path.join(dir, 'workflows/docx-to-epub/output/Obra - STUN-X.epub');
    const epub = new AdmZip(epubFile);
    const nav = epub.readAsText('OEBPS/nav.xhtml');
    const opf = epub.readAsText('OEBPS/content.opf');
    assert.ok(nav.indexOf('Episódio 1') < nav.indexOf('Episódio 2'));
    assert.doesNotMatch(nav, /Volume 1/);
    assert.doesNotMatch(opf, /<dc:creator>|id="volume/);
    assert.match(opf, /<dc:title>Obra: STUN-X<\/dc:title>/);
    assert.match(epub.readAsText('OEBPS/chapter_0001.xhtml'), /Texto do primeiro episódio/);
    assert.match(epub.readAsText('OEBPS/chapter_0002.xhtml'), /Texto do segundo episódio/);
    const epubcheck = path.resolve(workflowDir, '../markdown-to-epub/tools/epubcheck-5.4.0/epubcheck.jar');
    if (fs.existsSync(epubcheck)) {
      const checked = spawnSync('java', ['-jar', epubcheck, epubFile], { encoding: 'utf8' });
      assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renders Markdown formatting in TXT chapters as XHTML', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-to-epub-markdown-'));
  try {
    const input = path.join(dir, 'workflows/docx-to-epub/input');
    const assets = path.join(dir, 'workflows/docx-to-epub/assets');
    fs.mkdirSync(input, { recursive: true });
    fs.mkdirSync(assets, { recursive: true });
    fs.writeFileSync(path.join(assets, 'book.json'), JSON.stringify({ title: 'Livro Markdown', language: 'pt-BR' }));
    fs.writeFileSync(path.join(input, 'capitulo_12.txt'), '# Capítulo 12\n\n*Pensamento* e **ênfase**.\n\n> Primeira fala.\n>\n> Segunda fala.\n\n* * *\n\nTexto depois da cena.\n');
    fs.writeFileSync(path.join(input, 'capitulo_13.txt'), '# Capítulo 13\n\nContinuação.\n');

    const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const epubFile = path.join(dir, 'workflows/docx-to-epub/output/Livro Markdown.epub');
    const epub = new AdmZip(epubFile);
    const chapter = epub.readAsText('OEBPS/chapter_0001.xhtml');
    assert.match(chapter, /<em>Pensamento<\/em> e <strong>ênfase<\/strong>/);
    assert.match(chapter, /<blockquote>\s*<p>Primeira fala\.<\/p>\s*<p>Segunda fala\.<\/p>\s*<\/blockquote>/);
    assert.match(chapter, /<hr class="scene-break"\/>/);
    assert.ok(chapter.indexOf('Pensamento') < chapter.indexOf('Primeira fala.') && chapter.indexOf('Primeira fala.') < chapter.indexOf('Texto depois da cena.'));
    assert.doesNotMatch(chapter, /\*Pensamento\*|\*\*ênfase\*\*|&gt; Primeira fala|\* \* \*/);
    const nav = epub.readAsText('OEBPS/nav.xhtml');
    assert.ok(nav.indexOf('chapter_0001.xhtml') < nav.indexOf('chapter_0002.xhtml'));
    const epubcheck = path.resolve(workflowDir, '../markdown-to-epub/tools/epubcheck-5.4.0/epubcheck.jar');
    if (fs.existsSync(epubcheck)) {
      const checked = spawnSync('java', ['-jar', epubcheck, epubFile], { encoding: 'utf8' });
      assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('builds one EPUB from mixed TXT and DOCX volumes in numeric order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-to-epub-mixed-'));
  try {
    const input = path.join(dir, 'workflows/docx-to-epub/input');
    fs.mkdirSync(input, { recursive: true });
    fs.writeFileSync(path.join(input, 'volume_1.txt'), 'Volume 1\nCapítulo 1: Abertura\nTexto do TXT.\nCapítulo 2: Próximo passo\nOutro parágrafo.\n');
    const document = new Document({ sections: [{ children: [
      new Paragraph('Volume 2'),
      new Paragraph('Capítulo 1: Retorno'),
      new Paragraph('Texto do DOCX.')
    ] }] });
    fs.writeFileSync(path.join(input, 'volume_2.docx'), await Packer.toBuffer(document));

    const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /Lendo TXT: volume_1\.txt/);
    assert.match(result.stdout, /Lendo DOCX: volume_2\.docx/);

    const epubFile = path.join(dir, 'workflows/docx-to-epub/output/Winter_Field_PTBR_corrigido.epub');
    const epub = new AdmZip(epubFile);
    const nav = epub.readAsText('OEBPS/nav.xhtml');
    assert.ok(nav.indexOf('Volume 1') < nav.indexOf('Volume 2'));
    assert.match(nav, /Capítulo 1: Abertura/);
    assert.match(nav, /Capítulo 1: Retorno/);
    assert.match(epub.readAsText('OEBPS/chapter_0001.xhtml'), /Texto do TXT\./);
    assert.match(epub.readAsText('OEBPS/chapter_0003.xhtml'), /Texto do DOCX\./);
    const epubcheck = path.resolve(workflowDir, '../markdown-to-epub/tools/epubcheck-5.4.0/epubcheck.jar');
    if (fs.existsSync(epubcheck)) {
      const checked = spawnSync('java', ['-jar', epubcheck, epubFile], { encoding: 'utf8' });
      assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
