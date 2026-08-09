const esbuild = require('esbuild');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/**
 * Reports build failures with file and line, which esbuild otherwise only
 * prints in its own format. Watch mode swallows a plain throw, so problems
 * have to be surfaced from inside the build itself.
 * @type {import('esbuild').Plugin}
 */
const problemMatcher = {
  name: 'problem-matcher',
  setup(build) {
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}`);
        }
      }
      console.log(`[${new Date().toLocaleTimeString()}] build finished`);
    });
  },
};

async function main() {
  const ctx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    target: 'node20',
    outfile: 'dist/extension.js',
    // The vscode module is provided by the editor at runtime; bundling it
    // would both fail to resolve and shadow the real API.
    external: ['vscode'],
    logLevel: 'silent',
    plugins: [problemMatcher],
  });

  if (watch) {
    await ctx.watch();
  } else {
    await ctx.rebuild();
    await ctx.dispose();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
