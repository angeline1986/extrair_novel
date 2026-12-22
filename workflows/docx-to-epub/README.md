# Build EPUB

Fluxo para gerar um EPUB a partir de arquivos DOCX e TXT. Aceita volumes com vários capítulos ou um capítulo por arquivo.

## Uso

- `npm run build:epub`

## Pastas

- `input/` — arquivos `.docx` ou `.txt` de entrada, ordenados pelo número no nome
- `output/` — EPUB resultante e temporários do empacotamento
- `assets/` — capa opcional (`cover2.jpg`) e metadados em `book.json`

O script executável vive em `scripts/buildEpubFromDocx.js`; o caminho antigo em `src/epub/` fica apenas como compatibilidade.

Para livros em volumes, cada arquivo contém linhas como `Volume 1` e `Capítulo 1: Título`, seguidas dos parágrafos. Se não houver linha de volume, o título é inferido do nome do arquivo.

Para uma obra em andamento, coloque um capítulo ou episódio por arquivo. O título pode estar na primeira linha (`Episódio 1`, `Capítulo 2: Título`) ou no nome do arquivo; as demais linhas serão o texto. O EPUB terá um índice direto de capítulos, sem páginas de volume. Separe os arquivos de capítulos avulsos dos arquivos de volumes em execuções diferentes.

Edite `assets/book.json` para definir o título, o autor (se conhecido) e o idioma. O nome do EPUB gerado acompanha o título. TXT em UTF-8 (com ou sem BOM) e UTF-16 com BOM é aceito.
