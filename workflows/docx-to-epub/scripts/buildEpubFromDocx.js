import fs from "fs";
import path from "path";
import archiver from "archiver";
import { v4 as uuidv4 } from "uuid";
import { marked } from "marked";
import {
  ensureDir,
  cleanDir,
  writeFile,
  escapeHtml,
  cleanText,
} from "../../../src/io/fileUtils.js";
import {
  readVolumeText,
  parseVolumeFromText,
  parseStandaloneChapter,
  sortVolumeFiles,
} from "../../../src/io/docxReader.js";

// =====================================================
// Gera EPUB único a partir dos DOCX e TXT do workflow docx-to-epub/input/
// Estrutura esperada:
// Volume X
// Capítulo Y: ...
// parágrafos...
// =====================================================

const INPUT_DIR = path.join(process.cwd(), "workflows/docx-to-epub/input");
const COVER_FILE = path.join(process.cwd(), "workflows/docx-to-epub/assets/cover2.jpg");
const BOOK_CONFIG_FILE = path.join(process.cwd(), "workflows/docx-to-epub/assets/book.json");
const OUTPUT_DIR = path.join(process.cwd(), "workflows/docx-to-epub/output");

const BUILD_DIR = path.join(process.cwd(), "workflows/docx-to-epub/output/.temp");
const META_INF = path.join(BUILD_DIR, "META-INF");
const OEBPS = path.join(BUILD_DIR, "OEBPS");
const IMAGES = path.join(OEBPS, "images");

function bookSettings(chapterMode, chapterCount) {
  const config = fs.existsSync(BOOK_CONFIG_FILE)
    ? JSON.parse(fs.readFileSync(BOOK_CONFIG_FILE, "utf8"))
    : {};
  const title = config.title || (chapterMode ? `Episódios 1-${chapterCount}` : "Winter Field");
  const author = config.author ?? (chapterMode ? "" : "straewgibl");
  const language = config.language || "pt-BR";
  const safeTitle = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " - ").replace(/\s+/g, " ").trim();
  const fileName = (config.title || chapterMode) ? `${safeTitle}.epub` : "Winter_Field_PTBR_corrigido.epub";
  return { title, author, language, id: uuidv4(), outputFile: path.join(OUTPUT_DIR, fileName) };
}

// helpers moved to src/io (fileUtils, docxReader)

// =====================================================
// PARSE TEXTO -> VOLUME / CAPÍTULOS
// =====================================================

// =====================================================
// EPUB FIXOS
// =====================================================

function gerarMimetype() {
  writeFile(path.join(BUILD_DIR, "mimetype"), "application/epub+zip");
}

function gerarContainer() {
  ensureDir(META_INF);

  writeFile(
    path.join(META_INF, "container.xml"),
    `<?xml version="1.0"?>
<container version="1.0"
xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf"
media-type="application/oebps-package+xml"/>
</rootfiles>
</container>`
  );
}

function gerarStylesheet() {
  writeFile(
    path.join(OEBPS, "stylesheet.css"),
    `
body {
  font-family: serif;
  line-height: 1.5;
  margin: 1em;
}

h1, h2, h3 {
  text-align: center;
}

p {
  text-indent: 1.5em;
  text-align: justify;
  margin: 0.6em 0;
}

.cover {
  text-align: center;
  margin: 0;
  padding: 0;
}

.cover img {
  max-width: 100%;
  max-height: 100%;
}

.title-page {
  text-align: center;
  margin-top: 30%;
}

.volume-page h1 {
  margin-top: 40%;
}

.chapter-title {
  margin-top: 1em;
  margin-bottom: 1.5em;
}

blockquote {
  border-left: 0.2em solid #aaa;
  margin: 0.8em 1em;
  padding-left: 0.8em;
}

blockquote p {
  text-indent: 0;
}

.scene-break {
  border: 0;
  border-top: 1px solid #aaa;
  margin: 1.5em auto;
  width: 40%;
}
`
  );
}

function gerarCover() {
  if (!fs.existsSync(COVER_FILE)) {
    console.log("⚠️ cover2.jpg não encontrado. EPUB será gerado sem capa.");
    return false;
  }

  ensureDir(IMAGES);
  fs.copyFileSync(COVER_FILE, path.join(IMAGES, "cover.jpg"));

  writeFile(
    path.join(OEBPS, "cover.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<title>Capa</title>
<link href="stylesheet.css" rel="stylesheet" type="text/css"/>
</head>
<body class="cover">
<img src="images/cover.jpg" alt="Capa"/>
</body>
</html>`
  );

  return true;
}

function gerarTitlePage(book) {
  writeFile(
    path.join(OEBPS, "title_page.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<title>${escapeHtml(book.title)}</title>
<link href="stylesheet.css" rel="stylesheet" type="text/css"/>
</head>
<body class="title-page">
<h1>${escapeHtml(book.title)}</h1>
${book.author ? `<h3>${escapeHtml(book.author)}</h3>` : ""}
</body>
</html>`
  );
}

// =====================================================
// PÁGINAS DE VOLUME / CAPÍTULO
// =====================================================

function gerarPaginaVolume(volume, volumeIndex) {
  const fileName = `volume_${String(volumeIndex + 1).padStart(2, "0")}.xhtml`;

  writeFile(
    path.join(OEBPS, fileName),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<title>${escapeHtml(volume.title)}</title>
<link href="stylesheet.css" rel="stylesheet" type="text/css"/>
</head>
<body class="volume-page">
<h1>${escapeHtml(volume.title)}</h1>
</body>
</html>`
  );

  return fileName;
}

function renderChapterParagraphs(paragraphs, markdown) {
  if (!markdown) return paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join("\n");

  const blocks = [];
  let quoteParagraphs = [];
  const renderInline = text => marked.parseInline(escapeHtml(text), { async: false });
  const finishQuote = () => {
    if (!quoteParagraphs.length) return;
    blocks.push(`<blockquote>\n${quoteParagraphs.map(p => `<p>${renderInline(p)}</p>`).join("\n")}\n</blockquote>`);
    quoteParagraphs = [];
  };

  for (const paragraph of paragraphs) {
    if (/^>/.test(paragraph)) {
      const quoted = paragraph.replace(/^>\s?/, "");
      if (quoted) quoteParagraphs.push(quoted);
      continue;
    }
    finishQuote();
    if (/^(?:\*\s*){3,}$/.test(paragraph)) {
      blocks.push('<hr class="scene-break"/>');
    } else {
      blocks.push(`<p>${renderInline(paragraph)}</p>`);
    }
  }
  finishQuote();
  return blocks.join("\n");
}

function gerarPaginaCapitulo(chapter, globalIndex, markdown = false) {
  const fileName = `chapter_${String(globalIndex).padStart(4, "0")}.xhtml`;

  const paragraphsHtml = renderChapterParagraphs(chapter.paragraphs, markdown);

  writeFile(
    path.join(OEBPS, fileName),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<title>${escapeHtml(chapter.title)}</title>
<link href="stylesheet.css" rel="stylesheet" type="text/css"/>
</head>
<body>
<h2 class="chapter-title">${escapeHtml(chapter.title)}</h2>
${paragraphsHtml}
</body>
</html>`
  );

  return fileName;
}

// =====================================================
// NAV / NCX / OPF
// =====================================================

function gerarNav(volumes, chaptersOnly = null) {
  const items = chaptersOnly ? chaptersOnly.map(ch =>
    `<li><a href="${ch.file}">${escapeHtml(ch.title)}</a></li>`
  ).join("\n") : volumes
    .map(
      volume => `
<li>
  <a href="${volume.file}">${escapeHtml(volume.title)}</a>
  <ol>
    ${volume.chapters
      .map(ch => `<li><a href="${ch.file}">${escapeHtml(ch.title)}</a></li>`)
      .join("\n")}
  </ol>
</li>`
    )
    .join("\n");

  writeFile(
    path.join(OEBPS, "nav.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head>
<title>Índice</title>
<link href="stylesheet.css" rel="stylesheet" type="text/css"/>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>Índice</h1>
<ol>
${items}
</ol>
</nav>
</body>
</html>`
  );
}

function gerarTocNcx(volumes, book, chaptersOnly = null) {
  let playOrder = 1;

  const navPoints = chaptersOnly ? chaptersOnly.map((ch, index) => `
<navPoint id="navPoint-c${index + 1}" playOrder="${index + 1}">
  <navLabel><text>${escapeHtml(ch.title)}</text></navLabel>
  <content src="${ch.file}"/>
</navPoint>`).join("\n") : volumes
    .map((volume, vIndex) => {
      const volumeOrder = playOrder++;

      const chapterPoints = volume.chapters
        .map((ch, cIndex) => {
          const chapterOrder = playOrder++;

          return `
<navPoint id="navPoint-v${vIndex + 1}-c${cIndex + 1}" playOrder="${chapterOrder}">
  <navLabel><text>${escapeHtml(ch.title)}</text></navLabel>
  <content src="${ch.file}"/>
</navPoint>`;
        })
        .join("\n");

      return `
<navPoint id="navPoint-v${vIndex + 1}" playOrder="${volumeOrder}">
  <navLabel><text>${escapeHtml(volume.title)}</text></navLabel>
  <content src="${volume.file}"/>
  ${chapterPoints}
</navPoint>`;
    })
    .join("\n");

  writeFile(
    path.join(OEBPS, "toc.ncx"),
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head>
<meta name="dtb:uid" content="${escapeHtml(book.id)}"/>
<meta name="dtb:depth" content="${chaptersOnly ? 1 : 2}"/>
<meta name="dtb:totalPageCount" content="0"/>
<meta name="dtb:maxPageNumber" content="0"/>
</head>
<docTitle><text>${escapeHtml(book.title)}</text></docTitle>
<navMap>
${navPoints}
</navMap>
</ncx>`
  );
}

function gerarContentOpf(volumes, hasCover, book, chaptersOnly = null) {
  const manifest = [
    `<item id="stylesheet" href="stylesheet.css" media-type="text/css"/>`,
    `<item id="titlepage" href="title_page.xhtml" media-type="application/xhtml+xml"/>`,
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
  ];

  const spine = [];

  if (hasCover) {
    manifest.push(`<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`);
    manifest.push(`<item id="cover-image" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>`);
    spine.push(`<itemref idref="cover"/>`);
  }

  spine.push(`<itemref idref="titlepage"/>`);

  if (chaptersOnly) {
    chaptersOnly.forEach(ch => {
      manifest.push(`<item id="chapter${ch.globalIndex}" href="${ch.file}" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="chapter${ch.globalIndex}"/>`);
    });
  } else volumes.forEach((volume, vIndex) => {
    manifest.push(
      `<item id="volume${vIndex + 1}" href="${volume.file}" media-type="application/xhtml+xml"/>`
    );
    spine.push(`<itemref idref="volume${vIndex + 1}"/>`);

    volume.chapters.forEach(ch => {
      manifest.push(
        `<item id="chapter${ch.globalIndex}" href="${ch.file}" media-type="application/xhtml+xml"/>`
      );
      spine.push(`<itemref idref="chapter${ch.globalIndex}"/>`);
    });
  });

  writeFile(
    path.join(OEBPS, "content.opf"),
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>${escapeHtml(book.title)}</dc:title>
${book.author ? `<dc:creator>${escapeHtml(book.author)}</dc:creator>` : ""}
<dc:language>${escapeHtml(book.language)}</dc:language>
<dc:identifier id="BookId">${escapeHtml(book.id)}</dc:identifier>
<meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}</meta>
</metadata>
<manifest>
${manifest.join("\n")}
</manifest>
<spine toc="ncx">
${spine.join("\n")}
</spine>
</package>`
  );
}

// =====================================================
// ZIP EPUB
// =====================================================

function zipEpub(outputFile) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputFile);
    const archive = archiver("zip", { zlib: { level: 9 } });

    output.on("close", resolve);
    archive.on("error", reject);

    archive.pipe(output);

    // mimetype precisa ser primeiro e sem compressão
    archive.file(path.join(BUILD_DIR, "mimetype"), {
      name: "mimetype",
      store: true,
    });

    archive.directory(META_INF, "META-INF");
    archive.directory(OEBPS, "OEBPS");

    archive.finalize();
  });
}

// =====================================================
// MAIN
// =====================================================

export async function buildEpub() {
  if (!fs.existsSync(INPUT_DIR)) {
    throw new Error(`Pasta não encontrada: ${INPUT_DIR}`);
  }

  const files = sortVolumeFiles(
    fs.readdirSync(INPUT_DIR).filter(f => /\.(?:docx|txt)$/i.test(f) && fs.statSync(path.join(INPUT_DIR, f)).isFile())
  );

  if (!files.length) {
    throw new Error(`Nenhum arquivo .docx ou .txt encontrado em: ${INPUT_DIR}`);
  }

  const sources = [];
  for (const file of files) {
    console.log(`📄 Lendo ${path.extname(file).slice(1).toUpperCase()}: ${file}`);
    const text = await readVolumeText(path.join(INPUT_DIR, file));
    sources.push({ file, text, chapter: parseStandaloneChapter(file, text) });
  }
  const chapterMode = sources.every(source => source.chapter);
  if (!chapterMode && sources.some(source => source.chapter)) {
    throw new Error("A pasta contém arquivos de capítulos avulsos e volumes. Separe os formatos para gerar o EPUB.");
  }
  const book = bookSettings(chapterMode, sources.length);
  ensureDir(OUTPUT_DIR);
  cleanDir(BUILD_DIR);
  ensureDir(META_INF);
  ensureDir(OEBPS);

  gerarMimetype();
  gerarContainer();
  gerarStylesheet();

  const hasCover = gerarCover();
  gerarTitlePage(book);

  const volumes = [];
  const chaptersOnly = [];
  let globalChapterIndex = 1;

  for (const source of sources) {
    if (chapterMode) {
      if (!source.chapter.paragraphs.length) {
        throw new Error(`Capítulo sem texto: ${source.file}`);
      }
      const globalIndex = globalChapterIndex++;
      const file = gerarPaginaCapitulo(source.chapter, globalIndex, path.extname(source.file).toLowerCase() === '.txt');
      chaptersOnly.push({ ...source.chapter, file, globalIndex });
      console.log(`✅ ${source.chapter.title}`);
      continue;
    }
    const volume = parseVolumeFromText(source.file, source.text);

    if (!volume.chapters.length) {
      console.log(`⚠️ Nenhum capítulo detectado em ${source.file}. Pulando.`);
      continue;
    }

    volume.file = gerarPaginaVolume(volume, volumes.length);

    volume.chapters = volume.chapters.map(chapter => {
      const globalIndex = globalChapterIndex++;
      const chapterFile = gerarPaginaCapitulo(chapter, globalIndex, path.extname(source.file).toLowerCase() === '.txt');

      return {
        ...chapter,
        file: chapterFile,
        globalIndex,
      };
    });

    volumes.push(volume);
    console.log(`✅ ${volume.title}: ${volume.chapters.length} capítulos`);
  }

  if (!volumes.length && !chaptersOnly.length) {
    throw new Error("Nenhum capítulo válido foi encontrado nos arquivos de entrada.");
  }

  gerarNav(volumes, chapterMode ? chaptersOnly : null);
  gerarTocNcx(volumes, book, chapterMode ? chaptersOnly : null);
  gerarContentOpf(volumes, hasCover, book, chapterMode ? chaptersOnly : null);

  await zipEpub(book.outputFile);

  console.log(`\n✅ EPUB gerado com sucesso: ${path.resolve(book.outputFile)}`);
  return book.outputFile;
}

export const main = buildEpub;

if (process.argv[1]?.endsWith("buildEpubFromDocx.js")) {
  main().catch(err => {
    console.error("❌ Erro fatal:", err);
    process.exit(1);
  });
}
