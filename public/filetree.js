// The Code view's file tree: plain data in, plain data out.
import { linesOf, showText } from './whole.js'

// Paths ('src/a.js') as folders and files, folders first, each sorted by name:
// { dirs: [{ name, path, dirs, files }], files: [{ name, path }] }
export const nestPaths = paths => {
  const root = { dirs: [], files: [] }
  for (const path of paths) {
    const parts = path.split('/')
    let at = root
    parts.slice(0, -1).forEach((name, i) => {
      let dir = at.dirs.find(d => d.name === name)
      if (!dir) at.dirs.push((dir = { name, path: parts.slice(0, i + 1).join('/'), dirs: [], files: [] }))
      at = dir
    })
    at.files.push({ name: parts.at(-1), path })
  }
  const sort = dir => {
    dir.dirs.sort((a, b) => a.name.localeCompare(b.name))
    dir.files.sort((a, b) => a.name.localeCompare(b.name))
    dir.dirs.forEach(sort)
  }
  sort(root)
  return root
}

// A whole file as the pane draws it: every line unchanged ('ctx'), numbered from 1
export const fileRows = text => linesOf(text).map((line, i) => ({ kind: 'ctx', n: i + 1, text: showText(line) }))
