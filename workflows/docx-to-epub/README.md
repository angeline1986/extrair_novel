# Build EPUB

Fluxo para gerar EPUB final a partir de arquivos DOCX e TXT, inclusive misturados na mesma entrada.

## Uso

- `npm run build:epub`

## Pastas

- `input/` — arquivos `.docx` ou `.txt` de entrada, em ordem pelo número do volume no nome
- `output/` — EPUB resultante e temporários do empacotamento
- `assets/` — capas, imagens e metadados, incluindo `cover2.jpg`

O script executável vive em `scripts/buildEpubFromDocx.js`; o caminho antigo em `src/epub/` fica apenas como compatibilidade.

Cada arquivo deve conter linhas como `Volume 1` e `Capítulo 1: Título`, seguidas dos parágrafos do capítulo. Se não houver linha de volume, o título é inferido do nome do arquivo. TXT em UTF-8 (com ou sem BOM) e UTF-16 com BOM é aceito.
