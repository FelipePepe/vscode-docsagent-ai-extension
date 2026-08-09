import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/** Config for the smoke script, which runs outside the editor. */
export default defineConfig({
  resolve: {
    alias: {
      vscode: resolve(__dirname, '../test/helpers/vscodeStub.ts'),
    },
  },
});
