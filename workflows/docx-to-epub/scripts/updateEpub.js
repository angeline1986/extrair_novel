import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';
import AdmZip from 'adm-zip';
import * as cheerio from 'cheerio';

const OPF = 'OEBPS/content.opf';
const NAV = 'OEBPS/nav.xhtml';
const NCX = 'OEBPS/toc.ncx';
const BOOK_CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets/book.json');

function xml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function chapterNumber(title) {
  const plain = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const match = plain.match(/^(?:Capitulo|Episodio)\s+(\d+)\b/i);
  return match ? Number(match[1]) : null;
}

function zipPath(dirname, href) {
  const resolved = path.posix.normalize(path.posix.join(dirname, href));
  if (resolved.startsWith('../') || path.posix.isAbsolute(resolved)) throw new Error(`Caminho inválido no EPUB: ${href}`);
  return resolved;
}

function readBook(file) {
  const zip = new AdmZip(file);
  const opfEntry = zip.getEntry(OPF);
  if (!opfEntry || !zip.getEntry(NAV) || !zip.getEntry(NCX)) {
    throw new Error(`EPUB fora do formato deste workflow: ${file}`);
  }
  const $opf = cheerio.load(opfEntry.getData().toString('utf8'), { xmlMode: true, decodeEntities: false });
  const manifest = new Map();
  $opf('manifest > item').each((_, item) => {
    const id = $opf(item).attr('id');
    const href = $opf(item).attr('href');
    if (!id || !href) throw new Error(`Item inválido no manifesto: ${file}`);
    manifest.set(id, { id, href, fullPath: zipPath('OEBPS', href), mediaType: $opf(item).attr('media-type'), properties: $opf(item).attr('properties') || '' });
  });
  const chapters = new Map();
  const chapterIds = new Set();
  $opf('spine > itemref').each((_, ref) => {
    const id = $opf(ref).attr('idref');
    const item = manifest.get(id);
    if (!item) throw new Error(`Item ausente do manifesto: ${id}`);
    if (item.mediaType !== 'application/xhtml+xml') return;
    const entry = zip.getEntry(item.fullPath);
    if (!entry) throw new Error(`Arquivo ausente do EPUB: ${item.fullPath}`);
    const html = entry.getData().toString('utf8');
    const $ = cheerio.load(html, { xmlMode: true, decodeEntities: false });
    const title = $('h2.chapter-title').first().text().trim();
    const number = chapterNumber(title);
    if (number === null) return;
    if (chapters.has(number)) throw new Error(`Capítulo ${number} duplicado em ${file}`);
    chapters.set(number, { number, title, html, fullPath: item.fullPath });
    chapterIds.add(id);
  });
  if (!chapters.size) throw new Error(`Nenhum capítulo reconhecido em ${file}`);
  const title = $opf('metadata > dc\\:title').first().text().trim();
  const language = $opf('metadata > dc\\:language').first().text().trim();
  const author = $opf('metadata > dc\\:creator').first().text().trim();
  return { file, zip, $opf, manifest, chapters, chapterIds, title, language, author };
}

function configuredAuthor(title) {
  if (!fs.existsSync(BOOK_CONFIG)) return '';
  const settings = JSON.parse(fs.readFileSync(BOOK_CONFIG, 'utf8'));
  return settings.title === title ? String(settings.author || '').trim() : '';
}

function outputChapterPath(number) {
  return `OEBPS/chapter_${String(number).padStart(4, '0')}.xhtml`;
}

function resourceMappings(base, update) {
  const baseByContent = new Map();
  for (const item of base.manifest.values()) {
    if (item.mediaType === 'application/xhtml+xml' || item.mediaType === 'application/x-dtbncx+xml') continue;
    const entry = base.zip.getEntry(item.fullPath);
    if (entry) baseByContent.set(`${item.mediaType}:${crypto.createHash('sha256').update(entry.getData()).digest('hex')}`, item.fullPath);
  }
  const namespace = crypto.createHash('sha256').update(fs.readFileSync(update.file)).digest('hex').slice(0, 12);
  const mappings = new Map();
  const additions = [];
  for (const item of update.manifest.values()) {
    if (item.mediaType === 'application/xhtml+xml' || item.mediaType === 'application/x-dtbncx+xml') continue;
    const entry = update.zip.getEntry(item.fullPath);
    if (!entry) throw new Error(`Recurso ausente do EPUB de atualização: ${item.fullPath}`);
    const data = entry.getData();
    const digest = `${item.mediaType}:${crypto.createHash('sha256').update(data).digest('hex')}`;
    const existing = baseByContent.get(digest);
    const fullPath = existing || zipPath('OEBPS', `updates/${namespace}/${item.href}`);
    mappings.set(item.fullPath, fullPath);
    if (!existing) additions.push({ sourcePath: item.fullPath, fullPath, data, mediaType: item.mediaType });
  }
  for (const resource of additions) {
    if (resource.mediaType !== 'text/css') continue;
    const css = resource.data.toString('utf8').replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (full, quote, url) => {
      if (url.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return full;
      const match = url.match(/^([^?#]+)(.*)$/);
      const sourcePath = zipPath(path.posix.dirname(resource.sourcePath), match[1]);
      const targetPath = mappings.get(sourcePath);
      if (!targetPath) throw new Error(`Recurso de CSS ausente na atualização: ${url}`);
      return `url(${quote}${path.posix.relative(path.posix.dirname(resource.fullPath), targetPath)}${match[2]}${quote})`;
    });
    resource.data = Buffer.from(css);
  }
  return { mappings, additions };
}

function words(text) {
  return new Set(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) || []);
}

function similarity(a, b) {
  const left = words(a);
  const right = words(b);
  const common = [...left].filter(word => right.has(word)).length;
  return common / (left.size + right.size - common || 1);
}

function migrateAnnotations(previousHtml, next$, number) {
  const $old = cheerio.load(previousHtml, { xmlMode: true, decodeEntities: false });
  const annotated = $old('body > p').filter((_, p) => $old(p).find('mark.notebook-highlight, .notebook-bookmark').length > 0).toArray();
  if (!annotated.length) return 0;
  const candidates = next$('body > p').toArray();
  const used = new Set();
  for (const oldP of annotated) {
    const cleanOld = $old(oldP).clone();
    cleanOld.find('.notebook-bookmark').remove();
    const originalText = cleanOld.text().trim();
    const ranked = candidates.map((p, index) => ({ p, index, score: similarity(originalText, next$(p).text().trim()) })).sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best || best.score < 0.5 || best.score - (ranked[1]?.score || 0) < 0.15 || used.has(best.index)) {
      throw new Error(`Não foi possível reposicionar com segurança uma marcação do capítulo ${number}`);
    }
    used.add(best.index);
    const marks = $old(oldP).find('mark.notebook-highlight');
    const bookmark = $old(oldP).find('.notebook-bookmark');
    if (marks.length > 1 || (marks.length && marks.first().text().trim() !== originalText)) {
      throw new Error(`Marcação parcial do capítulo ${number} exige revisão manual antes da substituição`);
    }
    const bookmarkHtml = bookmark.toArray().map(node => $old.html(node)).join('');
    const content = next$(best.p).html();
    if (marks.length) {
      const attrs = Object.entries(marks.first().attr()).map(([key, value]) => ` ${key}="${xml(value)}"`).join('');
      next$(best.p).html(`${bookmarkHtml}<mark${attrs}>${content}</mark>`);
    } else {
      next$(best.p).html(`${bookmarkHtml}${content}`);
    }
  }
  return annotated.length;
}

function rewriteChapter(chapter, source, base, outputPath, resources, allChapters, previous) {
  const $ = cheerio.load(chapter.html, { xmlMode: true, decodeEntities: false });
  $('*[href], *[src]').each((_, element) => {
    for (const attribute of ['href', 'src']) {
      const value = $(element).attr(attribute);
      if (!value || value.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) continue;
      const match = value.match(/^([^?#]+)(.*)$/);
      if (!match) continue;
      const sourcePath = zipPath(path.posix.dirname(chapter.fullPath), match[1]);
      let targetPath = source === base ? sourcePath : resources.mappings.get(sourcePath);
      if (!targetPath) {
        const linked = [...source.chapters.values()].find(item => item.fullPath === sourcePath);
        if (linked && allChapters.has(linked.number)) targetPath = outputChapterPath(linked.number);
      }
      if (!targetPath) throw new Error(`Referência interna não reconhecida no capítulo ${chapter.number}: ${value}`);
      $(element).attr(attribute, path.posix.relative(path.posix.dirname(outputPath), targetPath) + match[2]);
    }
  });
  if (previous) {
    const moved = migrateAnnotations(previous.html, $, chapter.number);
    if (moved) $('head').append(`<link href="${path.posix.relative(path.posix.dirname(outputPath), 'OEBPS/stylesheet.css')}" rel="stylesheet" type="text/css"/>`);
  }
  return $.xml();
}

function navigation(chapters) {
  const links = chapters.map(ch => `<li><a href="${path.posix.basename(outputChapterPath(ch.number))}">${xml(ch.title)}</a></li>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Índice</title><link href="stylesheet.css" rel="stylesheet" type="text/css"/></head><body><nav epub:type="toc" id="toc"><h1>Índice</h1><ol>\n${links}\n</ol></nav></body></html>`;
}

function ncx(chapters, title, identifier) {
  const points = chapters.map((ch, index) => `<navPoint id="navPoint-c${ch.number}" playOrder="${index + 1}"><navLabel><text>${xml(ch.title)}</text></navLabel><content src="${path.posix.basename(outputChapterPath(ch.number))}"/></navPoint>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${xml(identifier)}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>${xml(title)}</text></docTitle><navMap>\n${points}\n</navMap></ncx>`;
}

async function writeEpub(outputFile, entries) {
  const tempFile = `${outputFile}.tmp-${process.pid}`;
  try {
    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(tempFile, { flags: 'wx' });
      const archive = archiver('zip', { zlib: { level: 9 } });
      output.on('close', resolve);
      output.on('error', reject);
      archive.on('error', reject);
      archive.pipe(output);
      archive.append(entries.get('mimetype'), { name: 'mimetype', store: true });
      for (const [name, data] of entries) if (name !== 'mimetype') archive.append(data, { name });
      archive.finalize();
    });
    fs.linkSync(tempFile, outputFile);
    fs.unlinkSync(tempFile);
  } catch (error) {
    fs.rmSync(tempFile, { force: true });
    throw error;
  }
}

export async function updateEpub(baseFile, updateFile, outputFile) {
  for (const file of [baseFile, updateFile]) if (!fs.existsSync(file)) throw new Error(`EPUB não encontrado: ${file}`);
  if (fs.existsSync(outputFile)) throw new Error(`Saída já existe: ${outputFile}`);
  const base = readBook(baseFile);
  const update = readBook(updateFile);
  if (base.title !== update.title || base.language !== update.language) throw new Error('Os EPUBs têm título ou idioma diferentes');
  const author = base.author || update.author || configuredAuthor(base.title);
  const merged = new Map(base.chapters);
  for (const [number, chapter] of update.chapters) merged.set(number, chapter);
  const numbers = [...merged.keys()].sort((a, b) => a - b);
  for (let number = 1; number <= numbers.at(-1); number++) {
    if (!merged.has(number)) throw new Error(`Falta o capítulo ${number} entre os dois EPUBs`);
  }
  const resources = resourceMappings(base, update);
  const entries = new Map();
  for (const entry of base.zip.getEntries()) {
    if (!entry.isDirectory && ![OPF, NAV, NCX].includes(entry.entryName) && ![...base.chapters.values()].some(ch => ch.fullPath === entry.entryName)) {
      entries.set(entry.entryName, entry.getData());
    }
  }
  for (const addition of resources.additions) entries.set(addition.fullPath, addition.data);
  const chapterList = numbers.map(number => merged.get(number));
  let movedAnnotations = 0;
  for (const chapter of chapterList) {
    const source = update.chapters.get(chapter.number) === chapter ? update : base;
    const previous = source === update ? base.chapters.get(chapter.number) : null;
    const html = rewriteChapter(chapter, source, base, outputChapterPath(chapter.number), resources, merged, previous);
    if (previous) movedAnnotations += (cheerio.load(previous.html, { xmlMode: true })('mark.notebook-highlight, .notebook-bookmark').length);
    entries.set(outputChapterPath(chapter.number), Buffer.from(html));
  }
  const $opf = base.$opf;
  if (author) {
    const creator = $opf('metadata > dc\\:creator').first();
    if (creator.length) creator.text(author);
    else $opf('metadata > dc\\:title').first().after(`<dc:creator>${xml(author)}</dc:creator>`);
    const titlePage = [...base.manifest.values()].find(item => item.href === 'title_page.xhtml');
    if (titlePage) {
      const entry = base.zip.getEntry(titlePage.fullPath);
      const $page = cheerio.load(entry.getData().toString('utf8'), { xmlMode: true, decodeEntities: false });
      const heading = $page('body.title-page h3').first();
      if (heading.length) heading.text(author);
      else $page('body.title-page').append(`<h3>${xml(author)}</h3>`);
      entries.set(titlePage.fullPath, Buffer.from($page.xml()));
    }
  }
  for (const item of $opf('manifest > item').toArray()) if (base.chapterIds.has($opf(item).attr('id'))) $opf(item).remove();
  for (const ref of $opf('spine > itemref').toArray()) if (base.chapterIds.has($opf(ref).attr('idref'))) $opf(ref).remove();
  const usedIds = new Set($opf('manifest > item').toArray().map(item => $opf(item).attr('id')));
  let resourceId = 1;
  for (const resource of resources.additions) {
    while (usedIds.has(`update-resource-${resourceId}`)) resourceId++;
    const id = `update-resource-${resourceId++}`;
    usedIds.add(id);
    $opf('manifest').append(`<item id="${id}" href="${xml(path.posix.relative('OEBPS', resource.fullPath))}" media-type="${xml(resource.mediaType)}"/>`);
  }
  for (const chapter of chapterList) {
    const id = `merged-chapter-${String(chapter.number).padStart(4, '0')}`;
    $opf('manifest').append(`<item id="${id}" href="${path.posix.basename(outputChapterPath(chapter.number))}" media-type="application/xhtml+xml"/>`);
    $opf('spine').append(`<itemref idref="${id}"/>`);
  }
  $opf('meta[property="dcterms:modified"]').text(new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'));
  entries.set(OPF, Buffer.from($opf.xml()));
  entries.set(NAV, Buffer.from(navigation(chapterList)));
  const identifierId = $opf('package').attr('unique-identifier');
  entries.set(NCX, Buffer.from(ncx(chapterList, base.title, $opf(`metadata > dc\\:identifier[id="${identifierId}"]`).text())));
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  await writeEpub(outputFile, entries);
  return { outputFile, chapterCount: chapterList.length, replaced: [...update.chapters.keys()].filter(number => base.chapters.has(number)).sort((a,b) => a-b), added: [...update.chapters.keys()].filter(number => !base.chapters.has(number)).sort((a,b) => a-b), movedAnnotations };
}

function defaultOutput(baseFile, maxChapter) {
  const base = path.basename(baseFile, '.epub').replace(/_\d+-\d+$/, '');
  return path.join(path.dirname(baseFile), `${base}_1-${maxChapter}.epub`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [baseFile, updateFile, requestedOutput] = process.argv.slice(2);
  if (!baseFile || !updateFile) {
    console.error('Uso: npm run update:epub -- EPUB_BASE EPUB_ATUALIZACAO [EPUB_SAIDA]');
    process.exitCode = 1;
  } else {
    const base = readBook(baseFile);
    const update = readBook(updateFile);
    const maxChapter = Math.max(...base.chapters.keys(), ...update.chapters.keys());
    const outputFile = requestedOutput || defaultOutput(baseFile, maxChapter);
    updateEpub(baseFile, updateFile, outputFile)
      .then(result => console.log(`EPUB criado: ${result.outputFile}\nCapítulos: ${result.chapterCount}; substituídos: ${result.replaced.join(', ') || 'nenhum'}; acrescentados: ${result.added.join(', ') || 'nenhum'}; marcações migradas: ${result.movedAnnotations}`))
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
