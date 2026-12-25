import assert from 'node:assert/strict';
import test from 'node:test';
import { check } from './check_package.mjs';

const run = (manifest, files) => check({ name: '@unabandoned/x', ...manifest }, new Map(Object.entries(files)));

test('accepts a lean package', () => {
  assert.deepEqual(run(
    { dependencies: { a: '1', '@s/b': '1' }, peerDependencies: { c: '1' } },
    {
      'package.json': '', 'README.md': '', LICENSE: '',
      'lib/index.js': "require('a/sub'); require('node:fs'); require('fs'); require('./other'); // require('ghost')",
      'lib/comment.js': "// a/lib/* went away\nrequire('a') /* require('ghost') */; prelude = 'require(\"_process\")'",
      'es/index.mjs': "import b from '@s/b'; import c from \"c\"; import '@unabandoned/x';",
    },
  ), []);
});

test('reports development leftovers', () => {
  const leftovers = ['test/a.js', 'src/a.test.ts', 'dist/a.js.map', 'dist/x.tsbuildinfo', 'types/tsconfig.json',
    '.github/ci.yml', 'CHANGELOG.md', 'History.md', 'renovate.json', 'rollup.config.mjs', 'docs/a.md', 'assets/logo.png'];
  assert.equal(run({}, Object.fromEntries(leftovers.map((file) => [file, '']))).length, leftovers.length);
});

test('reports undeclared and unused dependencies', () => {
  assert.deepEqual(run({ dependencies: { unused: '1' } }, { 'bin/cmd.js': "var t = require('through2').default;" }), [
    'bin/cmd.js imports through2, which is not a dependency',
    'depends on unused, which no shipped file uses',
  ]);
});
