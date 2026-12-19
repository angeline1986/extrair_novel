# EPUB Structuring Workflow v7.2 PDF Canonical

Workflow para analisar, reestruturar, validar, corrigir e unir EPUBs, preservando o contrato legado de `npm start` e expondo operações seguras pelo menu interativo.

## Uso

Instale as dependências dentro deste workflow:

```bash
npm install
```

### Pipeline legado

Coloque um único `.epub` em `input/books/`. Opcionalmente, coloque um único `.pdf` da mesma obra em `input/reference-files/` para recuperar a lista canônica de capítulos.

```bash
npm start
```

`npm start` exige exatamente um EPUB em `input/books/`, aceita PDF opcional em `input/reference-files/`, gera o EPUB estruturado e escreve os relatórios em `reports/`.

Os agrupamentos do sumário original (por exemplo, volumes e partes) são preservados nos índices NAV e NCX quando os capítulos podem ser associados aos grupos pelos arquivos de origem. O relatório distingue grupos de capítulos, e a validação final verifica a hierarquia e a ordem em ambos os índices. O resultado continua sendo um único EPUB, com os volumes organizados dentro dele.

### Validação para envio ao Kindle

As auditorias internas do workflow não substituem o EPUBCheck oficial nem garantem a conversão pelo Send to Kindle. Para validar o arquivo gerado, a partir da raiz do projeto:

```bash
java -jar workflows/markdown-to-epub/tools/epubcheck-5.4.0/epubcheck.jar "caminho/do/livro.epub"
```

No caso verificado de um EPUB entregue como PDF pela Amazon, uma cópia com a capa convertida de WebP para JPEG e o caminho alterado de `Volume1 (1).webp` para `cover.jpg` resolveu o envio. A referência e o tipo da imagem no manifesto OPF também foram atualizados para `cover.jpg` e `image/jpeg`. Essa cópia passou no EPUBCheck sem erros ou avisos e manteve os 564 arquivos de capítulos idênticos. Isso não confirma qual das alterações resolveu a conversão da Amazon.

Esse ajuste foi aplicado ao arquivo de saída; o workflow ainda não converte capas automaticamente. Arquivos gerados em `output/` não são versionados.

### Menu interativo

Use o menu para acessar as capacidades já estabilizadas sem alterar o contrato de `npm start`:

```bash
npm run menu
```

Opções disponíveis:

```text
1. Analisar EPUB
2. Detectar capítulos
3. Reestruturar capítulos
4. Revisar títulos dos capítulos
5. Analisar / reconstruir sumário
6. Verificar idioma
7. Usar fonte de referência
8. Corrigir conteúdo pré-capítulo
9. Converter / reconstruir como EPUB 3
10. Validar EPUB
11. Processamento completo
12. Ver relatórios
0. Sair
```

As opções 3, 9 e 11 chamam `runFullPipeline()` diretamente. O menu não usa mais `spawn src/main.js`.

## Saídas

- `output/<nome-do-livro>-structured-complete.epub`
- `output/chapters/`
- `reports/structure_report.json`
- `reports/chapter_report.json`
- `reports/chapter_resplit_report.json`
- `reports/toc_report.json`
- `reports/language_report.json`
- `reports/pdf_toc_report.json`
- `reports/validation_report.json`
- `reports/final_regression_report.json`
- `reports/final_epub_validation.json`

Outras features podem gerar relatórios adicionais em `reports/`, incluindo análise/correção pré-capítulo, merge, auditoria de integridade, normalização de títulos e validações acionadas pelo menu.

## Arquitetura

O pipeline principal foi refatorado para services reutilizáveis:

```text
src/main.js
  ↓
runFullPipeline()
  ↓
preparePipelineContext()
analyzeAndSelectChapterReport()
prepareResplitPrecheck()
runResplit()
buildStructuredOutput()
runFinalAnalysis()
```

`src/main.js` é apenas o entrypoint fino de `npm start`. O menu reutiliza os mesmos services e não duplica o motor do workflow.

## Foco

- Conversão para EPUB 3
- `nav.xhtml`
- `toc.ncx`
- Extração e validação de títulos
- Mapa canônico opcional via PDF ou obra conhecida
- Correção não destrutiva de conteúdo pré-capítulo
- Merge seguro de múltiplos EPUBs
- Auditoria de integridade com fonte de referência opcional
- Normalização sincronizada de títulos em XHTML, NAV e NCX
- Validação final dinâmica sem hardcode de quantidade de capítulos

## Regressão

```bash
npm test
```

A suíte inclui contratos de caixa-preta para `npm start`, cobrindo:

- 0 EPUBs em `input/books/`
- 1 EPUB sem PDF
- múltiplos EPUBs
- PDF explícito ausente
- conflito `--no-pdf` + `--pdf`
- PDF opcional inválido

## Dívidas conhecidas

- Adapter DOCX real para fonte de referência.
- Nome canônico limpo para saídas finais de merge/normalização.
- Validação final com todas as partes reais da obra.
