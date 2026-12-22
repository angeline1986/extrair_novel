import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { readEpub } from '../../epub-structuring/src/parsers/epub-reader.js';
import { writeZipFile } from '../../epub-structuring/src/utils/zip-writer.js';
import { escapeXml } from '../../epub-structuring/src/utils/xml-utils.js';
import { auditFinalEpub } from '../../epub-structuring/src/validators/final-epub-auditor.js';
import { buildChapterIndex } from './chapter-index.js';

const EPUBCHECK_JAR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../markdown-to-epub/tools/epubcheck-5.4.0/epubcheck.jar');
const TITLE_OVERRIDES = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../config/title-overrides.json'), 'utf8'));

function titleOverrideFor(source) {
  const candidates = TITLE_OVERRIDES.sources.filter((item) => item.volume === source.volume);
  if (!candidates.length) return null;
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(source.path)).digest('hex');
  return candidates.find((item) => item.sha256 === sha256) || null;
}

export function volumeNumber(filename) {
  const match = String(filename).match(/(?:^|[\s_-])volume[\s_-]*(\d+)(?=[\s_.-]|$)/i);
  return match ? Number(match[1]) : null;
}

export function suggestVolumeTitle(sources, bookTitle = 'Diários de uma Apotecária') {
  const numbers = sources.map((source) => source.volume).sort((a, b) => a - b);
  if (!numbers.length) return bookTitle;
  const contiguous = numbers.every((number, index) => index === 0 || number === numbers[index - 1] + 1);
  const range = contiguous && numbers.length > 1
    ? `${numbers[0]}-${numbers.at(-1)}`
    : numbers.join(',');
  return `${bookTitle} — Vol.${range}`;
}

export function outputBaseName(title) {
  return String(title)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '') || 'epub-unido';
}

export function listVolumes(inputDir) {
  return fs.readdirSync(inputDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.epub'))
    .map((entry) => ({ name: entry.name, path: path.join(inputDir, entry.name), volume: volumeNumber(entry.name) }))
    .sort((a, b) => (a.volume ?? Infinity) - (b.volume ?? Infinity) || a.name.localeCompare(b.name, 'pt-BR'));
}

export function analyzeVolumes(selected) {
  const sources = [];
  const errors = [];
  const warnings = [];
  const seenVolumes = new Map();

  for (const selectedFile of selected) {
    const filename = selectedFile.name || path.basename(selectedFile.path);
    const number = volumeNumber(filename);
    if (number === null || number < 1) {
      errors.push(`Número do volume não encontrado no nome: ${filename}`);
      continue;
    }
    if (seenVolumes.has(number)) {
      errors.push(`Volume ${number} aparece em dois arquivos: ${seenVolumes.get(number)} e ${filename}`);
      continue;
    }
    seenVolumes.set(number, filename);

    try {
      const epub = readEpub(selectedFile.path);
      const manifestPaths = new Set(epub.manifestItems.map((item) => item.fullPath));
      const missing = epub.manifestItems.filter((item) => !epub.zip.getEntry(item.fullPath)).map((item) => item.href);
      const invalidSpine = epub.spineItems.filter((item) => !item.fullPath || !manifestPaths.has(item.fullPath));
      if (missing.length) errors.push(`Volume ${number}: ${missing.length} recurso(s) do manifesto ausentes.`);
      if (invalidSpine.length || !epub.spineItems.length) errors.push(`Volume ${number}: sequência de leitura inválida ou vazia.`);
      if (epub.opf.metadata.language && !/^pt(?:-|$)/i.test(epub.opf.metadata.language)) {
        warnings.push(`Volume ${number}: metadado de idioma ${epub.opf.metadata.language}; confira se o texto é português.`);
      }
      if (TITLE_OVERRIDES.sources.some((item) => item.volume === number) && !titleOverrideFor({ volume: number, path: selectedFile.path })) {
        warnings.push(`Volume ${number}: este arquivo não corresponde à referência de títulos cadastrada; os títulos serão extraídos do próprio EPUB.`);
      }
      sources.push({
        volume: number,
        name: filename,
        path: selectedFile.path,
        title: epub.opf.metadata.title,
        author: epub.opf.metadata.creator,
        language: epub.opf.metadata.language,
        epubVersion: epub.opf.version,
        spineItems: epub.spineItems.length,
        manifestItems: epub.manifestItems.length,
        tocEntries: countTocEntries(epub),
        missingResources: missing,
        invalidSpineItems: invalidSpine.length
      });
    } catch (error) {
      errors.push(`Volume ${number}: ${error.message}`);
    }
  }

  sources.sort((a, b) => a.volume - b.volume);
  if (sources.length < 2) errors.push('Selecione pelo menos dois volumes EPUB.');
  return { status: errors.length ? 'blocked' : 'ready', sources, errors, warnings };
}

export function validateSourceVolumes(precheck, { log = () => {} } = {}) {
  if (precheck.status !== 'ready') return precheck;
  const sourceValidation = precheck.sources.map((source) => {
    log(`Validando volume ${source.volume} com EPUBCheck...`);
    const stat = fs.statSync(source.path);
    const epubcheck = runEpubcheck(source.path);
    log(`Volume ${source.volume}: ${epubcheck.errorCount} erro(s), ${epubcheck.warningCount} aviso(s).`);
    return {
      volume: source.volume,
      name: source.name,
      path: source.path,
      size: stat.size,
      modifiedMs: stat.mtimeMs,
      epubcheck
    };
  });
  const errors = [...precheck.errors];
  for (const item of sourceValidation) {
    if (item.epubcheck.status === 'unavailable') {
      errors.push(`Não foi possível validar o volume ${item.volume} com EPUBCheck: ${item.epubcheck.error || 'erro desconhecido'}`);
    }
  }
  return { ...precheck, sourceValidation, errors, status: errors.length ? 'blocked' : 'ready' };
}

export function mergeVolumes(precheck, { outputFile, reportFile, title = 'Diários de uma Apotecária', author = 'Natsu Hyuuga', language = 'pt-BR' }) {
  const verified = precheck.sourceValidation ? precheck : validateSourceVolumes(precheck);
  if (verified.status !== 'ready') throw new Error('A verificação dos volumes bloqueou a junção.');
  if (fs.existsSync(outputFile)) throw new Error(`O arquivo de saída já existe: ${outputFile}`);

  for (const source of verified.sourceValidation) {
    const current = fs.statSync(source.path);
    if (current.size !== source.size || current.mtimeMs !== source.modifiedMs) {
      throw new Error(`Volume ${source.volume} foi alterado depois da validação inicial. Selecione os volumes novamente.`);
    }
  }

  const sourceEpubs = verified.sources.map((source) => ({ ...source, epub: readEpub(source.path) }));
  const identifier = `urn:uuid:${crypto.randomUUID()}`;
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const entries = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(containerXml()) }
  ];
  const manifest = [];
  const spine = [];
  const volumeToc = [];
  const chapterIndexReport = [];
  let nextId = 1;
  let coverId = null;

  for (const source of sourceEpubs) {
    const prefix = `volumes/volume-${String(source.volume).padStart(2, '0')}`;
    const titleOverride = titleOverrideFor(source);
    const chapterIndex = buildChapterIndex(source.epub, prefix, { titleOverrides: titleOverride?.titles || {} });
    chapterIndexReport.push({ volume: source.volume, chapters: chapterIndex.detected, splitHeadings: chapterIndex.splitHeadings, correctedHeadings: chapterIndex.correctedHeadings, titleReference: titleOverride?.reference || null, skippedSpinePaths: [...chapterIndex.skippedSpinePaths], removedSpinePaths: [...chapterIndex.removedSpinePaths] });
    const sourceNavPaths = new Set(source.epub.navItems.map((item) => item.fullPath));
    const sourceSpinePaths = new Set(source.epub.spineItems.map((item) => item.fullPath));
    const ids = new Map();
    const copied = new Set();
    for (const item of source.epub.manifestItems) {
      if (item.mediaType === 'application/x-dtbncx+xml') continue;
      if (chapterIndex.removedSpinePaths.has(item.fullPath)) continue;
      if (sourceNavPaths.has(item.fullPath) && !sourceSpinePaths.has(item.fullPath) && !chapterIndex.incomingPaths.has(item.fullPath)) continue;
      const outputPath = `OEBPS/${prefix}/${item.fullPath}`;
      if (copied.has(outputPath)) continue;
      copied.add(outputPath);
      const id = `item-${nextId++}`;
      ids.set(item.id, id);
      const original = source.epub.zip.getEntry(item.fullPath);
      if (!original) throw new Error(`Recurso ausente no volume ${source.volume}: ${item.href}`);
      const data = item.mediaType === 'application/xhtml+xml'
        ? normalizeXhtmlForFinal(chapterIndex.xhtmlByPath.get(item.fullPath) || original.getData())
        : original.getData();
      entries.push({ name: outputPath, data });
      const properties = String(item.properties || '').split(/\s+/).filter((property) => property && property !== 'nav' && property !== 'cover-image');
      if (!coverId && source === sourceEpubs[0] && /^image\//.test(item.mediaType) && (/cover/i.test(item.href) || !manifest.some((x) => x.mediaType.startsWith('image/')))) {
        coverId = id;
      }
      manifest.push({ id, href: `${prefix}/${item.fullPath}`, mediaType: item.mediaType, properties, fullPath: outputPath });
    }
    for (const item of source.epub.spineItems) {
      if (chapterIndex.removedSpinePaths.has(item.fullPath)) continue;
      const id = ids.get(item.idref);
      if (!id) throw new Error(`Item da sequência de leitura ausente no volume ${source.volume}: ${item.idref}`);
      spine.push({ idref: id, linear: chapterIndex.skippedSpinePaths.has(item.fullPath) ? 'no' : item.linear });
    }
    const readable = source.epub.spineItems.filter((item) => !chapterIndex.skippedSpinePaths.has(item.fullPath));
    const first = readable.find((item) => item.linear !== 'no') || readable[0];
    if (!first) throw new Error(`Volume ${source.volume} ficou sem conteúdo após organizar o sumário.`);
    const children = chapterIndex.children.length ? chapterIndex.children : readTocEntries(source.epub, prefix);
    volumeToc.push({ label: `Volume ${source.volume}`, href: `${prefix}/${first.fullPath}`, children });
  }

  if (coverId) manifest.find((item) => item.id === coverId).properties.push('cover-image');
  entries.push({ name: 'OEBPS/nav.xhtml', data: Buffer.from(navXhtml(volumeToc, language)) });
  entries.push({ name: 'OEBPS/toc.ncx', data: Buffer.from(ncxXml(volumeToc, identifier, title)) });
  entries.push({ name: 'OEBPS/content.opf', data: Buffer.from(opfXml({ identifier, modified, title, author, language, manifest, spine, coverId })) });

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  const temporaryFile = `${outputFile}.tmp.epub`;
  let finalValidation;
  try {
    writeZipFile(temporaryFile, entries);
    const merged = readEpub(temporaryFile);
    if (merged.spineItems.length !== spine.length || merged.manifestItems.length !== manifest.length + 2 || merged.navItems.length !== 1 || merged.ncxItems.length !== 1) {
      throw new Error('A estrutura do EPUB unido não passou na validação interna.');
    }
    const chapterNavigation = validateChapterTargets(merged, volumeToc);
    const audit = auditFinalEpub(temporaryFile);
    const epubcheck = runEpubcheck(temporaryFile);
    finalValidation = {
      structuringAuditOk: audit.validation.ok,
      structuringAudit: audit.validation,
      chapterNavigation,
      epubcheck
    };
    if (!audit.validation.ok || !epubcheck.ok) {
      const failure = {
        status: 'blocked',
        outputFile: null,
        selectedVolumes: verified.sources.map((source) => source.volume),
        validation: { before: verified.sourceValidation, after: finalValidation }
      };
      if (reportFile) writeReport(reportFile, failure);
      throw new Error(`EPUB final não passou na validação. Consulte ${reportFile || 'o relatório de validação'}.`);
    }
    fs.renameSync(temporaryFile, outputFile);
  } catch (error) {
    if (fs.existsSync(temporaryFile)) fs.unlinkSync(temporaryFile);
    throw error;
  }

  const report = {
    status: 'success', outputFile, title, author, language,
    volumes: verified.sources.map(({ volume, name, spineItems, manifestItems, tocEntries }) => ({ volume, name, spineItems, manifestItems, tocEntries })),
    totalSpineItems: spine.length,
    totalManifestItems: manifest.length + 2,
    tocVolumeCount: volumeToc.length,
    chapterIndex: chapterIndexReport,
    validation: { before: verified.sourceValidation, after: finalValidation }
  };
  if (reportFile) writeReport(reportFile, report);
  return report;
}

function normalizeXhtmlForFinal(buffer) {
  let text = buffer.toString('utf8');
  if (/<style\b|<p\b/i.test(text)) {
    const $ = cheerio.load(text, { xmlMode: true, decodeEntities: false });
    let changed = false;
    $('style').each((_, element) => {
      if (!/(?:immersive-translate|\bimt-)/i.test($(element).text())) return;
      $(element).remove();
      changed = true;
    });
    $('p').each((_, element) => {
      if (!$(element).find('h1,h2,h3,h4,h5,h6,ul,ol,div,section,table,blockquote').length) return;
      element.name = 'div';
      changed = true;
    });
    if (changed) text = $.xml();
  }
  text = text.replace(/<html\b([^>]*)>/i, (_, attributes) => {
    const cleaned = attributes.replace(/\s(?:xml:)?lang\s*=\s*(["']).*?\1/gi, '');
    return `<html${cleaned} lang="pt-BR" xml:lang="pt-BR">`;
  });
  text = text.replace(/\s(?:default-translate|imt-state)\s*=\s*(["']).*?\1/gi, '');
  text = text.replace(/<img\b([^>]*)>/gi, (tag, attributes) => {
    if (/(?:^|\s)alt\s*=/.test(attributes)) return tag;
    return tag.replace(/(\s*\/?>)$/, ' alt="Ilustração"$1');
  });
  return Buffer.from(text);
}

export function runEpubcheck(epubPath) {
  if (!fs.existsSync(EPUBCHECK_JAR)) return { status: 'unavailable', ok: false, errorCount: 0, warningCount: 0, error: `EPUBCheck não encontrado: ${EPUBCHECK_JAR}` };
  const result = spawnSync('java', ['-jar', EPUBCHECK_JAR, epubPath], { encoding: 'utf8', maxBuffer: 30_000_000 });
  const lines = `${result.stdout || ''}\n${result.stderr || ''}`.split(/\r?\n/);
  const errors = lines.filter((line) => /^(?:ERROR|FATAL)\(/.test(line));
  const warnings = lines.filter((line) => /^WARNING\(/.test(line));
  const codeCounts = {};
  const examplesByCode = {};
  for (const line of [...errors, ...warnings]) {
    const code = /^(?:ERROR|FATAL|WARNING)\(([^)]+)\)/.exec(line)?.[1] || 'UNKNOWN';
    codeCounts[code] = (codeCounts[code] || 0) + 1;
    if (!examplesByCode[code]) examplesByCode[code] = [];
    if (examplesByCode[code].length < 3) examplesByCode[code].push(line.slice(0, 400));
  }
  const unavailable = Boolean(result.error) || result.status === null;
  return {
    status: unavailable ? 'unavailable' : result.status === 0 ? 'passed' : 'failed',
    ok: result.status === 0 && !unavailable,
    errorCount: errors.length,
    warningCount: warnings.length,
    codeCounts,
    examplesByCode,
    examples: [...errors, ...warnings].slice(0, 20).map((line) => line.slice(0, 400)),
    error: result.error?.message || (result.status === null ? `EPUBCheck encerrado por sinal: ${result.signal || 'desconhecido'}` : null)
  };
}

function writeReport(reportFile, report) {
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
}

function countTocEntries(epub) {
  return readTocEntries(epub, '').reduce(function count(total, item) { return total + 1 + item.children.reduce(count, 0); }, 0);
}

function headingIdentity(value) {
  const text = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const chapter = /^capitulo\s*(\d+)\b/.exec(text);
  if (chapter) return `chapter-${Number(chapter[1])}`;
  if (/^prologo\b/.test(text)) return 'prologue';
  if (/^epilogo\b/.test(text)) return 'epilogue';
  return null;
}

function validateChapterTargets(epub, volumes) {
  let entryCount = 0;
  for (const volume of volumes) {
    for (const chapter of volume.children) {
      entryCount++;
      const [file, fragment] = chapter.href.split('#', 2);
      const fullPath = `OEBPS/${file}`;
      const entry = epub.zip.getEntry(fullPath);
      if (!entry) throw new Error(`Sumário aponta para arquivo ausente: ${chapter.href}`);
      if (!fragment) continue;
      const $ = cheerio.load(entry.getData().toString('utf8'), { xmlMode: true });
      const target = $('[id]').filter((_, element) => $(element).attr('id') === decodeURIComponent(fragment));
      if (target.length !== 1) throw new Error(`Sumário aponta para âncora inválida: ${chapter.href}`);
      const expected = headingIdentity(chapter.label);
      if (expected && headingIdentity(target.text()) !== expected) {
        throw new Error(`Sumário não corresponde ao capítulo em ${chapter.href}`);
      }
    }
  }
  return { volumeCount: volumes.length, entryCount, targetsValid: true };
}

function readTocEntries(epub, prefix) {
  const toc = epub.navItems[0] || epub.ncxItems[0];
  if (!toc) return spineFallback(epub, prefix);
  const xml = epub.zip.getEntry(toc.fullPath)?.getData().toString('utf8') || '';
  const $ = cheerio.load(xml, { xmlMode: true });
  let result = [];
  if (epub.navItems.length) {
    const nav = $('nav').filter((_, element) => $(element).attr('epub:type') === 'toc').first();
    const selected = nav.length ? nav : $('nav').first();
    const walk = (ol) => $(ol).children('li').toArray().flatMap((li) => {
      const a = $(li).children('a').first();
      const href = resolveTocHref(epub, toc.fullPath, prefix, a.attr('href'));
      const children = $(li).children('ol').first();
      const item = href ? [{ label: a.text().trim() || 'Seção', href, children: children.length ? walk(children) : [] }] : [];
      return item;
    });
    result = walk(selected.children('ol').first());
  } else {
    const walk = (elements) => elements.flatMap((element) => {
      const href = resolveTocHref(epub, toc.fullPath, prefix, $(element).children('content').first().attr('src'));
      return href ? [{ label: $(element).children('navLabel').first().text().trim() || 'Seção', href, children: walk($(element).children('navPoint').toArray()) }] : [];
    });
    result = walk($('navMap').children('navPoint').toArray());
  }
  return result.length ? sortTocEntries(epub, prefix, result) : spineFallback(epub, prefix);
}

function sortTocEntries(epub, prefix, entries) {
  const spineOrder = new Map(epub.spineItems.map((item, index) => [item.fullPath, index]));
  const documentCache = new Map();
  const position = (entry) => {
    const target = entry.href.slice(prefix.length + 1);
    const [fullPath, fragment] = target.split('#', 2);
    const spineIndex = spineOrder.get(fullPath) ?? Number.POSITIVE_INFINITY;
    if (!fragment) return [spineIndex, 0];
    if (!documentCache.has(fullPath)) {
      documentCache.set(fullPath, epub.zip.getEntry(fullPath)?.getData().toString('utf8') || '');
    }
    const escaped = decodeURIComponent(fragment).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`\\bid\\s*=\\s*["']${escaped}["']`).exec(documentCache.get(fullPath));
    return [spineIndex, match ? match.index : Number.POSITIVE_INFINITY];
  };
  return entries
    .map((entry, index) => ({ ...entry, children: sortTocEntries(epub, prefix, entry.children), originalIndex: index }))
    .sort((a, b) => {
      const [aSpine, aOffset] = position(a);
      const [bSpine, bOffset] = position(b);
      return aSpine - bSpine || aOffset - bOffset || a.originalIndex - b.originalIndex;
    })
    .map(({ originalIndex, ...entry }) => entry);
}

function resolveTocHref(epub, tocPath, prefix, href) {
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return null;
  const [file, fragment = ''] = href.split('#', 2);
  const decoded = decodeURIComponent(file);
  const fullPath = path.posix.normalize(path.posix.join(path.posix.dirname(tocPath), decoded));
  if (!epub.zip.getEntry(fullPath)) return null;
  return `${prefix}/${fullPath}${fragment ? `#${fragment}` : ''}`;
}

function spineFallback(epub, prefix) {
  return epub.spineItems.map((item, index) => ({
    label: `Parte ${index + 1}`,
    href: `${prefix}/${item.fullPath}`,
    children: []
  }));
}

function navXhtml(volumes, language) {
  const render = (items) => `<ol>${items.map((item) => `<li><a href="${escapeXml(encodeURI(item.href))}">${escapeXml(item.label)}</a>${item.children.length ? render(item.children) : ''}</li>`).join('')}</ol>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(language)}" xml:lang="${escapeXml(language)}"><head><title>Sumário</title></head><body><nav epub:type="toc" id="toc"><h1>Sumário</h1>${render(volumes)}</nav></body></html>`;
}

function ncxXml(volumes, identifier, title) {
  let playOrder = 0;
  let nextId = 0;
  const orderByTarget = new Map();
  const render = (items) => items.map((item) => {
    const target = encodeURI(item.href);
    if (!orderByTarget.has(target)) orderByTarget.set(target, ++playOrder);
    const order = orderByTarget.get(target);
    return `<navPoint id="nav-${++nextId}" playOrder="${order}"><navLabel><text>${escapeXml(item.label)}</text></navLabel><content src="${escapeXml(target)}"/>${render(item.children)}</navPoint>`;
  }).join('');
  const points = render(volumes);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${escapeXml(identifier)}"/><meta name="dtb:depth" content="3"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>${escapeXml(title)}</text></docTitle><navMap>${points}</navMap></ncx>`;
}

function opfXml({ identifier, modified, title, author, language, manifest, spine, coverId }) {
  const items = manifest.map((item) => `<item id="${item.id}" href="${escapeXml(encodeURI(item.href))}" media-type="${escapeXml(item.mediaType)}"${item.properties.length ? ` properties="${escapeXml(item.properties.join(' '))}"` : ''}/>`).join('');
  const refs = spine.map((item) => `<itemref idref="${item.idref}"${item.linear === 'no' ? ' linear="no"' : ''}/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">${escapeXml(identifier)}</dc:identifier><dc:title>${escapeXml(title)}</dc:title><dc:creator>${escapeXml(author)}</dc:creator><dc:language>${escapeXml(language)}</dc:language><meta property="dcterms:modified">${escapeXml(modified)}</meta>${coverId ? `<meta name="cover" content="${coverId}"/>` : ''}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${items}</manifest><spine toc="ncx">${refs}</spine></package>`;
}

function containerXml() {
  return '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
}
