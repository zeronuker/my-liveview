import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fileRows, nestPaths } from '../public/filetree.js'

test('nestPaths: folders first, then files, each sorted, with the full path kept', () => {
  const tree = nestPaths(['z.js', 'src/b.js', 'src/a/deep.js', 'README.md', 'src/a.js'])
  assert.deepEqual(tree.files.map(f => f.name), ['README.md', 'z.js'])
  assert.deepEqual(tree.dirs.map(d => d.path), ['src'])
  const src = tree.dirs[0]
  assert.deepEqual(src.dirs.map(d => d.path), ['src/a'])
  assert.deepEqual(src.files, [{ name: 'a.js', path: 'src/a.js' }, { name: 'b.js', path: 'src/b.js' }])
  assert.deepEqual(src.dirs[0].files, [{ name: 'deep.js', path: 'src/a/deep.js' }])
})

test('fileRows: every line is unchanged and numbered from 1; a final newline adds no line; an empty file has none', () => {
  assert.deepEqual(fileRows('a\r\n\tb\n'), [{ kind: 'ctx', n: 1, text: 'a' }, { kind: 'ctx', n: 2, text: '  b' }])
  assert.deepEqual(fileRows(''), [])
})
