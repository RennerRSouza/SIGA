import React from 'react';
import renderer from 'react-test-renderer';
import {PlacarDeteccoes} from '../src/presentation/components/PlacarDeteccoes';

function textContent(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (node && typeof node === 'object' && 'children' in node) {
    return textContent(node.children);
  }
  return '';
}

it('exibe duração da IA, do pós-processamento e total', () => {
  let tree!: renderer.ReactTestRenderer;
  renderer.act(() => {
    tree = renderer.create(
      <PlacarDeteccoes
        resultado={{
          porClasse: {},
          total: 0,
          inferenceMs: 12,
          postprocessMs: 5,
          duracaoMs: 20,
        }}
      />,
    );
  });

  const texto = textContent(tree.toJSON());
  expect(texto).toContain('IA: 12.0 ms');
  expect(texto).toContain('Pós-processamento: 5.0 ms');
  expect(texto).toContain('Total: 20.0 ms');
  renderer.act(() => tree.unmount());
});
