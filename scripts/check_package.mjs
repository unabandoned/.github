// Checks what a fork would publish: no development leftovers in the tarball,
// and a dependency list that matches what the shipped code imports.
//
// reusable-ci runs this in every fork after the build and the tests. It exists
// because a `files` list drifts silently: tests, source maps and changelogs
// were shipping from a third of the forks, and one CLI required a package that
// had been dropped from its dependencies.
//
// Usage: node check_package.mjs [repo directory]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const LEFTOVERS = [
  [/(^|\/)(tests?|__tests__|specs?|examples?|bench(marks?)?|coverage|docs?)\//i, 'tests, examples or docs'],
  [/(\.(tests?|spec)|-tests?)\.[cm]?[jt]sx?$/i, 'test file'],
  [/\.map$/, 'source map'],
  [/\.tsbuildinfo$|(^|\/)(tsconfig[^/]*|typings)\.json$/, 'TypeScript build file'],
  [/(^|\/)\.[^/]+/, 'dotfile'],
  [/(^|\/)(changelog|changes|history|contributing|code[-_]of[-_]conduct|authors|security)(\.[a-z]+)?$/i, 'repository document'],
  [/(^|\/)(package-lock\.json|makefile|release-please-config\.json|renovate\.json)$/i, 'repository config'],
  [/(^|\/)(commitlint|eslint|rollup|webpack|vite|vitest|babel)\.config\.[cm]?[jt]s$/, 'tool config'],
  [/\.(png|gif|jpe?g)$/i, 'image'],
];

const CODE = /\.([cm]?js|[cm]?ts)$/;
const IMPORT = /(?:\brequire(?:\.resolve)?\s*\(\s*|\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g;
const BUILTINS = new Set(builtinModules);

// One pattern, so whichever comment opens first wins: `// lib/*` opens no block.
const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '$1');
const packageName = (id) => id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/');

/** Problems with a package, given its manifest and its shipped files' contents. */
export function check(manifest, files) {
  const problems = [];
  for (const file of files.keys()) {
    const hit = LEFTOVERS.find(([pattern]) => pattern.test(file));
    if (hit) problems.push(`ships ${file} (${hit[1]})`);
  }

  const declared = new Set(['dependencies', 'peerDependencies', 'optionalDependencies']
    .flatMap((key) => Object.keys(manifest[key] ?? {})));
  const code = [...files].filter(([file]) => CODE.test(file)).map(([file, text]) => [file, stripComments(text)]);

  for (const [file, text] of code) {
    const missing = new Set();
    for (const [, , id] of text.matchAll(IMPORT)) {
      const name = packageName(id);
      if (!/^(@[\w.-]+\/)?[a-z\d][\w.-]*$/i.test(name)) continue;
      if (BUILTINS.has(name) || declared.has(name) || name === manifest.name) continue;
      missing.add(name);
    }
    for (const name of missing) problems.push(`${file} imports ${name}, which is not a dependency`);
  }

  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (name.startsWith('@types/')) continue;
    const used = code.some(([, text]) => [`'${name}'`, `"${name}"`, `'${name}/`, `"${name}/`].some((s) => text.includes(s)));
    if (!used) problems.push(`depends on ${name}, which no shipped file uses`);
  }
  return problems;
}

/** Directories of the packages a repository publishes: its root, or its public sub-packages. */
function publishedDirs(root) {
  const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
  if (existsSync(join(root, 'package.json')) && !read('package.json').private) return [root];
  const tracked = execFileSync('git', ['-C', root, 'ls-files', '*package.json'], { encoding: 'utf8' });
  return tracked.split('\n')
    .filter((file) => file.endsWith('/package.json') && !LEFTOVERS[0][0].test(file))
    .filter((file) => { const { name, private: hidden } = read(file); return name?.startsWith('@unabandoned/') && !hidden; })
    .map((file) => join(root, dirname(file)));
}

function shippedFiles(dir) {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 26 });
  // npm runs `prepare` even here, and what that prints can precede the JSON.
  const json = out.slice(out.search(/^[[{]/m));
  // npm 12 keys the result by package name; earlier versions return an array.
  const [pack] = Object.values(JSON.parse(json));
  return new Map(pack.files.map(({ path }) => [path, CODE.test(path) ? readFileSync(join(dir, path), 'utf8') : '']));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let failed = false;
  for (const dir of publishedDirs(process.argv[2] ?? '.')) {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const files = shippedFiles(dir);
    const problems = check(manifest, files);
    console.log(`${manifest.name}: ${files.size} files, ${problems.length} problems`);
    for (const problem of problems) console.log(`::error::${manifest.name} ${problem}`);
    failed ||= problems.length > 0;
  }
  process.exitCode = failed ? 1 : 0;
}
