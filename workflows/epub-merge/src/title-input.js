export function resolveMergeTitleInput(input, suggestedTitle) {
  const value = String(input ?? '').trim();
  const response = value.toLocaleLowerCase('pt-BR');
  if (['n', 'não', 'nao', 'no', '0'].includes(response)) return { cancelled: true, title: null };
  if (!value || ['s', 'sim', 'y', 'yes'].includes(response)) return { cancelled: false, title: suggestedTitle };
  return { cancelled: false, title: value };
}
