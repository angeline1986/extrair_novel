// Keep hierarchy attached to chapters when their original hrefs are replaced by
// generated XHTML names. Ambiguous groups within the same file are not guessed.
export function preserveTocHierarchy(chapterReport, tocReport) {
  const byPath = new Map();
  for (const entry of tocReport.entries || []) {
    if (entry.isGroup) continue;
    for (const target of new Set([entry.src, entry.fullPath].filter(Boolean).map(stripAnchor))) {
      const paths = byPath.get(target) || new Map();
      const ancestors = entry.ancestors || [];
      paths.set(JSON.stringify(ancestors), ancestors);
      byPath.set(target, paths);
    }
  }
  return {
    ...chapterReport,
    chapters: chapterReport.chapters.map((chapter) => {
      const paths = byPath.get(stripAnchor(chapter.sourceFullPath || chapter.fullPath)) ||
        byPath.get(stripAnchor(chapter.sourceHref || chapter.href));
      return paths?.size === 1 ? { ...chapter, tocAncestors: [...paths.values()][0] } : chapter;
    })
  };
}

export function buildTocTree(chapterReport) {
  const root = [];
  let stack = [];
  for (const item of [...(chapterReport.supplementalItems || []), ...chapterReport.chapters]) {
    const ancestors = item.tocAncestors || [];
    let common = 0;
    while (common < ancestors.length && common < stack.length &&
      stack[common].id === ancestors[common].id && stack[common].label === ancestors[common].label) common++;
    stack = stack.slice(0, common);
    for (const ancestor of ancestors.slice(common)) {
      const group = { ...ancestor, title: ancestor.label, href: item.href, children: [] };
      (stack.at(-1)?.children || root).push(group);
      stack.push(group);
    }
    (stack.at(-1)?.children || root).push({ title: item.finalTitle || item.title, href: item.href });
  }
  return root;
}

function stripAnchor(value) {
  return String(value || '').split('#')[0];
}
