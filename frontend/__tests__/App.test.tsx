/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { container } from '../src/core/di/container';

test('renders correctly', async () => {
  const syncRule = jest.spyOn(container.syncApi, 'sincronizarRegraOperacional')
    .mockRejectedValue(new Error('Offline'));
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(<App />);
    });
  } finally {
    await ReactTestRenderer.act(async () => {
      renderer?.unmount();
    });
    syncRule.mockRestore();
  }
});
