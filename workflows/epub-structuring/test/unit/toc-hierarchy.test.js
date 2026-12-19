import test from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { analyzeToc } from '../../src/analyzers/toc-analyzer.js';
import { preserveTocHierarchy, buildTocTree } from '../../src/utils/toc-hierarchy.js';
import { buildNavXhtml } from '../../src/builders/nav-builder.js';
import { buildNcx } from '../../src/builders/ncx-builder.js';

const titles = ['Volume 1', 'Volume 8.5', 'Volume 12'];
const chapters = titles.flatMap((title, volume) => [0, 1].map((offset) => ({
  title: `Capítulo ${offset + 1} - História`,
  href: `source-${volume}-${offset}.xhtml`,
  fullPath: `EPUB/source-${volume}-${offset}.xhtml`,
  chapterNumber: volume * 2 + offset + 1,
  tocAncestors: [{ id: `v${volume}`, label: title }]
})));

for (const format of ['NCX', 'NAV']) {
  test(`preserves original volume hierarchy from ${format} after chapter filenames change`, () => {
    const source = { chapters };
    const original = format === 'NCX' ? buildNcx(source, {}) : buildNavXhtml(source, 'pt-BR');
    const toc = analyzeToc(fakeEpub(original, format));
    assert.equal(toc.entryCount, 9);
    assert.equal(toc.chapterEntryCount, 6);
    assert.equal(toc.groupCount, 3);
    const report = preserveTocHierarchy({ chapters: chapters.map(({ tocAncestors, ...chapter }) => chapter) }, toc);
    report.chapters = report.chapters.map((chapter) => ({ ...chapter, href: `chapter_${chapter.chapterNumber}.xhtml` }));
    const nav = buildNavXhtml(report, 'pt-BR');
    const $ = cheerio.load(nav, { xmlMode: true });
    assert.deepEqual($('nav > ol > li > span').map((_, el) => $(el).text()).get(), titles);
    assert.equal($('nav > ol > li > ol > li').length, 6);
    assert.equal($('nav a[href^="source-"]').length, 0);
    const ncx = buildNcx(report, {});
    const final = analyzeToc(fakeEpub(ncx, 'NCX'));
    assert.deepEqual(final.entries.filter((entry) => !entry.isGroup).map((entry) => entry.ancestors.map((ancestor) => ancestor.label)),
      chapters.map((chapter) => chapter.tocAncestors.map((ancestor) => ancestor.label)));
    assert.match(ncx, /name="dtb:depth" content="2"/);
    const parsed = cheerio.load(ncx, { xmlMode: true });
    assert.equal(new Set(parsed('navPoint').map((_, el) => parsed(el).attr('id')).get()).size, 9);
    for (const group of parsed('navMap > navPoint').toArray()) {
      assert.equal(parsed(group).attr('playOrder'), parsed(group).children('navPoint').first().attr('playOrder'));
    }
  });
}

test('keeps ungrouped chapters and repeated group labels in reading order', () => {
  const tree = buildTocTree({ chapters: [
    { title: 'Prólogo', href: 'p.xhtml' },
    { title: 'A', href: 'a.xhtml', tocAncestors: [{ id: 'one', label: 'Volume' }] },
    { title: 'B', href: 'b.xhtml', tocAncestors: [{ id: 'two', label: 'Volume' }] },
    { title: 'Epílogo', href: 'e.xhtml' }
  ] });
  assert.deepEqual(tree.map((item) => item.title), ['Prólogo', 'Volume', 'Volume', 'Epílogo']);
  assert.deepEqual(tree.filter((item) => item.children).map((item) => item.children[0].href), ['a.xhtml', 'b.xhtml']);
});

test('nested groups preserve labels with XML characters and report their depth', () => {
  const report = { chapters: [{ title: 'Capítulo', href: 'c.xhtml', tocAncestors: [
    { id: 'v', label: 'Volume & extras' }, { id: 'p', label: 'Parte <final>' }
  ] }] };
  for (const format of ['NCX', 'NAV']) {
    const xml = format === 'NCX' ? buildNcx(report, {}) : buildNavXhtml(report, 'pt-BR');
    const toc = analyzeToc(fakeEpub(xml, format));
    assert.deepEqual(toc.entries.at(-1).ancestors.map((item) => item.label), ['Volume & extras', 'Parte <final>']);
    if (format === 'NCX') assert.match(xml, /name="dtb:depth" content="3"/);
  }
});

test('flat books remain flat and absent TOC produces empty analysis', () => {
  const report = { chapters: [{ title: 'Capítulo', href: 'c.xhtml' }] };
  const toc = analyzeToc(fakeEpub(buildNcx(report, {}), 'NCX'));
  assert.equal(toc.entryCount, 1);
  assert.equal(toc.groupCount, 0);
  assert.deepEqual(toc.entries[0].ancestors, []);
  assert.equal(analyzeToc({}).chapterEntryCount, 0);
});

function fakeEpub(xml, format) {
  const fullPath = `EPUB/${format === 'NCX' ? 'toc.ncx' : 'nav.xhtml'}`;
  return { ncxItems: format === 'NCX' ? [{ fullPath }] : [], navItems: format === 'NAV' ? [{ fullPath }] : [],
    zip: { getEntry: (name) => name === fullPath ? { getData: () => Buffer.from(xml) } : null } };
}
