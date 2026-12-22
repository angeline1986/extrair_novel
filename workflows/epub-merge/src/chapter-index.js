import * as cheerio from 'cheerio';
import path from 'node:path';

const HEADING = /^(cap[ií]tulo\s*(\d+)\s*:?\s*|pr[oó]logo\b\s*:?\s*|ep[ií]logo\b\s*:?\s*)/i;
const NEEDS_CONTINUATION = /(?:\b(?:a|o|de|da|do|das|dos|em|no|na|para|com|um|uma|cada|parte|terceira)|[-(])$/i;

function clean(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function removePreservingIds($, element) {
  const ids = $(element).find('[id]').addBack('[id]').map((_, node) => $(node).attr('id')).get();
  for (const id of ids) $(element).before($('<p></p>').attr('id', id));
  $(element).remove();
}

function chapterParts(text) {
  const value = clean(text);
  const match = HEADING.exec(value);
  if (!match) return null;
  const key = match[2] ? `chapter-${Number(match[2])}` : /^pr/i.test(match[1]) ? 'prologue' : 'epilogue';
  const following = value.slice(match[0].length).split(/cap[ií]tulo\s*\d+\s*:?/i, 1)[0].trim();
  const label = match[2]
    ? `Capítulo ${Number(match[2])}${following ? `: ${following}` : ''}`
    : `${key === 'prologue' ? 'Prólogo' : 'Epílogo'}${following ? `: ${following}` : ''}`;
  return { key, label };
}

function scoreCandidate(elements, index, $) {
  let prose = 0;
  for (let offset = 1; offset <= 18 && index + offset < elements.length; offset++) {
    const text = clean($(elements[index + offset]).text());
    if (chapterParts(text)) break;
    if (text.length > 60) prose += text.length;
  }
  return prose;
}

function expandHeading(text, elements, index, $) {
  const current = clean(text);
  const title = chapterParts(current);
  if (!title) return null;
  const next = clean($(elements[index + 1]).text());
  if ((!NEEDS_CONTINUATION.test(current) && !next.startsWith('(')) || !next || next.length > 45 || chapterParts(next) || /[.!?]$/.test(next)) return title;
  return chapterParts(`${current} ${next}`) || title;
}

export function buildChapterIndex(epub, prefix, { titleOverrides = {} } = {}) {
  const documents = new Map();
  const candidates = [];
  const printedTocTitles = new Map();
  for (const [spineIndex, item] of epub.spineItems.entries()) {
    if (!/^(?:application\/xhtml\+xml|text\/html)$/.test(item.mediaType)) continue;
    const original = epub.zip.getEntry(item.fullPath)?.getData().toString('utf8');
    if (!original) continue;
    const $ = cheerio.load(original, { xmlMode: true, decodeEntities: false });
    const elements = $('body p, body h1, body h2, body h3, body h4, body h5, body h6').toArray();
    documents.set(item.fullPath, { $, original });
    for (const [elementIndex, element] of elements.entries()) {
      const value = clean($(element).text());
      if (/^\d+\.\s*(?:cap[ií]tulo\s*\d+|pr[oó]logo|ep[ií]logo)/i.test(value)) {
        const entries = [...value.matchAll(/(?:^|\s)\d+\.\s*(?:cap[ií]tulo\s*(\d+)\s*:|pr[oó]logo\b|ep[ií]logo\b)/gi)];
        entries.forEach((match, index) => {
          if (!match[1]) return;
          const title = value.slice(match.index + match[0].length, entries[index + 1]?.index ?? value.length).trim();
          if (title) printedTocTitles.set(`chapter-${Number(match[1])}`, `Capítulo ${Number(match[1])}: ${title}`);
        });
      }
      if (value.length > 1200) continue;
      const heading = expandHeading(value, elements, elementIndex, $);
      if (!heading) continue;
      candidates.push({ ...heading, fullPath: item.fullPath, spineIndex, elementIndex, element, score: scoreCandidate(elements, elementIndex, $) });
    }
  }

  const best = new Map();
  for (const candidate of candidates) {
    const previous = best.get(candidate.key);
    if (!previous || candidate.score > previous.score || (candidate.score === previous.score && candidate.spineIndex * 1_000_000 + candidate.elementIndex > previous.spineIndex * 1_000_000 + previous.elementIndex)) {
      best.set(candidate.key, candidate);
    }
  }
  const chosen = [...best.values()].sort((a, b) => a.spineIndex - b.spineIndex || a.elementIndex - b.elementIndex);
  const missingOverrides = Object.keys(titleOverrides).filter((number) => !best.has(`chapter-${Number(number)}`));
  if (missingOverrides.length) throw new Error(`Capítulos com título de referência não encontrados: ${missingOverrides.join(', ')}.`);
  const usePrintedToc = printedTocTitles.size >= 5;
  for (const candidate of chosen) {
    const number = /^chapter-(\d+)$/.exec(candidate.key)?.[1];
    if (number && titleOverrides[number]) {
      candidate.label = `Capítulo ${Number(number)}: ${titleOverrides[number]}`;
      continue;
    }
    if (usePrintedToc && printedTocTitles.has(candidate.key)) {
      candidate.label = printedTocTitles.get(candidate.key);
      continue;
    }
    const fuller = candidates
      .filter((item) => item.key === candidate.key && item.label.length > candidate.label.length + 3 && item.label.length < 120)
      .sort((a, b) => b.label.length - a.label.length)[0];
    if (fuller) candidate.label = fuller.label;
  }
  const existingIds = new Map();
  for (const [fullPath, doc] of documents) existingIds.set(fullPath, new Set(doc.$('[id]').map((_, element) => doc.$(element).attr('id')).get()));
  const children = chosen.map((candidate) => {
    const doc = documents.get(candidate.fullPath);
    const ids = existingIds.get(candidate.fullPath);
    const base = `merge-${candidate.key}`;
    let id = base;
    for (let suffix = 2; ids.has(id); suffix++) id = `${base}-${suffix}`;
    ids.add(id);
    const previousId = doc.$(candidate.element).attr('id');
    if (previousId) doc.$(candidate.element).prepend(doc.$('<a></a>').attr('id', previousId));
    doc.$(candidate.element).attr('id', id);
    return { label: candidate.label, href: `${prefix}/${candidate.fullPath}#${id}`, children: [] };
  });
  const chosenElements = new Set(chosen.map((candidate) => candidate.element));
  const skippedSpinePaths = new Set();
  const modifiedPaths = new Set(chosen.map((candidate) => candidate.fullPath));
  if (usePrintedToc && chosen.length) {
    const firstChapter = chosen[0];
    const doc = documents.get(firstChapter.fullPath);
    if (doc) {
      const elements = doc.$('body p, body h1, body h2, body h3, body h4, body h5, body h6').toArray();
      for (const element of elements.slice(0, firstChapter.elementIndex)) {
        if (!/^\d+\.\s+\S/.test(clean(doc.$(element).text()))) continue;
        removePreservingIds(doc.$, element);
        modifiedPaths.add(firstChapter.fullPath);
      }
    }
  }
  for (const [fullPath, doc] of documents) {
    const duplicates = candidates.filter((candidate) => candidate.fullPath === fullPath && !chosenElements.has(candidate.element));
    if (!duplicates.length) continue;
    const shortDuplicatePage = !chosen.some((candidate) => candidate.fullPath === fullPath)
      && clean(doc.$('body').text()).length < 1500
      && doc.$('body img, body svg').length === 0;
    if (shortDuplicatePage) {
      skippedSpinePaths.add(fullPath);
      continue;
    }
    for (const duplicate of duplicates) removePreservingIds(doc.$, duplicate.element);
    modifiedPaths.add(fullPath);
    doc.$('body p, body h1, body h2').filter((_, element) => /^(?:table of contents|sum[aá]rio|[ií]ndice)$/i.test(clean(doc.$(element).text()))).each((_, element) => removePreservingIds(doc.$, element));
  }
  const firstChapter = chosen[0];
  if (firstChapter) {
    const prefixHasPrintedToc = candidates.filter((candidate) => candidate.fullPath === firstChapter.fullPath && candidate.elementIndex < firstChapter.elementIndex).length >= 3;
    if (prefixHasPrintedToc) {
      const doc = documents.get(firstChapter.fullPath);
      for (const element of doc.$('body p, body h1, body h2, body h3, body h4, body h5, body h6').toArray()) {
        if (element === firstChapter.element) break;
        removePreservingIds(doc.$, element);
      }
      modifiedPaths.add(firstChapter.fullPath);
    }
  }
  let splitHeadings = 0;
  if (usePrintedToc) {
    const fold = (value) => clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (const candidate of chosen) {
      if (!printedTocTitles.has(candidate.key) || candidate.element.name !== 'p') continue;
      const doc = documents.get(candidate.fullPath);
      const $heading = doc.$(candidate.element);
      if ($heading.children().toArray().some((element) => element.name !== 'a' || clean(doc.$(element).text()))) continue;
      const fullText = clean($heading.text());
      const title = candidate.label;
      if (fold(fullText.slice(0, title.length)) !== fold(title)) continue;
      const prose = fullText.slice(title.length).trim();
      const paragraphClass = $heading.attr('class');
      $heading.contents().filter((_, node) => node.type === 'text').each((_, node) => { node.data = ''; });
      candidate.element.name = 'h1';
      $heading.removeAttr('class');
      $heading.append(doc.$('<span></span>').text(title));
      if (prose) {
        const $paragraph = doc.$('<p></p>').text(prose);
        if (paragraphClass) $paragraph.attr('class', paragraphClass);
        $heading.after($paragraph);
      }
      modifiedPaths.add(candidate.fullPath);
      splitHeadings++;
    }
  }
  let correctedHeadings = 0;
  const fold = (value) => clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  for (const candidate of chosen) {
    const number = /^chapter-(\d+)$/.exec(candidate.key)?.[1];
    if (!number || !titleOverrides[number]) continue;
    const doc = documents.get(candidate.fullPath);
    const $heading = doc.$(candidate.element);
    const originalTitle = clean($heading.text());
    if (fold(originalTitle) === fold(candidate.label)) continue;
    if ($heading.children().toArray().some((element) => element.name !== 'a' || clean(doc.$(element).text()))) {
      throw new Error(`Não foi possível corrigir o cabeçalho do capítulo ${number}: marcação interna inesperada.`);
    }
    const continuation = fold(candidate.label).startsWith(fold(originalTitle))
      ? candidate.label.slice(originalTitle.length).trim()
      : '';
    if (continuation) {
      const $paragraph = $heading.next();
      const node = $paragraph.is('p') ? $paragraph.contents().filter((_, item) => item.type === 'text').first().get(0) : null;
      const leading = node ? /^\s*/.exec(node.data)[0].length : 0;
      if (!node || fold(node.data.slice(leading, leading + continuation.length)) !== fold(continuation)) {
        throw new Error(`Não foi possível localizar a continuação do título do capítulo ${number}.`);
      }
      node.data = node.data.slice(leading + continuation.length).replace(/^\s+/, '');
    }
    $heading.contents().filter((_, node) => node.type === 'text').each((_, node) => { node.data = ''; });
    $heading.append(doc.$('<span></span>').text(candidate.label));
    modifiedPaths.add(candidate.fullPath);
    correctedHeadings++;
  }
  for (const [fullPath, doc] of documents) {
    doc.$('body, body *').contents().filter((_, node) => node.type === 'text').each((_, node) => {
      const cleaned = node.data.replace(/\b\d{1,3}\s+(?=https?:\/\/kusuriyalmoficial\.blogspot\.com\/?)/gi, '')
        .replace(/https?:\/\/kusuriyalmoficial\.blogspot\.com\/?/gi, '');
      if (cleaned !== node.data) {
        node.data = cleaned;
        modifiedPaths.add(fullPath);
      }
    });
    const watermarks = doc.$('body p').filter((_, element) => {
      const value = clean(doc.$(element).text());
      return /^https?:\/\/(?:kusuriyalmoficial\.blogspot\.com|mp4directs\.com)\/?$/i.test(value)
        || /^Goldenagato\s*\|\s*mp4directs\.com$/i.test(value)
        || /^\d{1,3}$/.test(value);
    });
    if (watermarks.length) {
      watermarks.each((_, element) => removePreservingIds(doc.$, element));
      modifiedPaths.add(fullPath);
    }
  }
  const incoming = new Set();
  for (const item of epub.manifestItems.filter((item) => /^(?:application\/xhtml\+xml|text\/html)$/.test(item.mediaType))) {
    const source = epub.zip.getEntry(item.fullPath)?.getData().toString('utf8');
    if (!source) continue;
    const $ = cheerio.load(source, { xmlMode: true });
    $('[href]').each((_, element) => {
      const href = $(element).attr('href');
      if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return;
      const file = href.split('#', 1)[0];
      if (!file) return;
      try { incoming.add(path.posix.normalize(path.posix.join(path.posix.dirname(item.fullPath), decodeURIComponent(file)))); } catch { /* Invalid source URL remains subject to EPUBCheck. */ }
    });
  }
  const removedSpinePaths = new Set([...skippedSpinePaths].filter((fullPath) => !incoming.has(fullPath)));
  const xhtmlByPath = new Map();
  for (const [fullPath, doc] of documents) {
    if (modifiedPaths.has(fullPath)) xhtmlByPath.set(fullPath, Buffer.from(doc.$.xml()));
  }
  return { children, xhtmlByPath, skippedSpinePaths, removedSpinePaths, incomingPaths: incoming, splitHeadings, correctedHeadings, detected: chosen.map(({ key, label, fullPath, score }) => ({ key, label, fullPath, score })) };
}
