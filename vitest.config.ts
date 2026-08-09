import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
  resolve: {
    alias: {
      // The editor supplies `vscode` at runtime, so tests substitute a stub
      // covering only the surface the pure helpers touch.
      vscode: resolve(__dirname, 'test/helpers/vscodeStub.ts'),
    },
  },
});
