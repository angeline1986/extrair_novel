import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTerminal } from '../../epub-structuring/src/cli/terminal-ui.js';
import { parseEpubSelection } from '../../epub-structuring/src/cli/input-selector.js';
import { analyzeVolumes, listVolumes, mergeVolumes, outputBaseName, suggestVolumeTitle, validateSourceVolumes } from './volume-merge.js';
import { resolveMergeTitleInput } from './title-input.js';

const WORKFLOW_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INPUT_DIR = path.join(WORKFLOW_DIR, 'input');
const OUTPUT_DIR = path.join(WORKFLOW_DIR, 'output');
const REPORTS_DIR = path.join(WORKFLOW_DIR, 'reports');

async function main() {
  const terminal = createTerminal();
  try {
    fs.mkdirSync(INPUT_DIR, { recursive: true });
    console.log('UNIR VOLUMES EPUB');
    console.log(`Entrada: ${INPUT_DIR}\n`);
    const available = listVolumes(INPUT_DIR);
    if (available.length < 2) {
      console.error(`Coloque pelo menos dois EPUBs em: ${INPUT_DIR}`);
      process.exitCode = 1;
      return;
    }
    available.forEach((item, index) => console.log(`  [${index + 1}] Volume ${item.volume ?? '?'} — ${item.name}`));
    console.log('  [0] Voltar\n');
    const raw = await terminal.ask('Escolha os volumes (ex.: 1,3,5 ou 2-4; "todos" para todos) › ');
    const parsed = parseEpubSelection(raw, available.length);
    if (parsed.cancelled) return;
    if (parsed.error) {
      console.error(parsed.error);
      process.exitCode = 1;
      return;
    }
    const selected = parsed.indexes.map((index) => available[index - 1]);
    if (selected.length < 2) {
      console.error('Selecione pelo menos dois volumes EPUB.');
      process.exitCode = 1;
      return;
    }

    const precheck = validateSourceVolumes(analyzeVolumes(selected), { log: console.log });
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const precheckFile = path.join(REPORTS_DIR, 'merge-precheck.json');
    fs.writeFileSync(precheckFile, `${JSON.stringify(precheck, null, 2)}\n`);
    console.log('\nOrdem e estrutura dos volumes selecionados:');
    precheck.sources.forEach((source) => console.log(`  Volume ${source.volume}: ${source.spineItems} itens de leitura, ${source.tocEntries} entradas no sumário — ${source.name}`));
    precheck.warnings.forEach((warning) => console.log(`Aviso: ${warning}`));
    const invalidSources = (precheck.sourceValidation || []).filter((item) => item.epubcheck.status === 'failed');
    if (invalidSources.length) {
      console.log(`Aviso: ${invalidSources.length} volume(s) têm erros de origem. Alguns podem ser corrigidos durante a união; o EPUB final precisa passar na validação.`);
    }
    precheck.errors.forEach((error) => console.error(`Erro: ${error}`));
    console.log(`Relatório de verificação: ${precheckFile}`);
    if (precheck.status !== 'ready') {
      console.error('Junção bloqueada pela verificação. Nenhum EPUB foi gerado.');
      process.exitCode = 1;
      return;
    }

    const suggestedTitle = suggestVolumeTitle(precheck.sources);
    const titleInput = await terminal.ask(`Título final [${suggestedTitle}] (Enter ou s mantém; n cancela) › `);
    const titleChoice = resolveMergeTitleInput(titleInput, suggestedTitle);
    if (titleChoice.cancelled) {
      console.log('Operação cancelada.');
      return;
    }
    const title = titleChoice.title;

    const volumes = precheck.sources.map((source) => source.volume).join(', ');
    const confirmation = (await terminal.ask(`Gerar "${title}" com os volumes ${volumes}? [s/N] › `)).trim().toLowerCase();
    if (!['s', 'sim', 'y', 'yes'].includes(confirmation)) {
      console.log('Operação cancelada.');
      return;
    }
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const base = outputBaseName(title);
    let outputFile = path.join(OUTPUT_DIR, `${base}.epub`);
    for (let suffix = 2; fs.existsSync(outputFile); suffix++) outputFile = path.join(OUTPUT_DIR, `${base}-${suffix}.epub`);
    const reportFile = path.join(REPORTS_DIR, 'merge-report.json');
    const result = mergeVolumes(precheck, { title, outputFile, reportFile });
    console.log(`\nEPUB gerado: ${result.outputFile}`);
    console.log(`Volumes: ${result.volumes.length}; itens de leitura: ${result.totalSpineItems}`);
    console.log(`Relatório: ${reportFile}`);
  } finally {
    terminal.close();
  }
}

main().catch((error) => {
  console.error(`Falha ao unir volumes: ${error.message}`);
  process.exitCode = 1;
});
