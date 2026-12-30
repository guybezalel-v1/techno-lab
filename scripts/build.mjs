/**
 * Builds the app without Vite: esbuild bundles the code, Tailwind's own compiler makes the stylesheet.
 * `npm run build` uses Vite. This script exists for machines where only esbuild and Tailwind are installed,
 * and it is what the prebuilt copy in `dist/` was made with.
 *
 *   node scripts/build.mjs [--minify] [--out dist]
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const minify = args.includes('--minify');
const out = path.resolve(root, args.includes('--out') ? args[args.indexOf('--out') + 1] : 'dist');
/** Extra folder to look in for packages, for example a global node_modules. */
const extra = process.env.NODE_PATH?.split(path.delimiter).filter(Boolean) ?? [];

const require = createRequire(path.join(root, 'package.json'));
const find = (id) => require.resolve(id, { paths: [root, ...extra.map((d) => path.dirname(d)), ...extra] });
/** Packages may be CommonJS, whose exports then sit under `default`. */
const load = async (id) => {
  const m = await import(pathToFileURL(find(id)).href);
  return m.default ? { ...m.default, ...m } : m;
};

const esbuild = await load('esbuild');

/** Vite's worker imports, for esbuild. Workers become one blob URL each, so they need no path of their own. */
const workers = {
  name: 'workers',
  setup(build) {
    const seen = new Map();
    const bundle = async (file) => {
      if (!seen.has(file)) {
        seen.set(file, esbuild.build({
          entryPoints: [file], bundle: true, write: false, format: 'iife', target: 'es2022', minify, legalComments: 'none', nodePaths: extra,
          // An AudioWorklet runs as a module and has no `self`.
          ...(file.includes('worklet') ? { format: 'esm' } : {}),
        }).then((r) => r.outputFiles[0].text));
      }
      return seen.get(file);
    };
    build.onResolve({ filter: /\?worker(&url)?$/ }, (a) => ({
      path: path.resolve(a.resolveDir, a.path.replace(/\?.*$/, '')), namespace: a.path.endsWith('&url') ? 'worker-url' : 'worker-class',
    }));
    build.onLoad({ filter: /.*/, namespace: 'worker-url' }, async (a) => ({
      contents: `export default URL.createObjectURL(new Blob([${JSON.stringify(await bundle(a.path))}], { type: 'text/javascript' }));`, loader: 'js',
    }));
    build.onLoad({ filter: /.*/, namespace: 'worker-class' }, async (a) => ({
      contents: `const url = URL.createObjectURL(new Blob([${JSON.stringify(await bundle(a.path))}], { type: 'text/javascript' }));
export default class extends Worker { constructor() { super(url); } }`, loader: 'js',
    }));
    // The stylesheet is made separately, below.
    build.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
  },
};

const js = await esbuild.build({
  entryPoints: [path.join(root, 'src/main.tsx')], bundle: true, write: false, format: 'esm', target: ['es2022', 'chrome111', 'safari16.4', 'firefox121'], jsx: 'automatic', minify,
  nodePaths: extra, define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'eof', charset: 'utf8', plugins: [workers],
});

// ---------------------------------------------------------------- stylesheet

const tailwind = await load('tailwindcss');
const tailwindDir = path.dirname(find('tailwindcss/package.json'));
async function sources(dir) {
  const list = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) list.push(...(await sources(file)));
    else if (/\.tsx?$/.test(e.name)) list.push(await readFile(file, 'utf8'));
  }
  return list;
}
/** Anything between quotes or spaces may be a class name; Tailwind ignores what it does not know. */
const words = new Set((await sources(path.join(root, 'src'))).flatMap((text) => text.split(/[\s"'`{}]+/).flatMap((w) => [w, w.replace(/[),;:]+$/, '')])).filter((w) => w && w.length < 160));
const compiler = await tailwind.compile(await readFile(path.join(root, 'src/styles.css'), 'utf8'), {
  base: path.join(root, 'src'),
  loadStylesheet: async (id) => {
    const file = path.join(tailwindDir, id === 'tailwindcss' ? 'index.css' : id.replace(/^tailwindcss\//, '').replace(/(\.css)?$/, '.css'));
    return { base: tailwindDir, path: file, content: await readFile(file, 'utf8') };
  },
});
let css = compiler.build([...words]);
const font = await readFile(path.join(root, 'src/assets/dm-sans.woff'));
css = css.replace(/url\(["']?\.\/assets\/dm-sans\.woff["']?\)/, `url("data:font/woff;base64,${font.toString('base64')}")`);
if (minify) css = (await esbuild.transform(css, { loader: 'css', minify: true })).code;

// ---------------------------------------------------------------------- page

let html = await readFile(path.join(root, 'index.html'), 'utf8');
html = html.replace('<script type="module" src="/src/main.tsx"></script>', '<script type="module" src="./app.js"></script>').replace('</head>', '<link rel="stylesheet" href="./styles.css">\n</head>');

await mkdir(out, { recursive: true });
await Promise.all([
  writeFile(path.join(out, 'app.js'), js.outputFiles[0].contents), writeFile(path.join(out, 'styles.css'), css), writeFile(path.join(out, 'index.html'), html),
]);
for (const [name, size] of [['index.html', html.length], ['styles.css', css.length], ['app.js', js.outputFiles[0].contents.length]]) console.log(`${path.relative(root, path.join(out, name))}  ${(size / 1024).toFixed(0)} KB`);
