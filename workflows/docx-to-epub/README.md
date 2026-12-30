# Build EPUB

Fluxo para gerar um EPUB a partir de arquivos DOCX e TXT. Aceita volumes com vários capítulos ou um capítulo por arquivo.

## Uso

- `npm run build:epub`
- `npm run update:epub -- workflows/docx-to-epub/output/STUN-X_BR_1-14.epub workflows/docx-to-epub/output/STUN-X_BR_12-29.epub` — substitui os capítulos repetidos e acrescenta os novos; por padrão cria `STUN-X_BR_1-29.epub` ao lado do EPUB base. Aceita um terceiro caminho para definir a saída.
- `npm start` → opção **7. Atualizar EPUB** — escolha primeiro o EPUB completo, depois o lote novo/revisado e, por fim, o nome da saída. A opção apenas mostra as escolhas ao abrir; a geração começa depois da última resposta. Enter na escolha de um EPUB volta ao menu. A saída automática usa o intervalo completo de capítulos.

## Pastas

- `input/` — arquivos `.docx` ou `.txt` de entrada, ordenados pelo número no nome
- `output/` — EPUB resultante e temporários do empacotamento
- `assets/` — capa opcional (`cover2.jpg`) e metadados em `book.json`

O script executável vive em `scripts/buildEpubFromDocx.js`; o caminho antigo em `src/epub/` fica apenas como compatibilidade.

Para livros em volumes, cada arquivo contém linhas como `Volume 1` e `Capítulo 1: Título`, seguidas dos parágrafos. Se não houver linha de volume, o título é inferido do nome do arquivo.

Para uma obra em andamento, coloque um capítulo ou episódio por arquivo. O título pode estar na primeira linha (`Episódio 1`, `Capítulo 2: Título`, `# Capítulo 2: Título`) ou no nome do arquivo; as demais linhas serão o texto. O EPUB terá um índice direto de capítulos, sem páginas de volume. Separe os arquivos de capítulos avulsos dos arquivos de volumes em execuções diferentes.

Edite `assets/book.json` para definir o título, o autor (se conhecido) e o idioma. O nome do EPUB gerado acompanha o título. TXT em UTF-8 (com ou sem BOM) e UTF-16 com BOM é aceito.

Nos arquivos TXT, marcações Markdown são convertidas em XHTML: `*itálico*`, `**negrito**`, linhas iniciadas por `>` (citações) e `* * *` (separador de cena). Os arquivos DOCX continuam sendo tratados como texto extraído, sem interpretação de Markdown.

Para atualizar uma obra em andamento, use o EPUB completo mais recente como base e um EPUB com os capítulos revisados ou novos como atualização. Os dois devem ter o mesmo título e idioma. Os arquivos de origem são preservados e a saída existente nunca é sobrescrita. Capítulos repetidos são substituídos pelo texto da atualização; capítulos novos são acrescentados em ordem numérica. O processo verifica se não há lacunas na sequência. Marcações do Notebook em capítulos substituídos são transferidas quando o parágrafo correspondente pode ser identificado com segurança; caso contrário, a atualização é interrompida para revisão manual.
