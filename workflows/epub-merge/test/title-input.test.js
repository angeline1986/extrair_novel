import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMergeTitleInput } from '../src/title-input.js';

test('confirmation words at the title prompt keep the suggested title', () => {
  const suggested = 'Diários de uma Apotecária — Vol.1-4';
  for (const input of ['', '  ', 's', 'S', 'sim', 'SIM', 'yes']) {
    assert.deepEqual(resolveMergeTitleInput(input, suggested), { cancelled: false, title: suggested });
  }
  assert.deepEqual(resolveMergeTitleInput('Minha coleção', suggested), { cancelled: false, title: 'Minha coleção' });
  assert.deepEqual(resolveMergeTitleInput('n', suggested), { cancelled: true, title: null });
});
