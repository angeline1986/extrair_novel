# Unir volumes EPUB

Coloque dois ou mais volumes `.epub` em `input/`. Na raiz do projeto, execute `npm start` e escolha **6. Unir volumes EPUB**. O menu lista os EPUBs por número de volume. Digite os números da lista separados por vírgula (`1,3,5`), um intervalo (`2-4`) ou `todos`. Somente os volumes selecionados entram no livro. Confira a ordem, informe o título e confirme a geração. No campo do título, Enter ou `s` aceita a sugestão; `n` cancela. A confirmação final mostra o título escolhido. Para volumes consecutivos, o padrão do título e do nome do arquivo é `Diários de uma Apotecária — Vol.1-4`.

O EPUB único é salvo em `output/`. Os relatórios `reports/merge-precheck.json` e `reports/merge-report.json` mostram os volumes escolhidos e a estrutura final. Os arquivos de entrada são apenas lidos. Cada volume mantém suas imagens e numeração própria de capítulos. A geração é bloqueada se o número do volume for ambíguo, aparecer duas vezes ou houver recursos essenciais ausentes.

Antes de pedir confirmação, a opção 6 executa o EPUBCheck em cada volume selecionado e grava os resultados em `reports/merge-precheck.json`. Erros nos arquivos de origem são mostrados, mas podem ser corrigidos pela estruturação final. Se a validação inicial não puder ser executada, a junção é bloqueada.

Após a junção, apenas o livro final recebe o pacote EPUB 3 com OPF, NAV e NCX novos. O índice é reconstruído a partir dos títulos dos capítulos no corpo de cada volume, com links para âncoras verificadas; os índices incompletos dos arquivos de origem não são reutilizados. Páginas que contêm apenas cópias do sumário saem da leitura normal. O módulo remove o sumário impresso duplicado antes do primeiro capítulo, números de página isolados e marcas de URL identificadas nos volumes analisados. Ele ajusta o idioma dos XHTML para `pt-BR`, acrescenta texto alternativo genérico às imagens sem `alt`, remove atributos e CSS inválidos injetados por ferramentas de tradução e corrige parágrafos que envolvem títulos ou listas. A auditoria final do EPUB Structuring e o EPUBCheck verificam o resultado. Se a validação final falhar, o livro não é publicado em `output/`; os resultados das duas etapas ficam em `reports/merge-report.json`. Os capítulos recebem âncoras, mas não são divididos em arquivos XHTML separados.

Para analisar todos os arquivos de entrada sem gerar EPUB, execute `npm run analyze` nesta pasta. O resultado fica em `reports/input-analysis.json`, com estrutura de cada volume e resultados do EPUBCheck quando o JAR e o Java estiverem disponíveis. Arquivos PDF na mesma pasta são ignorados.

Erros de conteúdo que persistirem após os ajustes impedem a publicação do EPUB final.

Também é possível executar `npm start` dentro desta pasta. O módulo usa o mecanismo e as dependências de `workflows/epub-structuring/`; instale as dependências desse workflow com `npm install` dentro dele se ainda não estiverem disponíveis.
