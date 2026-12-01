import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { gitHistory, isRepo, listRepos, readRepoFile, scanTree } from './tree-scan.js'

test('scanTree: lists files with their line counts and imports, skipping build folders and binaries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-tree-'))
  try {
    fs.mkdirSync(path.join(dir, 'src'))
    fs.mkdirSync(path.join(dir, 'node_modules'))
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
    fs.writeFileSync(path.join(dir, 'src', 'b.js'), "import './c.js'\ny") // no final newline still counts
    fs.writeFileSync(path.join(dir, 'src', 'c.js'), '')
    fs.writeFileSync(path.join(dir, 'node_modules', 'skip.js'), 'x\n')
    fs.writeFileSync(path.join(dir, 'pic.png'), Buffer.from([137, 80, 0, 1, 2]))
    for (const name of ['.token', '.env', '.env.local', 'id.pem', 'server.KEY']) fs.writeFileSync(path.join(dir, name), 'secret\n') // never listed
    fs.writeFileSync(path.join(dir, 'model.bin'), Buffer.concat([Buffer.from([1, 0, 2]), Buffer.alloc(1100 * 1024, 7)])) // big and binary: left out too
    const tree = (await scanTree(dir)).sort((a, b) => (a.path < b.path ? -1 : 1))
    assert.deepEqual(tree, [{ path: 'a.txt', lines: 3 }, { path: 'src/b.js', lines: 2, imports: ['src/c.js'] }, { path: 'src/c.js', lines: 0 }])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('scanTree: a folder that does not exist is an empty tree', async () => {
  assert.deepEqual(await scanTree(path.join(os.tmpdir(), 'lv-no-such-folder-xyz')), [])
})

test('listRepos: the git repos directly inside a folder, by name; isRepo says which folders are repos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-repos-'))
  try {
    for (const name of ['beta', 'alpha', 'notes', '.hidden']) fs.mkdirSync(path.join(dir, name))
    fs.mkdirSync(path.join(dir, 'beta', '.git'))
    fs.mkdirSync(path.join(dir, '.hidden', '.git'))
    fs.writeFileSync(path.join(dir, 'alpha', '.git'), 'gitdir: elsewhere') // a worktree
    assert.deepEqual(await listRepos(dir), [{ name: 'alpha', path: path.join(dir, 'alpha') }, { name: 'beta', path: path.join(dir, 'beta') }])
    assert.equal(await isRepo(path.join(dir, 'beta')), true)
    assert.equal(await isRepo(path.join(dir, 'notes')), false)
    assert.equal(await isRepo('beta'), false) // only a full path
    assert.deepEqual(await listRepos(path.join(dir, 'missing')), [])
    assert.deepEqual(await listRepos('relative/path'), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('scanTree: in a git repo each file says when it last changed and how often; an uncommitted change is now; gitHistory lists the commits', async () => {
  const { execFileSync } = await import('node:child_process')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-git-'))
  try {
    const run = (...args) => execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: '2020-01-02T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-02T00:00:00Z' } })
    run('init', '-q')
    fs.writeFileSync(path.join(dir, 'old.js'), 'x\n')
    fs.writeFileSync(path.join(dir, 'edited.js'), 'x\n')
    run('add', '.')
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one')
    fs.writeFileSync(path.join(dir, 'edited.js'), 'y\n')
    fs.writeFileSync(path.join(dir, 'new.js'), 'z\n')
    const before = Date.now()
    const tree = Object.fromEntries((await scanTree(dir)).map(f => [f.path, f]))
    assert.equal(tree['old.js'].changed, Date.parse('2020-01-02T00:00:00Z'))
    assert.equal(tree['old.js'].changes, 1)
    assert.ok(tree['edited.js'].changed >= before && tree['new.js'].changed >= before)
    assert.deepEqual(await gitHistory(dir), [{ at: Date.parse('2020-01-02T00:00:00Z'), files: [['edited.js', 1, 0], ['old.js', 1, 0]] }])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('readRepoFile: gives a text file, and refuses anything outside the repo, in a skipped folder, too big or binary', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-file-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-out-'))
  try {
    fs.mkdirSync(path.join(dir, 'src'))
    fs.mkdirSync(path.join(dir, 'node_modules'))
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'one\ntwo\n')
    fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), 'x')
    for (const name of ['.token', '.env', '.env.local', 'id.pem', 'server.KEY']) fs.writeFileSync(path.join(dir, name), 'secret')
    fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(301 * 1024))
    fs.writeFileSync(path.join(dir, 'pic.png'), Buffer.from([137, 80, 0, 1]))
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'link.txt'))
    fs.symlinkSync(path.join(dir, '.token'), path.join(dir, 'innocent.txt')) // a link to a secret file
    assert.deepEqual(await readRepoFile(dir, 'src/a.js'), { text: 'one\ntwo\n' })
    for (const [rel, error] of [['../' + path.basename(outside) + '/secret.txt', 404], ['link.txt', 404], ['innocent.txt', 404], ['node_modules/x.js', 404], ['.token', 404], ['.env', 404], ['.env.local', 404], ['id.pem', 404], ['server.KEY', 404], ['src', 404], ['nope.js', 404], ['big.txt', 413], ['pic.png', 415]])
      assert.deepEqual(await readRepoFile(dir, rel), { error }, rel)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})
