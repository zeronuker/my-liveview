import { langOf, segments } from './highlight.js'
import { changedRanges, withInlineDiff } from './inline.js'
import { typingPlan } from './typing.js'

const MARKS = { add: '+', del: '-', ctx: ' ' }
const CARET = 'caret'

const make = (tag, className, ...children) => {
  const el = document.createElement(tag)
  if (className) el.className = className
  el.append(...children)
  return el
}

const baseName = path => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// Draws `text` into a row's text span: syntax colours, the changed words
// (`row.parts`, unless `chg` says which), what is selected and the caret.
const drawText = (t, row, text, lang, { chg, sel, caret } = {}) => {
  t.replaceChildren()
  for (const piece of segments(text, lang, { chg: chg ?? changedRanges(row.parts), sel, caret })) {
    const classes = [piece.cls && `t-${piece.cls}`, piece.chg && 'chg', piece.sel && 'pick'].filter(Boolean).join(' ')
    if (piece.caret) t.append(make('span', CARET, '▍'))
    else t.append(classes ? make('span', classes, piece.text) : piece.text)
  }
}

const buildRow = (row, { isNew, isOld, lang }) => {
  const el = make('div', `row ${row.kind}${row.kind === 'add' && isNew ? ' new' : ''}${row.kind === 'del' && isOld ? ' old' : ''}`)
  el.dataset.kind = row.kind
  if (row.kind === 'gap') {
    el.textContent = row.text
    return el
  }
  const text = make('span', 't')
  drawText(text, row, row.text ?? '', lang)
  el.append(make('span', 'n', String(row.n ?? '')), make('span', 'm', MARKS[row.kind] ?? ''), text)
  return el
}

// one column of rows, or two with a changed block's old and new lines side by
// side (the shorter side padded so the unchanged lines below stay level)
const buildSide = (rows, opts) => {
  const left = []
  const right = []
  let block = { d: [], a: [] }
  let shift = 0 // how far the old line numbers have drifted from the new
  const pad = () => buildRow({ kind: 'pad' }, opts)
  const flush = () => {
    const count = Math.max(block.d.length, block.a.length)
    for (let i = 0; i < count; i++) {
      left.push(block.d[i] ? buildRow(block.d[i], opts) : pad())
      right.push(block.a[i] ? buildRow(block.a[i], opts) : pad())
    }
    shift += block.d.length - block.a.length
    block = { d: [], a: [] }
  }
  const shown = withInlineDiff(rows)
  for (const row of shown) {
    if (row.kind === 'del') block.d.push(row)
    else if (row.kind === 'add') block.a.push(row)
    else {
      flush()
      left.push(buildRow(row.kind === 'ctx' ? { ...row, n: row.n + shift } : row, opts))
      right.push(buildRow(row, opts))
    }
  }
  flush()
  const split = make('div', 'split', make('div', 'col', ...left), make('div', 'col', ...right))
  return { node: split, all: [...left, ...right], adds: right.filter(el => el.dataset.kind === 'add'), shown }
}

// `isOld`: removed lines look like any other until the animation takes them out
const build = (rows, event, isSide, isOld) => {
  const opts = { isNew: event.isNew, isOld, lang: langOf(event.path) }
  if (isSide) return buildSide(rows, opts)
  const shown = withInlineDiff(rows)
  const all = shown.map(row => buildRow(row, opts))
  return { all, adds: all.filter(el => el.dataset.kind === 'add'), shown }
}

// What typing needs from the rows: each change's removed lines and the lines
// that replace them, as text (the same grouping as buildSide).
const blocksOf = rows => {
  const blocks = []
  let open = null
  for (const row of rows) {
    if (row.kind !== 'add' && row.kind !== 'del') open = null
    else {
      if (!open || (row.kind === 'del' && open.adds.length > 0)) blocks.push((open = { dels: [], adds: [] }))
      open[row.kind === 'del' ? 'dels' : 'adds'].push(row.text ?? '')
    }
  }
  return blocks
}

// A line showing the first part of its text, or what the plan says it shows now.
const paintLine = (el, row, text, lang, opts) => drawText(el.querySelector('.t'), row, text, lang, opts)

let uses = 0 // a counter, so "used longest ago" is never a tie

// One place to watch a file: its own header, rows and change map. It draws one
// edit at a time and says when it has finished (`onSettle`) so the next one
// that was waiting can take its place.
//   getPrefs()   the person's settings; isPaused()  freezes the reveal
//   didFail(id)  whether that edit was refused; onStatus()  something changed
export const createPane = ({ index, getPrefs, isPaused, didFail, onSettle, onStatus, onClose }) => {
  const nameEl = make('strong', 'name', 'Waiting for an edit...')
  const chatEl = make('span', 'chat-name')
  const statusEl = make('span', 'status')
  statusEl.setAttribute('role', 'status')
  const closeBtn = make('button', 'close', '×')
  closeBtn.type = 'button'
  closeBtn.setAttribute('aria-label', 'Close this pane')
  closeBtn.hidden = index === 0
  closeBtn.onclick = () => onClose(pane)

  const rowsEl = make('div', 'rows')
  const miniBox = make('div', 'mini-box')
  miniBox.hidden = true
  const miniEl = make('div', 'mini', miniBox)
  miniEl.setAttribute('aria-hidden', 'true')
  const root = make('section', 'pane', make('div', 'filebar', nameEl, chatEl, statusEl, closeBtn), make('div', 'code', rowsEl, miniEl))
  root.hidden = index !== 0

  let current = null // { id, path, event, rows, side, phase, newest, timer, delay, settle, finish }

  /* the map of changes beside the scrollbar */

  const updateBox = () => {
    const { scrollTop, scrollHeight, clientHeight } = rowsEl
    const isOverflowing = scrollHeight > clientHeight + 1
    miniBox.hidden = !isOverflowing
    if (!isOverflowing) return
    miniBox.style.top = `${(scrollTop / scrollHeight) * 100}%`
    miniBox.style.height = `${(clientHeight / scrollHeight) * 100}%`
  }

  const renderMini = () => {
    const rows = current?.rows ?? []
    miniEl.replaceChildren(miniBox)
    for (let i = 0; i < rows.length; ) {
      const kind = rows[i].kind
      if (kind !== 'add' && kind !== 'del') {
        i++
        continue
      }
      let j = i
      while (j < rows.length && rows[j].kind === kind) j++
      const mark = make('span', `mm ${kind}${kind === 'add' && current.event.isNew ? ' new' : ''}`)
      mark.style.top = `${(i / rows.length) * 100}%`
      mark.style.height = `${((j - i) / rows.length) * 100}%`
      miniEl.append(mark)
      i = j
    }
    updateBox()
  }

  rowsEl.addEventListener('scroll', updateBox)
  new ResizeObserver(updateBox).observe(rowsEl)
  // the map is the scrollbar: click or drag on it to scroll
  const scrollToPointer = event => {
    const y = event.clientY - miniEl.getBoundingClientRect().top
    rowsEl.scrollTop = (y / miniEl.clientHeight) * rowsEl.scrollHeight - rowsEl.clientHeight / 2
  }
  miniEl.onpointerdown = event => {
    miniEl.setPointerCapture(event.pointerId)
    scrollToPointer(event)
  }
  miniEl.onpointermove = event => {
    if (miniEl.hasPointerCapture(event.pointerId)) scrollToPointer(event)
  }

  /* drawing an edit */

  // a line not yet written is out of the way (unified) or only invisible (side
  // by side, where the two columns must stay level)
  const reveal = (el, isShown) => {
    if (current.side) el.classList.toggle('unrevealed', !isShown)
    else el.hidden = !isShown
  }

  // Keeps the line being written in the middle of the pane: once it drifts out
  // of the middle band the pane scrolls it back to the centre (smoothly, or at
  // once for a new file), so what comes next is already in view. Says whether
  // it started a smooth scroll.
  const keepCentered = (el, smooth) => {
    if (el.getClientRects().length === 0) return false // a line out of the way has no place to go to
    const box = rowsEl.getBoundingClientRect()
    const line = el.getBoundingClientRect()
    const off = line.top + line.height / 2 - (box.top + box.height / 2)
    if (smooth && Math.abs(off) < box.height * 0.2) return false
    const glide = smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    rowsEl.scrollTo({ top: rowsEl.scrollTop + off, behavior: glide ? 'smooth' : 'instant' })
    return smooth
  }

  const markNewest = el => {
    current.newest?.classList.remove('nw')
    current.newest?.querySelector(`.${CARET}`)?.remove()
    current.newest = el
    if (!el) return
    el.classList.add('nw')
    if (!el.querySelector(`.${CARET}`)) el.querySelector('.t').append(make('span', CARET, '▍'))
  }

  const stop = () => {
    if (!current) return
    clearInterval(current.timer)
    clearTimeout(current.delay)
    clearTimeout(current.settle)
    clearTimeout(current.fade)
    rowsEl.classList.remove('faded')
  }

  // the header's status: paused wins, then a refused edit, then where the reveal is
  const refresh = () => {
    let text = ''
    if (current) {
      if (isPaused()) text = 'paused'
      else if (didFail(current.id)) text = 'NOT APPLIED'
      else text = current.phase
    }
    statusEl.textContent = text
    statusEl.classList.toggle('failed', text === 'NOT APPLIED')
    onStatus()
  }

  // Draws one edit. `animate` types it out at `mult` times the usual pace (0 is
  // all at once) and holds the end a moment before the next edit may start.
  const render = (event, rows, { animate, mult = 1 } = {}) => {
    stop()
    const prefs = getPrefs()
    nameEl.textContent = baseName(event.path)
    nameEl.title = event.path
    const lang = langOf(event.path)
    // the same file again keeps its place, so the pane can scroll to the edit instead of snapping
    const keptTop = current?.path === event.path ? rowsEl.scrollTop : null
    // side by side keeps the removed lines red, for they stay
    const built = build(rows, event, prefs.side, animate && !prefs.side)
    if (built.node) rowsEl.replaceChildren(built.node)
    else rowsEl.replaceChildren(...built.all)
    if (keptTop !== null) rowsEl.scrollTop = keptTop
    const { all, adds } = built
    current = { id: event.id, path: event.path, event, rows, side: prefs.side, phase: 'writing', newest: null, timer: 0, delay: 0, settle: 0, fade: 0, finish: null }
    // the add/del colour fades 10s after the edit is done (counts on while paused)
    const fadeLater = () => {
      current.fade = setTimeout(() => rowsEl.classList.add('faded'), 10000)
    }
    pane.usedAt = ++uses
    const firstChanged = all.find(el => el.dataset.kind === 'add' || el.dataset.kind === 'del')
    renderMini()

    const settle = () => {
      markNewest(null)
      current.phase = 'edited'
      fadeLater()
      refresh()
      onSettle(pane)
    }
    if (!animate) {
      current.phase = event.isFile ? 'viewing' : 'edited'
      fadeLater()
      refresh()
      firstChanged?.scrollIntoView({ block: 'center' })
      return
    }

    // the new code is written first and the old code goes last; the real edit is
    // already decided, only the way it is written is staged
    const { steps } = typingPlan(blocksOf(built.shown), { keepRemoved: prefs.side })
    const dels = all.filter(el => el.dataset.kind === 'del')
    const delRows = built.shown.filter(row => row.kind === 'del')
    const addRows = built.shown.filter(row => row.kind === 'add')
    adds.forEach(el => reveal(el, false))
    refresh()
    // a smooth scroll to the edit comes first: typing waits until the view stops (or 1.5 s)
    let waitUntil = prefs.follow && firstChanged && keepCentered(firstChanged, keptTop !== null) ? performance.now() + 1500 : 0
    let lastTop = -1
    let stillTicks = 0
    let at = 0 // ms of the plan played so far, at the normal pace
    let next = 0
    let before = performance.now()
    const step = () => {
      const now = performance.now()
      const elapsed = now - before
      before = now
      if (isPaused()) return
      if (waitUntil) {
        stillTicks = rowsEl.scrollTop === lastTop ? stillTicks + 1 : 0
        lastTop = rowsEl.scrollTop
        if (stillTicks < 3 && now < waitUntil) return
        waitUntil = 0
      }
      at += mult === 0 ? Infinity : elapsed / mult
      let moved = null // the line the last step wrote on; `false` when it took none
      while (next < steps.length && steps[next].at <= at) {
        const s = steps[next++]
        if ('add' in s) {
          reveal(adds[s.add], true)
          paintLine(adds[s.add], addRows[s.add], s.text, lang, {
            chg: 'chg' in s ? (s.chg ? [s.chg] : []) : undefined,
            sel: s.sel && [s.sel],
            caret: s.caret,
          })
          if (s.at > 0) moved = adds[s.add] // a step at 0 only sets the line up
        } else if ('del' in s) {
          reveal(dels[s.del], !s.gone)
          paintLine(dels[s.del], delRows[s.del], s.text, lang)
          if (s.at > 0) moved = s.gone ? false : dels[s.del]
        } else dels.forEach((el, i) => el.classList.toggle('sel', s.select !== null && i >= s.select[0] && i < s.select[1]))
      }
      if (moved !== null) {
        markNewest(moved || null)
        if (moved && getPrefs().follow) keepCentered(moved, true)
      }
      updateBox()
      if (next >= steps.length) {
        clearInterval(current.timer)
        current.settle = setTimeout(settle, 1200 * Math.max(1, mult))
      }
    }
    current.timer = setInterval(step, 20)
    // the reveal, all of it now (`silent` leaves the next waiting edit for the caller)
    current.finish = silent => {
      stop()
      markNewest(null)
      adds.forEach((el, i) => {
        reveal(el, true)
        paintLine(el, addRows[i], addRows[i].text ?? '', lang)
      })
      // skipped: the removed lines are shown again, in red, as a record of the edit
      dels.forEach((el, i) => {
        reveal(el, true)
        paintLine(el, delRows[i], delRows[i].text ?? '', lang)
        el.classList.remove('sel', 'old')
      })
      current.phase = 'edited'
      fadeLater()
      refresh()
      if (!silent) onSettle(pane)
    }
  }

  const clear = () => {
    stop()
    current = null
    rowsEl.replaceChildren()
    nameEl.textContent = 'Waiting for an edit...'
    nameEl.removeAttribute('title')
    chatEl.textContent = ''
    renderMini()
    refresh()
  }

  const pane = {
    root,
    index,
    usedAt: 0,
    get current() {
      return current
    },
    get isBusy() {
      return current?.phase === 'writing'
    },
    get isVisible() {
      return !root.hidden
    },
    key: () => (current ? `${current.event.sessionId}|${current.path}` : null),
    open: () => (root.hidden = false),
    hide: () => {
      clear()
      if (index !== 0) root.hidden = true
    },
    setChat: text => (chatEl.textContent = text),
    setTitle: text => (nameEl.textContent = text),
    finish: silent => current?.finish?.(silent),
    render,
    clear,
    refresh,
    updateBox,
  }
  return pane
}
