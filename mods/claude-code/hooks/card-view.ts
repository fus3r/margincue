// The card above the prompt, laid out on terminal cells.
//
//   ▸ marker · labels right-aligned in a column · two spaces · content
//
//    MarginCue   You want a CSV export of the dashboard data, built as a       2 set · 1 open
//                separate tool.
//      in code   ✓ Dashboard   ? Old Market
//         rows    the filtered rows    all rows    the selected rows
//   ▸   runs in   in the browser   from the terminal     alt↓ change · alt↑ next row
//        batch   100 ━━━━━●──────── 5000    500 rows
//      preview   Export dialog   attach to prompt
//                ┌ Export ───────────┐
//
// The selected value of each row is a chip: neutral while it is only what the
// agent would do, green once the person set it, blue for a choice the agent
// made during the turn. Options are never cut while there is room: a row wraps
// onto a second line (the focused row onto four), and only past that do the
// options that do not fit become "+N". On a wide terminal the sketch stands in
// a column of its own beside the rows, so it is never cut in the middle of its
// frame; where rows run short, it keeps its first lines and its last one.

import { joinList, sameSelection } from '../core/card'
import { splitDecisions } from '../core/decisions'
import { closesFrame, tidySketch } from '../core/frame'
import type { MargincueCard, MargincueReceipt, MargincueRow } from '../types'
import { reviewOrder } from '../core/review-first'
import { breakableWords, CARD_KEEP_KEY, CARD_READ_KEY, CHAPTER_DROP_KEY, CHAPTER_KEY, CHAPTER_NEXT_KEY, CHORD_NEXT, CHORD_SWAP, DARK, RECEIPT_DIFF_KEY, cells, segmentsWidth, text, truncate, wrapLines } from './segments'
import type { Color, Palette, Segment, Style } from './segments'

type Button = Extract<Segment, { kind: 'button' }>
export type CardOptions = { chords: boolean; extra: Button[]; palette?: Palette; sketchKey?: string; readHint?: string; keepHint?: string; chapterKeys?: string | false }

type Line = Segment[]

export const TAG = ' MarginCue '
export const CHAPTER_MARK = '§'
const GAP = '  '
/** The focus marker's cells, left of the labels. */
const MARK = 2
/** Below this many columns of content beside it, the sketch goes under the rows. */
const MIN_ROWS_BESIDE = 52
const MIN_COLUMNS_BESIDE = 140
const CHAPTER_PAGE_LINES = 6

/** Columns: the marker, the right-aligned label column, two spaces, then the content. A chip starts one cell early, so its text lines up with the reading. */
type Grid = { label: number; content: number; columns: number }

type Words = {
  inCode: string; preview: string; reading: string; noReading: string; readHint: string; drawing: string; attach: string; attached: string
  change: string; nextRow: string; set: string; open: string; toAgent: string; keepAll: string; was: string; more: (n: number) => string
  turn: (n: number) => [string, string]; after: (n: number) => [string, string]; lines: (n: number) => string
  folded: (n: number) => string
}

const EN: Words = {
  inCode: 'in code', preview: 'preview', reading: 'reading your draft…', noReading: 'no reading this time',
  readHint: `ctrl+x tab, ${CARD_READ_KEY} to read`,
  drawing: 'drawing…', attach: 'attach to prompt', attached: '✓ goes with the prompt',
  change: 'change', nextRow: 'next row', set: 'set', open: 'open', toAgent: 'left to agent', keepAll: 'keep all', was: 'was',
  more: (n) => `+${n} more row${n === 1 ? '' : 's'} · alt↑`,
  turn: (n) => [`The agent made ${n} choice${n === 1 ? '' : 's'} for you.`, 'Switch one: it adapts at its next step.'],
  after: (n) => [`The agent made ${n} choice${n === 1 ? '' : 's'}.`, 'Switching one writes the follow-up prompt.'],
  lines: (n) => `${n} more line${n === 1 ? '' : 's'}`,
  folded: (n) => `${n} line${n === 1 ? '' : 's'}, folded`,
}

const FR: Words = {
  inCode: 'dans le code', preview: 'aperçu', reading: 'lecture du brouillon…', noReading: 'pas de lecture cette fois',
  readHint: `ctrl+x tab, ${CARD_READ_KEY} pour lire`,
  drawing: 'dessin…', attach: 'joindre au prompt', attached: '✓ joint au prompt',
  change: 'changer', nextRow: 'ligne suivante', set: 'choisis', open: 'en attente', toAgent: 'à décider', keepAll: 'tout garder', was: 'avant',
  more: (n) => `+${n} ligne${n === 1 ? '' : 's'} · alt↑`,
  turn: (n) => [`L'agent a fait ${n} choix pour vous.`, 'Changez-en un : il en tient compte à son étape suivante.'],
  after: (n) => [`L'agent a fait ${n} choix.`, 'En changer un écrit la suite.'],
  lines: (n) => `${n} ligne${n === 1 ? '' : 's'} de plus`,
  folded: (n) => `${n} ligne${n === 1 ? '' : 's'}, repliées`,
}

/**
 * The card. Before Enter: the reading, the names found in the code, one row per
 * open choice with a control shaped like its value, and the sketch. alt+up
 * moves between rows and alt+down changes the value, both from the prompt;
 * after ctrl+x tab, digits pick, x drops a row, s and p work the sketch.
 * During the turn the rows are the agent's own choices; after it, switching
 * one writes the follow-up prompt.
 */
export function layoutCard(card: MargincueCard, columns: number, budget: number, options: CardOptions): Line[] {
  if (budget <= 0) return []
  const P = options.palette ?? DARK
  const labels = card.language === 'fr' ? FR : EN
  const words = { ...labels, ...(card.pickedOnly && { open: labels.toAgent }), readHint: options.readHint ?? labels.readHint }
  const shortcuts = hiddenButtons(card, options.chords)
  const open = card.rows.filter((row) => !row.chosen && !(card.pickedOnly && row.learned)).length
  const controls = card.stage === 'draft' ? [...options.extra] : []
  if (card.stage === 'draft' && card.rows.some((row) => !row.chosen && !row.openOnSend && row.selected.length)) {
    controls.unshift({
      kind: 'button', key: 'card-keep', hotkey: CARD_KEEP_KEY, label: words.keepAll,
      ...(options.keepHint && { face: `${options.keepHint} ${words.keepAll}` }),
      dim: true, action: { type: 'cardKeep' },
    })
  }

  const g = grid(card, columns, words)
  const chapter = card.stage === 'draft' && !card.collapsed ? card.chapter : undefined
  const showChapter = chapter && budget >= (chapter.expanded ? 2 : 3)
  const headBudget = budget - (showChapter ? 2 : 0)
  const right = card.collapsed ? [] : status(card, words, open, P)
  const available = columns - g.content - 3 - (card.awaitingRead ? cells(words.readHint) : 16)
  for (const button of controls) {
    const gap = right.length ? [text('  ')] : []
    if (segmentsWidth([...right, ...gap, button]) <= available) right.push(...gap, button)
  }
  // The reading is the card's point: on a narrow screen it takes a fourth line rather than lose its end.
  const head = card.collapsed ? [withRight(collapsed(card, columns, P, words, open), right, columns)]
    : header(card, g, right, P, words, headBudget >= 10 ? 4 : headBudget >= 6 ? 2 : 1)
  // The key still has a mounted control when its label will not fit.
  head[0]!.push(...shortcuts, ...controls.filter((button) => !head[0]!.includes(button)).map((button): Button => ({ ...button, hidden: true })))
  if (card.collapsed) return head

  const sketch = card.stage === 'draft' ? card.sketch : undefined
  let room = budget - head.length
  if (showChapter) {
    // Leave room for the choices and preview caption before taking more note lines.
    const bodyRows = card.rows.length + Number(Boolean(sketch))
    const reference = chapterLines(chapter, columns, room, bodyRows, options.chapterKeys, card.language)
    head.push(...reference.lines)
    // Keep the room for choices and the preview caption steady across pages.
    room -= reference.height
  }
  if (room <= 0) return head

  // The prompt and footer take space below the band, even when its row budget is the whole terminal.
  const drawing = sketch?.open && !chapter?.expanded ? tidySketch(sketch.lines) : []
  // The column is as wide as the drawing; a long title is cut to it, never the other way round.
  const pictureWidth = Math.min(80, Math.max(36, ...drawing.map(cells)))
  if (drawing.length && columns >= MIN_COLUMNS_BESIDE && columns - pictureWidth - 3 - g.content >= MIN_ROWS_BESIDE) {
    const left = columns - pictureWidth - 3
    const body = bodyLines(card, g, left, P, words, room)
    // Beside the drawing only while no row has to fold an option away for it.
    if (!body.some((line) => line.some((s) => s.kind === 'button' && s.key.startsWith('card-more-')))) {
      const picture = [captionLine(sketch!, P, words, pictureWidth, '', true), ...pictureLines(drawing, P, words, Math.max(1, room - 1), options.sketchKey)]
      const out: Line[] = [...head]
      for (let i = 0; i < Math.min(room, Math.max(body.length, picture.length)); i++) {
        const line = body[i] ?? []
        const fill = columns - pictureWidth - segmentsWidth(line)
        out.push(picture[i] ? [...line, text(' '.repeat(Math.max(0, fill))), ...picture[i]!] : line)
      }
      return out
    }
  }

  const body = bodyLines(card, g, columns, P, words, sketch ? Math.max(1, room - 1) : room)
  const out: Line[] = [...head, ...body]
  const left = room - body.length - 1
  if (sketch && left >= 0) {
    // Under the rows, in the content column; on a terminal too narrow for that, further left; narrower still, folded.
    const wide = Math.max(0, ...drawing.map(cells))
    const indent = g.content + wide <= columns ? g.content : wide + 2 <= columns ? columns - wide : -1
    const shown = drawing.length && indent >= 0 && left >= Math.min(3, drawing.length) ? pictureLines(drawing, P, words, left, options.sketchKey) : []
    const note = sketch.open && sketch.lines.length && !shown.length ? words.folded(sketch.lines.length) : ''
    out.push([...labelLead(words.preview, g, { dim: true }), ...captionLine(sketch, P, words, columns - g.content, note)])
    for (const line of shown) out.push([text(' '.repeat(indent)), ...line])
  }
  return out
}

function chapterLines(
  chapter: NonNullable<MargincueCard['chapter']>, columns: number, budget: number, bodyRows: number,
  keys: string | false = 'ctrl+x tab', language: MargincueCard['language'] = 'en',
): { lines: Line[]; height: number } {
  const dim = { dim: true } as const
  const title = [text(truncate(`  ${CHAPTER_MARK} ${chapter.title}`, columns), dim)]
  const separateHint = chapter.expanded && budget >= 3
  const headingRows = separateHint ? 2 : 1
  const noteRoom = budget - headingRows
  const size = Math.min(CHAPTER_PAGE_LINES, noteRoom, Math.max(1, noteRoom - bodyRows))
  const width = columns - 4
  const notes = chapter.expanded && size > 0
    ? chapter.notes.split('\n').flatMap((paragraph) => wrapLines(paragraph, width, width, Infinity)) : []
  const pages = notes.length ? Math.ceil(notes.length / size) : 0
  const page = pages ? chapter.page % pages : 0
  const toggle: Button = {
    kind: 'button', key: 'chapter-toggle',
    label: chapter.expanded ? (language === 'fr' ? 'replier' : 'collapse') : (language === 'fr' ? 'ouvrir' : 'expand'),
    ...(keys && { hotkey: CHAPTER_KEY }), dim: true, action: { type: 'chapter', action: 'toggle' },
  }
  const drop: Button = {
    kind: 'button', key: 'chapter-drop', label: language === 'fr' ? 'masquer' : 'drop',
    ...(keys && { hotkey: CHAPTER_DROP_KEY }), dim: true, action: { type: 'chapter', action: 'dismiss' },
  }
  const next: Button | undefined = pages > 1 ? {
    kind: 'button', key: 'chapter-next', label: `${language === 'fr' ? 'suite' : 'next'} ${page + 1}/${pages}`,
    ...(keys && { hotkey: CHAPTER_NEXT_KEY }), dim: true, action: { type: 'chapter', action: 'next' },
  } : undefined
  const separator = text(' · ', dim)
  const buttons = next ? [toggle, drop, next] : [toggle, drop]
  const short: Line = [toggle, separator, drop, ...(next ? [separator, next] : [])]
  const hints = keys ? [[text(`${keys}, `, dim), ...short], short] : [short]
  if (next) hints.push([toggle, separator, next])
  hints.push([toggle])

  const hintRow = separateHint ? [text('    ', dim)] : title
  let fitted = hintRow
  for (const hint of hints) {
    fitted = separateHint
      ? (segmentsWidth(hintRow) + segmentsWidth(hint) <= columns ? [...hintRow, ...hint] : hintRow)
      : withRight(hintRow, hint, columns)
    if (fitted !== hintRow) break
  }
  fitted.push(...buttons.filter((button) => !fitted.includes(button)).map((button): Button => ({ ...button, hidden: true })))
  const lines = separateHint ? [title, fitted] : [fitted]
  if (!chapter.expanded) return { lines: [...lines, [text(`    ${truncate(chapter.choice, width)}`, dim)]], height: 2 }
  lines.push(...notes.slice(page * size, (page + 1) * size).map((line) => [text(`    ${line}`, dim)]))
  return { lines, height: headingRows + Math.min(size, notes.length) }
}

function grid(card: MargincueCard, columns: number, words: Words): Grid {
  const widths = [
    ...card.rows.map((row) => cells(row.label) + (badge(row) ? 2 : 0)),
    card.mentions.length ? cells(words.inCode) : 0,
    card.sketch && card.stage === 'draft' ? cells(words.preview) : 0,
  ]
  // The column follows the longest label, up to about a quarter of the width; a longer label wraps, never cut.
  const cap = columns < 80 ? 14 : columns < 120 ? 20 : 26
  const label = Math.max(cells(TAG), Math.min(cap, Math.max(0, ...widths)))
  return { label, content: MARK + label + GAP.length, columns }
}

// ---- the head line: the tag, the reading, the counts --------------------------------

function header(card: MargincueCard, g: Grid, right: Line, P: Palette, words: Words, most: number): Line[] {
  const lead: Line = [text(' '.repeat(MARK + g.label - cells(TAG))), text(TAG, P.tag), text(GAP)]
  const room = g.columns - g.content
  const rightWidth = segmentsWidth(right)
  const hint = card.awaitingRead ? words.readHint : ''
  const first = Math.max(12, room - (rightWidth ? rightWidth + 3 : 0), Math.min(room, cells(hint)))
  const indent = text(' '.repeat(g.content))

  if (card.stage !== 'draft') {
    const [head, tail] = card.stage === 'turn' ? words.turn(card.rows.length) : words.after(card.rows.length)
    const whole = `${head} ${tail}`
    if (cells(whole) <= first) return [withRight([...lead, text(head, { bold: true }), text(` ${tail}`, { dim: true })], right, g.columns)]
    const top = withRight([...lead, text(truncate(head, first), { bold: true })], right, g.columns)
    return most > 1 ? [top, [indent, text(truncate(tail, room), { dim: true })]] : [top]
  }
  if (card.read || hint) {
    const style: Style | undefined = card.reading || hint ? { dim: true } : undefined
    const read = card.read ?? (card.error ? words.noReading : '')
    const lines = wrapLines([hint, read].filter(Boolean).join(' · '), first, room, most)
    const out = lines.map((line, i): Line => i === 0 ? [...lead, text(line, style)] : [indent, text(line, style)])
    out[0] = withRight(out[0]!, right, g.columns)
    return out
  }
  if (card.reading) return [withRight([...lead, { kind: 'progress', label: words.reading }], right, g.columns)]
  return [withRight([...lead, text(card.error ? words.noReading : '', { dim: true })], right, g.columns)]
}

/** The right end of the head line: a refresh mark, the counts, then the review and depth buttons. */
function status(card: MargincueCard, words: Words, open: number, P: Palette): Line {
  const parts: Line = []
  if (card.stage === 'draft' && card.reading && card.read) parts.push(text('⟳', { dim: true }))
  if (card.stage === 'draft' && card.rows.length) {
    const set = card.rows.length - open
    if (parts.length) parts.push(text(' '))
    if (set) parts.push(text(`${set} ${words.set}`, { color: P.yours.color!, bold: true }), text(' · ', { dim: true }))
    parts.push(text(`${open} ${words.open}`, { dim: true }))
  }
  return parts
}

function withRight(left: Line, right: Line, columns: number): Line {
  if (!right.length) return left
  const gap = columns - segmentsWidth(left) - segmentsWidth(right)
  return gap >= 3 ? [...left, text(' '.repeat(gap)), ...right] : left
}

function collapsed(card: MargincueCard, columns: number, P: Palette, words: Words, open: number): Line {
  const lead: Line = [text(' '), text(TAG, P.tag), text(GAP)]
  const width = columns - segmentsWidth(lead)
  const count = `${open} ${words.open}`
  const tail = card.awaitingRead ? truncate(`${words.readHint} · ${count}`, width)
    : card.reading && !card.read ? words.reading : `${count}${card.rows.length ? ' · alt↑ alt↓' : ''}`
  const room = width - cells(tail) - 3
  const read = card.read && room >= 12 ? truncate(card.read, room) : ''
  return [...lead, ...(read ? [text(read)] : []), text(`${read ? ' · ' : ''}${tail}`, { dim: true })]
}

// ---- the body: names in the code, then one row per choice ---------------------------

function bodyLines(card: MargincueCard, g: Grid, width: number, P: Palette, words: Words, room: number): Line[] {
  if (room <= 0) return []
  let names = mentionLines(card, g, width, P, words)
  const focus = card.rows.findIndex((row) => row.id === card.focus)
  const layout = (most: number) => card.rows.map((row, i) => rowLines(row, i === focus, g, width, P, words, i === focus ? 4 : most))
  let rows = layout(2)
  const total = () => names.length + rows.reduce((n, lines) => n + lines.length, 0)
  if (total() > room) rows = layout(1)
  if (total() > room) names = names.slice(0, 1)
  if (total() <= room) return [...names, ...rows.flat()]
  if (!rows.length) return names.slice(0, room)
  // Still too tall: the focused row first, then the others that fit, then how many are left.
  const at = Math.max(0, focus)
  const most = Math.max(1, room - 1)
  if (rows[at]!.length > most) {
    // A wrapped label can still take more lines than its options.
    rows[at] = rowLines(card.rows[at]!, at === focus, g, width, P, words, most).slice(0, room)
  }
  const keep = new Set<number>([at])
  let used = rows[at]!.length + 1
  for (let i = 0; i < rows.length; i++) {
    if (keep.has(i) || used + rows[i]!.length > room) continue
    keep.add(i)
    used += rows[i]!.length
  }
  const out: Line[] = rows.flatMap((lines, i) => keep.has(i) ? lines : [])
  const gone = rows.length - keep.size
  if (gone > 0 && out.length < room) out.push([text(' '.repeat(g.content)), text(truncate(words.more(gone), width - g.content), { dim: true })])
  return out
}

function labelLead(label: string, g: Grid, style?: Style): Line {
  const cut = truncate(label, g.label)
  return [text(' '.repeat(MARK + g.label - cells(cut))), text(cut, style), text(GAP)]
}

function mentionLines(card: MargincueCard, g: Grid, width: number, P: Palette, words: Words): Line[] {
  const found = card.mentions.filter((m) => m.status === 'found')
  const missing = card.mentions.filter((m) => m.status === 'missing')
  if (!found.length && !missing.length) return []
  const room = width - g.content
  const items: Line[] = [
    ...missing.map((m): Line => [text('? ', { color: P.attention, bold: true }), text(truncate(m.phrase, room - 2), { color: P.attention })]),
    ...found.map((m): Line => [text('✓ ', { color: 'success' }), text(truncate(m.phrase, room - 2), { color: P.accent })]),
  ]
  const { lines } = flow(items, room, 2, 3, (n) => [text(`+${n}`, { dim: true })])
  return lines.map((line, i) => i ? [text(' '.repeat(g.content)), ...line] : [...labelLead(words.inCode, g, { dim: true }), ...line])
}

type Badge = { glyph: string; color: Color }

function badge(row: MargincueRow): Badge | null {
  if (row.openOnSend) return { glyph: '?', color: 'subtle' }
  if (row.origin === 'lens') return { glyph: '◆', color: 'claude' }
  // A name the code lacks asks until the person says which one it is.
  if (row.origin === 'repo') return row.chosen ? { glyph: '✓', color: 'success' } : { glyph: '?', color: 'warning' }
  if (row.learned) return { glyph: '↺', color: 'subtle' }
  return null
}

/**
 * A row's label in lines no wider than its column, broken between words (a word longer than the column is
 * split): like an option, a label is wrapped, never cut with an ellipsis.
 */
export function labelParts(label: string, room: number): string[] {
  const width = Math.max(1, room)
  if (cells(label) <= width) return [label]
  const out: string[] = []
  let line = ''
  for (const { word, gap } of breakableWords(label)) {
    let rest = word
    while (cells(rest) > width) {
      if (line) out.push(line)
      line = ''
      let piece = ''
      for (const ch of rest) {
        if (cells(piece + ch) > width) break
        piece += ch
      }
      out.push(piece)
      rest = rest.slice(piece.length)
    }
    if (!rest) continue
    const next = line ? line + gap + rest : rest
    if (cells(next) <= width) line = next
    else {
      out.push(line)
      line = rest
    }
  }
  if (line) out.push(line)
  return out
}

/** The marker, the badge and the label, right-aligned in the label column; `part` is one line of a wrapped label. */
function rowLead(row: MargincueRow, focus: boolean, g: Grid, P: Palette, gap: string, part = row.label, first = true): Line {
  const mark = badge(row)
  const room = g.label - (mark ? 2 : 0)
  return [
    text(first && focus ? '▸ ' : '  ', first && focus ? { color: P.accent, bold: true } : undefined),
    text(' '.repeat(Math.max(0, room - cells(part)))),
    ...(mark ? [first ? text(`${mark.glyph} `, { color: mark.color }) : text('  ')] : []),
    text(part, focus ? { color: P.accent, bold: true } : row.chosen ? undefined : { dim: true }),
    text(gap),
  ]
}

/** The selected value's chip: green once the person set it, blue for the agent's own choice, neutral otherwise. */
function tone(row: MargincueRow, P: Palette): Style {
  if (row.origin === 'agent') return row.chosen && !sameSelection(row.selected, row.defaults) ? P.yours : P.agent
  return row.chosen ? P.yours : P.suggested
}

function chip(row: MargincueRow, i: number, focus: boolean, P: Palette, room: number): Segment {
  const on = row.selected.includes(i)
  const option = row.options[i] ?? ''
  const many = row.type === 'many'
  const body = `${many ? (on ? '✓ ' : '+ ') : ''}${option}`
  // Every chip keeps one cell of padding on each side, so moving the selection moves no text.
  const face = ` ${cells(body) + 2 > room ? truncate(body, Math.max(1, room - 2)) : body} `
  const style = on ? tone(row, P) : undefined
  return {
    kind: 'button', key: `card-${row.id}-${i}`, label: `${many ? (on ? '✓' : '·') : (on ? '●' : '○')} ${option}`,
    face, ...(style ? { style } : focus ? {} : { dim: true }),
    action: { type: 'cardSet', row: row.id, option: i },
  }
}

function focusHint(P: Palette, words: Words): Line {
  return [
    text('alt↓', { color: P.accent }), text(` ${words.change}`, { dim: true }),
    text(' · ', { dim: true }), text('alt↑', { color: P.accent }), text(` ${words.nextRow}`, { dim: true }),
  ]
}

function rowLines(row: MargincueRow, focus: boolean, g: Grid, width: number, P: Palette, words: Words, most: number): Line[] {
  const room = Math.max(8, width - g.content + 1)
  const hint = focus ? focusHint(P, words) : []
  const withHint = (line: Line): Line => {
    if (row.openOnSend && segmentsWidth(line) + 2 + cells(words.toAgent) <= width) {
      line = [...line, text(`  ${words.toAgent}`, { dim: true })]
    }
    return hint.length && segmentsWidth(line) + 4 + segmentsWidth(hint) <= width ? [...line, text('    '), ...hint] : line
  }
  // A label longer than its column takes the row's next lines; the row grows rather than the label being cut.
  const parts = labelParts(row.label, g.label - (badge(row) ? 2 : 0))
  const tail = (k: number, gap: string): Line => rowLead(row, focus, g, P, gap, parts[k]!, false)
  if (row.type === 'range') {
    const bar = slider(row, focus, room - 1, P)
    if (bar) return [withHint([...rowLead(row, focus, g, P, GAP, parts[0]), ...bar]), ...parts.slice(1).map((_, k) => tail(k + 1, GAP))]
  }
  const lead = rowLead(row, focus, g, P, ' ', parts[0])
  const chips = row.options.map((_, i): Line => [chip(row, i, focus, P, room)])
  if (row.origin === 'agent' && row.chosen && !sameSelection(row.selected, row.defaults)) {
    const was = row.options[row.defaults[0] ?? 0]
    if (was) chips.push([text(`${words.was} ${was}`, { dim: true, italic: true })])
  }
  const more = (n: number): Line => [{ kind: 'button', key: `card-more-${row.id}`, label: `+${n}`, dim: true, action: { type: 'cardFocus', row: row.id } }]
  const smaller = (option: number) => (_: number, cells: number): Line => [chip(row, option, focus, P, Math.max(3, cells))]
  let laid = flow(chips, room, most, 1, more, (j, cells) => j < row.options.length ? smaller(j)(j, cells) : chips[j]!)
  if (laid.hidden.length && row.selected.some((i) => laid.hidden.includes(i))) {
    // The value the row reads with comes first when not everything fits.
    const order = [...row.selected, ...row.options.map((_, i) => i).filter((i) => !row.selected.includes(i))]
    laid = flow(order.map((i) => chips[i]!), room, most, 1, more, (j, cells) => smaller(order[j]!)(j, cells))
  }
  const out = laid.lines.map((line, i): Line => i ? [...(parts[i] ? tail(i, ' ') : [text(' '.repeat(g.content - 1))]), ...line] : [...lead, ...line])
  out[out.length - 1] = withHint(out.at(-1)!)
  for (let k = out.length; k < parts.length; k++) out.push(tail(k, ' '))
  return out
}

/** A slider made of one button per step, so a click lands on its value; the value itself as a chip. */
function slider(row: MargincueRow, focus: boolean, room: number, P: Palette): Line | null {
  const n = row.options.length
  const at = row.selected[0] ?? 0
  const low = truncate(row.options[0] ?? '', 14)
  const high = truncate(row.options[n - 1] ?? '', 14)
  const value = row.options[at] ?? ''
  const fixed = cells(low) + cells(high) + cells(value) + 2 + 2 + 3
  if (room - fixed < n) return null
  const per = Math.max(1, Math.min(4, Math.floor((room - fixed) / n)))
  const chip = row.chosen ? P.yours : P.suggested
  const fill = row.chosen ? P.yours.color! : P.accent
  const steps = Array.from({ length: n }, (_, i): Segment => ({
    kind: 'button', key: `card-${row.id}-${i}`, label: i === at ? `● ${row.options[i]}` : `○ ${row.options[i]}`,
    face: i < at ? '━'.repeat(per) : i === at ? `${'━'.repeat(per - 1)}●` : '─'.repeat(per),
    style: i <= at ? { color: fill, bold: i === at } : { dim: !focus },
    action: { type: 'cardSet', row: row.id, option: i },
  }))
  return [
    text(`${low} `, { dim: true }), ...steps, text(` ${high}`, { dim: true }), text('   '),
    text(' ', chip), text(value, chip), text(' ', chip),
  ]
}

/**
 * Groups laid left to right in lines of at most `room` cells, `gap` cells
 * apart, on at most `most` lines; what does not fit is counted by `more`.
 * Returns the indices of the groups left out.
 */
function flow(groups: Line[], room: number, most: number, gap: number, more: (n: number) => Line,
  shrink?: (j: number, width: number) => Line): { lines: Line[]; hidden: number[] } {
  const widths = groups.map((group) => segmentsWidth(group))
  const rows: number[][] = [[]]
  const width = (row: number[]) => row.reduce((n, j, k) => n + (k ? gap : 0) + widths[j]!, 0)
  let i = 0
  for (; i < groups.length; i++) {
    const row = rows.at(-1)!
    if (row.length && width(row) + gap + widths[i]! > room) {
      if (rows.length === most) break
      rows.push([i])
      continue
    }
    row.push(i)
  }
  const hidden = groups.map((_, j) => j).slice(i)
  const drawn = [...groups]
  if (hidden.length) {
    const last = rows.at(-1)!
    while (last.length > 1 && width(last) + gap + segmentsWidth(more(hidden.length)) > room) hidden.unshift(last.pop()!)
    // One group left and still no room for the count: the group gives up cells for it.
    const over = width(last) + gap + segmentsWidth(more(hidden.length)) - room
    if (over > 0 && last.length === 1 && shrink) drawn[last[0]!] = shrink(last[0]!, widths[last[0]!]! - over)
  }
  const lines = rows.filter((row) => row.length).map((row): Line => row.flatMap((j, k) => k ? [text(' '.repeat(gap)), ...drawn[j]!] : drawn[j]!))
  if (hidden.length && lines.length) lines[lines.length - 1]!.push(text(' '.repeat(gap)), ...more(hidden.length))
  return { lines, hidden }
}

// ---- the sketch ---------------------------------------------------------------------

function captionLine(sketch: NonNullable<MargincueCard['sketch']>, P: Palette, words: Words, width: number, note = '', named = false): Line {
  let pin: Segment | null = sketch.lines.length ? {
    kind: 'button', key: 'sketch-pin', label: sketch.pinned ? words.attached : words.attach,
    face: sketch.pinned ? ` ${words.attached} ` : words.attach,
    ...(sketch.pinned ? { style: P.yours } : { dim: true }),
    action: { type: 'sketch', action: 'pin' },
  } : null
  let state = sketch.drawing ? (sketch.lines.length ? ' ⟳' : ` ${words.drawing}`) : note ? ` · ${note}` : ''
  let name = named ? `${words.preview}  ` : ''
  const title = sketch.title || words.preview
  const fixed = () => cells(name) + cells(state) + (pin ? 3 + segmentsWidth([pin]) : 0)
  // Where room runs short the title keeps eight cells: the label goes first, then the note, then the button.
  if (width - fixed() < 8) name = ''
  if (width - fixed() < 8 && note) state = ''
  if (width - fixed() < 8) pin = null
  return [
    ...(name ? [text(name, { dim: true })] : []),
    { kind: 'button', key: 'sketch-title', label: title, face: truncate(title, Math.max(1, width - fixed())), style: { bold: true }, action: { type: 'sketch', action: 'toggle' } },
    ...(state ? [text(truncate(state, Math.max(0, width - fixed() + cells(state) - 1)), { dim: true })] : []),
    ...(pin ? [text('   '), pin] : []),
  ]
}

const BOX = /[─-╿]+/g

export { tidySketch }

/** Up to `most` lines of a sketch; one that does not fit keeps its first lines and its last (often a frame's bottom). */
function pictureLines(drawing: string[], P: Palette, words: Words, most: number, key = 'ctrl+x tab, s'): Line[] {
  const draw = (line: string): Line => {
    const out: Line = []
    let at = 0
    for (const m of line.matchAll(BOX)) {
      if (m.index! > at) out.push(text(line.slice(at, m.index)))
      out.push(text(m[0], { color: P.frame }))
      at = m.index! + m[0].length
    }
    if (at < line.length) out.push(text(line.slice(at)))
    return out
  }
  if (drawing.length <= most) return drawing.map(draw)
  if (most < 3) return drawing.slice(0, most).map(draw)
  const head = drawing.slice(0, most - 2)
  const last = drawing.at(-1)!
  const gone = drawing.length - head.length - 1
  const boxed = closesFrame(last)
  const note = `⋯ ${words.lines(gone)} · ${key}`
  if (!boxed) return [...head.map(draw), [text(note, { dim: true, italic: true })], draw(last)]
  const indent = last.length - last.trimStart().length
  const inner = cells(last.trim()) - 2
  const body = ` ${truncate(note, Math.max(1, inner - 1))}`
  return [
    ...head.map(draw),
    [text(' '.repeat(indent)), text('│', { color: P.frame }), text(body + ' '.repeat(Math.max(0, inner - cells(body))), { dim: true, italic: true }), text('│', { color: P.frame })],
    draw(last),
  ]
}

// ---- keys -------------------------------------------------------------------------

/** Buttons the person never sees: the alt chords, and the band's keys after ctrl+x tab. */
function hiddenButtons(card: MargincueCard, chords: boolean): Line {
  const hidden: Line = []
  if (chords && card.rows.length) {
    hidden.push(
      { kind: 'button', key: 'card-next', chord: CHORD_NEXT, hidden: true, label: 'next', action: { type: 'cardFocus', dir: 1 } },
      { kind: 'button', key: 'card-cycle', chord: CHORD_SWAP, hidden: true, label: 'change', action: { type: 'cardCycle' } },
    )
  }
  const focused = card.rows.find((row) => row.id === card.focus)
  if (focused) {
    focused.options.slice(0, 9).forEach((_, i) => hidden.push({
      kind: 'button', key: `card-digit-${i}`, hotkey: String(i + 1), hidden: true, label: String(i + 1),
      action: { type: 'cardSet', row: focused.id, option: i },
    }))
    hidden.push({ kind: 'button', key: 'card-drop', hotkey: 'x', hidden: true, label: 'drop', action: { type: 'cardDismiss', row: focused.id } })
  }
  if (card.sketch && card.stage === 'draft') {
    hidden.push(
      { kind: 'button', key: 'card-sketch', hotkey: 's', hidden: true, label: 'sketch', action: { type: 'sketch', action: 'toggle' } },
      { kind: 'button', key: 'card-pin', hotkey: 'p', hidden: true, label: 'pin', action: { type: 'sketch', action: 'pin' } },
    )
  }
  return hidden
}

// ---- the receipt, under the answer ---------------------------------------------------

/** What travelled with the prompt and what the agent chose; one press on another option writes the follow-up. */
export function layoutReceipt(receipt: MargincueReceipt, columns: number, P: Palette = DARK, edits = false,
  { audit = false, sessionChoices = false } = {}): Line[] {
  const width = cells(TAG)
  const content = MARK + width + GAP.length
  const room = Math.max(20, columns - content)
  const lead = (name: string): Line => [text(' '.repeat(MARK + width - cells(name))), text(name, { dim: true }), text(GAP)]
  const flagged = audit ? receipt.agent.filter((choice) => choice.review?.flagged).length : 0
  const reviewCount = flagged ? ` · ${flagged} to review first` : ''
  const summary = `you set ${receipt.yours.length} · the agent chose ${receipt.agent.length}${reviewCount}`
  const heading = (edits || flagged) && cells(summary) > room ? `you ${receipt.yours.length} · agent ${receipt.agent.length}${reviewCount}` : summary
  const out: Line[] = [[text(' '.repeat(MARK)), text(TAG, P.tag), text(GAP), text(heading, { dim: true })]]
  const diff = (choice: number): Segment => ({ kind: 'button', key: `receipt-diff-${choice}`, label: 'diff',
    dim: true, action: { type: 'receiptDiff', receipt: receipt.id, choice } })
  for (const [i, line] of receipt.yours.entries()) {
    wrapLines(line, room - (edits ? 8 : 2), room - 2, 3).forEach((part, k) => out.push(k
      ? [text(' '.repeat(content + 2)), text(part)]
      : [...lead('you'), text('✓ ', { color: 'success' }), text(part), ...(edits ? [text(GAP), diff(i)] : [])]))
  }
  const indexed = receipt.agent.map((item, i) => ({ ...item, i }))
  const choices = flagged ? reviewOrder(indexed) : indexed
  if (flagged) out.push([text(' '.repeat(content)), text('Review first', { dim: true })])
  for (const item of choices) {
    const { i } = item
    const review = flagged && item.review?.flagged ? item.review : undefined
    const fit = (value: string, width: number) => review ? truncate(value, width) : value
    const value = item.was ? P.yours : P.agent
    const label = fit(item.label, Math.floor(room / 2))
    const groups: Line[] = [
      [text(`${label} `, { dim: true }), text(' ', value), text(fit(item.value, room - cells(label) - 3), value), text(' ', value)],
      ...(edits ? [[diff(receipt.yours.length + i)]] : []),
      ...(item.was ? [[text(fit(`was ${item.was}`, room), { dim: true, italic: true })]] : []),
      ...item.options.flatMap((option, j): Line[] => option === item.value ? [] : [[{
        kind: 'button', key: `agent-${i}-${j}`, label: `→ ${option}`, face: fit(`→ ${option}`, room), dim: true,
        action: { type: 'receiptPick', receipt: receipt.id, item: i, option: j },
      }]]),
    ]
    flow(groups, room, review ? groups.length : 3, 2, (n) => [text(`+${n}`, { dim: true })]).lines
      .forEach((line, k) => out.push(k ? [text(' '.repeat(content)), ...line] : [...lead('agent'), ...line]))
    if (review) {
      const detail = `${truncate(review.reason, 59)} · ${review.evidence}`
      wrapLines(detail, room, room, 3)
        .forEach((line) => out.push([text(' '.repeat(content)), text(line, { dim: true })]))
    }
  }
  if (edits) {
    const review: Segment = { kind: 'button', key: 'receipt-review', label: 'Review choices', dim: true,
      action: { type: 'receiptReview', receipt: receipt.id } }
    const hint = `${RECEIPT_DIFF_KEY} opens related edits`
    const indent = text(' '.repeat(content))
    if (room < cells(review.label + ' · ' + hint)) {
      out.push([indent, review], [indent, text(truncate(hint, room), { dim: true })])
    } else out.push([indent, review, text(` · ${hint}`, { dim: true })])
  }
  if (sessionChoices && flagged) out.push([text(' '.repeat(content)), { kind: 'button', key: 'receipt-session',
    label: 'Session choices', dim: true, action: { type: 'sessionChoices' } }])
  return out
}

// ---- the prompt as it was sent ---------------------------------------------------------

export type Sent = { body: string; decisions: string[]; refs: string[]; sketch: { title: string; lines: number } | null }

const TARGET = /\n*Target output, as sketched \(([^\n]*)\):\n```text\n([\s\S]*?)\n```\s*$/
const WHERE = 'Where things are:'

/** A sent prompt split into what the person wrote and what MarginCue attached; null when nothing was attached. */
export function splitSent(sent: string): Sent | null {
  let rest = sent
  let sketch: Sent['sketch'] = null
  const target = TARGET.exec(rest)
  if (target) {
    sketch = { title: target[1]!, lines: target[2]!.split('\n').length }
    rest = rest.slice(0, target.index)
  }
  const { body, items } = splitDecisions(rest)
  if (!items.length && !sketch) return null
  return {
    body: body.replace(/\s+$/, ''),
    decisions: items.filter((item) => !item.startsWith(WHERE)),
    refs: items.filter((item) => item.startsWith(WHERE)).map((item) => item.slice(WHERE.length).trim().replace(/\.$/, '')),
    sketch,
  }
}

/** Under the person's prompt in the transcript: the decisions that went with it, as a list rather than raw text. */
export function layoutSent(sent: Sent, columns: number, P: Palette = DARK): Line[] {
  const room = Math.max(20, columns - 8)
  const n = sent.decisions.length
  const what = [
    ...(n ? [`${n} decision${n === 1 ? '' : 's'}`] : []),
    ...(sent.refs.length ? ['where things are in the code'] : []),
    ...(sent.sketch ? ['the sketch'] : []),
  ]
  const out: Line[] = [[text('  '), text(TAG, P.tag), text(GAP), text(`went with this prompt: ${joinList(what)}`, { dim: true })]]
  const item = (glyph: Segment, value: string, style?: Style) => wrapLines(value, room, room, 4)
    .forEach((part, k) => out.push(k ? [text('      '), text(part, style)] : [text('    '), glyph, text(' '), text(part, style)]))
  for (const line of sent.decisions) item(text('✓', { color: 'success' }), line)
  for (const line of sent.refs) item(text('⌁', { color: P.accent }), line, { dim: true })
  if (sent.sketch) item(text('▣', { color: P.accent }), `${sent.sketch.title} (${sent.sketch.lines} line${sent.sketch.lines === 1 ? '' : 's'})`, { dim: true })
  return out
}

/**
 * The preview as a picture: the sketch's lines in a monospaced face on a panel of its own, scaled to the card's
 * width, so a line never wraps and the box drawing keeps its shape. The panel's colours follow the system's scheme.
 */
export function sketchSvg(lines: readonly string[]): { source: string; height: number } {
  const CHAR = 7.2
  const LINE = 16
  const PAD = 12
  const width = Math.ceil(Math.max(20, ...lines.map(cells)) * CHAR + PAD * 2)
  const height = lines.length * LINE + PAD * 2 - 4
  const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  // A wide character (Chinese, Japanese, emoji) takes two cells in a terminal but less than two characters' width in
  // a font. A sketch with one puts every run of text at its own cell, so the frame's edges stay straight.
  const wide = lines.some((line) => cells(line) !== [...line].length)
  const x = (cell: number) => Math.round((PAD + cell * CHAR) * 10) / 10
  const runs = (line: string) => cellRuns(line).filter((run) => run.text.trim()).map((run) => run.wide || run.cells === 1
    ? `<tspan x="${x(run.at)}">${esc(run.text)}</tspan>`
    : `<tspan x="${x(run.at)}" textLength="${Math.round(run.cells * CHAR * 10) / 10}" lengthAdjust="spacingAndGlyphs">${esc(run.text)}</tspan>`).join('')
  const rows = lines.map((line, i) => wide
    ? `<text y="${PAD + 12 + i * LINE}" xml:space="preserve">${runs(line)}</text>`
    : `<text x="${PAD}" y="${PAD + 12 + i * LINE}" xml:space="preserve">${esc(line)}</text>`).join('')
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    '<style>rect{fill:#f4f3ef;stroke:#e2e0da}text{font:12px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;fill:#3d3b36}' +
    '@media (prefers-color-scheme:dark){rect{fill:#262624;stroke:#3a3936}text{fill:#d6d4cd}}</style>' +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="8"/>${rows}</svg>`
  return { source, height }
}

/** A line as runs that start at known cells: each wide character alone, narrow text together. */
function cellRuns(line: string): { at: number; cells: number; text: string; wide: boolean }[] {
  const out: { at: number; cells: number; text: string; wide: boolean }[] = []
  let at = 0
  for (const ch of line) {
    const width = cells(ch)
    const last = out.at(-1)
    if (width === 1 && last && !last.wide) {
      last.text += ch
      last.cells++
    } else out.push({ at, cells: width, text: ch, wide: width > 1 })
    at += width
  }
  return out
}
