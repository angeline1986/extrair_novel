import { XMLParser } from 'fast-xml-parser';
import { readZipText } from '../utils/zip-utils.js';
import { toArray } from '../utils/object-utils.js';
import path from 'node:path';
import * as cheerio from 'cheerio';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });

export function analyzeToc(epub) {
  const ncxItem = epub.ncxItems?.[0];
  if (!ncxItem) {
    const navItem = epub.navItems?.[0];
    const entries = navItem ? readNavEntries(epub, navItem) : [];
    return summarizeEntries({ hasNcx: false, hasNav: Boolean(navItem), entries });
  }

  const xml = readZipText(epub.zip, ncxItem.fullPath);
  const data = parser.parse(xml);
  const navPoints = toArray(data.ncx?.navMap?.navPoint);
  const entries = flattenNavPoints(navPoints).filter((entry) => entry.src);
  for (const entry of entries) entry.fullPath = resolveTarget(ncxItem.fullPath, entry.src);

  return summarizeEntries({
    hasNcx: true,
    hasNav: epub.navItems?.length > 0,
    ncxPath: ncxItem.fullPath,
    entries
  });
}

function flattenNavPoints(points, ancestors = [], prefix = '') {
  return points.flatMap((point, index) => {
    const key = `${prefix}${index + 1}`;
    const children = toArray(point.navPoint);
    const entry = {
      id: point['@_id'] || '',
      playOrder: Number(point['@_playOrder'] || 0),
      level: ancestors.length + 1,
      ancestors,
      isGroup: children.length > 0,
      label: normalizeLabel(getLabel(point)),
      src: point.content?.['@_src'] || ''
    };
    return [entry, ...flattenNavPoints(children, [...ancestors, { id: key, label: entry.label }], `${key}.`)];
  });
}

function summarizeEntries(report) {
  return {
    ...report,
    entryCount: report.entries.length,
    chapterEntryCount: report.entries.filter((entry) => !entry.isGroup).length,
    groupCount: report.entries.filter((entry) => entry.isGroup).length
  };
}

function resolveTarget(documentPath, href) {
  return path.posix.normalize(path.posix.join(path.posix.dirname(documentPath), decodeURI(href.split('#')[0])));
}

function readNavEntries(epub, navItem) {
  const $ = cheerio.load(readZipText(epub.zip, navItem.fullPath), { xmlMode: true });
  const nav = $('nav').filter((_, node) => String($(node).attr('epub:type') || '').split(/\s+/).includes('toc')).first();
  function visit(list, ancestors = [], prefix = '') {
    return list.children('li').toArray().flatMap((li, index) => {
      const key = `${prefix}${index + 1}`;
      const node = $(li);
      const label = normalizeLabel(node.children('a, span').first().text());
      const children = node.children('ol');
      const src = node.children('a').first().attr('href') || children.find('a').first().attr('href') || '';
      const entry = { id: key, label, src, fullPath: resolveTarget(navItem.fullPath, src),
        level: ancestors.length + 1, ancestors, isGroup: children.children('li').length > 0 };
      return [entry, ...visit(children, [...ancestors, { id: key, label }], `${key}.`)];
    });
  }
  return visit(nav.children('ol')).filter((entry) => entry.src);
}

function getLabel(point) {
  const text = point.navLabel?.text;
  if (typeof text === 'object') return text['#text'] || '';
  return String(text || '').trim();
}

function normalizeLabel(text) {
  // XML/DOM parsers already decoded the label; literal angle brackets are text.
  return String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}
