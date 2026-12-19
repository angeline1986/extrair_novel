import { escapeXml } from '../utils/xml-utils.js';
import { normalizeLanguageTag } from '../utils/language-utils.js';
import { buildTocTree } from '../utils/toc-hierarchy.js';

export function buildNavXhtml(updatedChapterReport, language) {
  const lang = normalizeLanguageTag(language || 'pt');
  const items = renderItems(buildTocTree(updatedChapterReport));
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(lang)}" xml:lang="${escapeXml(lang)}">
<head>
  <title>Sumário</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Sumário</h1>
    <ol>
${items}
    </ol>
  </nav>
</body>
</html>`;
}

function renderItems(items) {
  return items.map((item) => {
    const title = escapeXml(item.title);
    return item.children
      ? `      <li><span>${title}</span><ol>\n${renderItems(item.children)}\n      </ol></li>`
      : `      <li><a href="${escapeXml(item.href)}">${title}</a></li>`;
  }).join('\n');
}
