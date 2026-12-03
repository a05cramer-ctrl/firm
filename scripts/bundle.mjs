// npm run bundle -> public/app.js + api/*.js (CommonJS, deps inlined, committed prebuilt; Vercel runs no build)
import { build } from 'esbuild';
const common = { bundle: true, sourcemap: false, logLevel: 'warning', legalComments: 'none' };

await build({
  ...common, minify: true, entryPoints: ['src/main.js'], outfile: 'public/app.js', format: 'esm', platform: 'browser', target: ['es2022'],
  inject: ['src/shims.js'], define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' },
});
export const FUNCTIONS = ['coin', 'build', 'send', 'stats', 'burn'];
for (const fn of FUNCTIONS) {
  await build({ ...common, minify: false, entryPoints: [`functions-src/${fn}.js`], outfile: `api/${fn}.js`, platform: 'node', format: 'cjs', target: ['node22'] });
}
console.log('bundled public/app.js and', FUNCTIONS.map((f) => `api/${f}.js`).join(', '));
