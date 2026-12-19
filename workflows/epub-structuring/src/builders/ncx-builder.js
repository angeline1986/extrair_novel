import { escapeXml } from '../utils/xml-utils.js';
import { buildTocTree } from '../utils/toc-hierarchy.js';

export function buildNcx(updatedChapterReport, metadata) {
  const uid = escapeXml(metadata.identifier || 'generated-id');
  const title = escapeXml(metadata.title || 'Livro');
  let order = 0;
  let maxDepth = 1;
  const targetOrder = new Map();
  function renderItems(items, depth = 1) {
    maxDepth = Math.max(maxDepth, depth);
    return items.map((chapter) => {
      const index = ++order;
      if (!targetOrder.has(chapter.href)) targetOrder.set(chapter.href, targetOrder.size + 1);
      const label = escapeXml(chapter.title);
      return `    <navPoint id="navPoint-${index}" playOrder="${targetOrder.get(chapter.href)}">
      <navLabel><text>${label}</text></navLabel>
      <content src="${escapeXml(chapter.href)}"/>
${chapter.children ? renderItems(chapter.children, depth + 1) : ''}
    </navPoint>`;
    }).join('\n');
  }
  const navPoints = renderItems(buildTocTree(updatedChapterReport));
  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${uid}"/>
    <meta name="dtb:depth" content="${maxDepth}"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${title}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>`;
}
