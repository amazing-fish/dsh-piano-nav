/** Pure hover-preview view model and plain-text Markdown normalization. */

import type { PianoLanguage } from '../core/config.ts'
import type { SemanticKind } from '../core/colors.ts'
import type { PianoItem } from './navigation-model.ts'
import type { RailSlot } from './rail-slots.ts'
import { interactionStateLabel, semanticBaseLabel } from './semantic-style.ts'

export type TooltipBodyVariant = 'prose' | 'secondary' | 'options' | 'list'

export interface TooltipViewModel {
  kind: SemanticKind
  unloaded: boolean
  roleLabel: string
  turnLabel: string
  statusLabel: string
  heading: string
  body: string
  bodyVariant: TooltipBodyVariant
  hint: string
}

const COPY = {
  zh: {
    processOutput: 'AI · 过程输出',
    segments: (n: number) => `${n} 段`,
    moreSegments: (n: number) => `… 其余 ${n} 段`,
    expandHint: '点击展开并定位首条',
    unloadedStatus: '未加载',
    unloadedBody: '历史内容尚未加载',
    loadHint: '点击加载并跳转',
    optionsPrefix: '选项：',
    replyPrefix: '回复：',
    code: (lang: string) => lang ? `[代码: ${lang}]` : '[代码]',
    image: '[图片]',
    file: '[文件]',
  },
  en: {
    processOutput: 'AI · Process output',
    segments: (n: number) => `${n} segments`,
    moreSegments: (n: number) => `… ${n} more segments`,
    expandHint: 'Click to expand and jump to first',
    unloadedStatus: 'Unloaded',
    unloadedBody: 'History content not loaded yet',
    loadHint: 'Click to load and jump',
    optionsPrefix: 'Options: ',
    replyPrefix: 'Re: ',
    code: (lang: string) => lang ? `[code: ${lang}]` : '[code]',
    image: '[image]',
    file: '[file]',
  },
  'zh-TW': {
    processOutput: 'AI · 過程輸出',
    segments: (n: number) => `${n} 段`,
    moreSegments: (n: number) => `… 其餘 ${n} 段`,
    expandHint: '點擊展開並定位首條',
    unloadedStatus: '未載入',
    unloadedBody: '尚未載入歷史內容',
    loadHint: '點擊載入並跳轉',
    optionsPrefix: '選項：',
    replyPrefix: '回覆：',
    code: (lang: string) => lang ? `[程式碼: ${lang}]` : '[程式碼]',
    image: '[圖片]',
    file: '[檔案]',
  },
} as const

const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/
const HR_RE = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const TABLE_DIVIDER_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/
const EXPLICIT_HEADING_RE = /^\s*#{1,6}\s+(.+?)(?:\s+#+)?\s*$/
const BODY_PREFIX_RE = /^\s*(?:#{1,6}\s+|>(?!=)\s*)/
const MD_IMAGE_RE = /!\[([^\]\n]*)\]\((?:[^()\s]+|\([^()\s]*\))*\)/g
const MD_LINK_RE = /\[([^\]\n]+)\]\((?:[^()\s]+|\([^()\s]*\))*\)/g
const BOLD_STAR_RE = /\*\*([^*\n]+?)\*\*/g
const BOLD_UNDER_RE = /(?<!\w)__([^_\n]+?)__(?!\w)/g
const INLINE_CODE_RE = /`([^`\n]+?)`/g
const MEDIA_IMAGE_RE = /(?<!\w)\[image\](?!\w)/g
const MEDIA_FILE_RE = /(?<!\w)\[file\](?!\w)/g

function isFenceClose(line: string, fenceChar: string, fenceLen: number): boolean {
  const trimmed = line.trim()
  if (trimmed.length < fenceLen) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== fenceChar) return false
  }
  return true
}

function cleanTableRow(line: string): string {
  const trimmed = line.trim()
  const isTable = (trimmed.startsWith('|') && trimmed.endsWith('|'))
    || (trimmed.includes('|') && !trimmed.includes('||') && trimmed.split('|').length >= 3)
  if (!isTable) return line
  const parts = trimmed.split('|').map(cell => cell.trim())
  if (parts[0] === '') parts.shift()
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  return parts.filter(cell => cell !== '').join(' · ')
}

function cleanInlineMarkdown(line: string, language: PianoLanguage): string {
  const copy = COPY[language]
  return line
    .replace(MD_IMAGE_RE, (_match, alt: string) => alt.trim() || copy.image)
    .replace(MD_LINK_RE, '$1')
    .replace(BOLD_STAR_RE, '$1')
    .replace(BOLD_UNDER_RE, '$1')
    .replace(INLINE_CODE_RE, '$1')
    .replace(MEDIA_IMAGE_RE, copy.image)
    .replace(MEDIA_FILE_RE, copy.file)
}

function boundedLine(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit).trimEnd()}…`
}

/** O(1) plain-text cleanup over bounded preview windows; never emits HTML. */
export function normalizePreviewText(raw: string, language: PianoLanguage): string {
  if (raw === '') return ''
  const copy = COPY[language]
  const normalized = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw
  const lines = normalized.replace(/\t/g, ' ').split('\n')
  const output: string[] = []
  let fenceChar = ''
  let fenceLen = 0

  for (const rawLine of lines) {
    if (fenceLen > 0) {
      if (isFenceClose(rawLine, fenceChar, fenceLen)) {
        fenceChar = ''
        fenceLen = 0
        continue
      }
      const trimmedEnd = rawLine.trimEnd()
      if (trimmedEnd.trim() !== '') output.push(trimmedEnd)
      continue
    }

    const fenceMatch = FENCE_OPEN_RE.exec(rawLine)
    if (fenceMatch !== null) {
      fenceChar = fenceMatch[1][0]
      fenceLen = fenceMatch[1].length
      output.push(copy.code(fenceMatch[2]))
      continue
    }

    if (rawLine.trim() === '' || HR_RE.test(rawLine) || TABLE_DIVIDER_RE.test(rawLine)) continue

    let line = cleanTableRow(rawLine)
    line = line.replace(BODY_PREFIX_RE, '')
    line = cleanInlineMarkdown(line, language).trimEnd()
    if (line.trim() !== '') output.push(line)
  }

  return output.join('\n')
}

function splitExplicitHeading(
  raw: string,
  language: PianoLanguage,
): { heading: string; body: string; bodyVariant: TooltipBodyVariant } {
  const normalized = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw
  const lines = normalized.split('\n')
  let firstIndex = 0
  while (firstIndex < lines.length && lines[firstIndex].trim() === '') firstIndex++
  if (firstIndex < lines.length) {
    const match = EXPLICIT_HEADING_RE.exec(lines[firstIndex])
    if (match !== null) {
      const remainder = lines.slice(firstIndex + 1).join('\n')
      const body = normalizePreviewText(remainder, language)
      if (body !== '') {
        const heading = normalizePreviewText(match[1], language).replace(/\n+/g, ' ').trim()
        if (heading !== '') return { heading, body, bodyVariant: 'secondary' }
      }
    }
  }
  return { heading: '', body: normalizePreviewText(raw, language), bodyVariant: 'prose' }
}

/** Single source of truth projecting a rail slot into a deduplicated hover card model. */
export function buildTooltipModel(
  slot: RailSlot,
  items: readonly PianoItem[],
  language: PianoLanguage,
  turnLabel: (turn: number) => string,
): TooltipViewModel {
  const copy = COPY[language]
  const item = slot.item
  const count = slot.end - slot.start
  const formattedTurn = turnLabel(item.turn)

  if (count > 1) {
    const lines: string[] = []
    for (let i = slot.start; i < slot.end && lines.length < 3; i++) {
      const member = items[i]
      if (member === undefined) continue
      const firstLine = normalizePreviewText(member.preview || member.title, language).split('\n')[0]?.trim() ?? ''
      if (firstLine !== '') lines.push(`${lines.length + 1}. ${boundedLine(firstLine, 76)}`)
    }
    const shownCount = lines.length
    if (count > shownCount) lines.push(copy.moreSegments(count - shownCount))
    return {
      kind: 'output',
      unloaded: false,
      roleLabel: copy.processOutput,
      turnLabel: formattedTurn,
      statusLabel: copy.segments(count),
      heading: '',
      body: lines.join('\n'),
      bodyVariant: 'list',
      hint: copy.expandHint,
    }
  }

  if (item.role === 'turn' || item.kind === undefined) {
    const unloaded = item.anchorKey === null
    const cleanPrompt = item.hasPrompt === false
      ? ''
      : normalizePreviewText(item.title === formattedTurn && item.hasPrompt !== true ? '' : item.title, language)
    const cleanResponse = normalizePreviewText(item.preview, language)
    let heading = ''
    let body = ''
    let bodyVariant: TooltipBodyVariant = 'prose'
    if (cleanPrompt !== '' && cleanResponse !== '') {
      heading = cleanPrompt
      body = `↳ ${cleanResponse}`
      bodyVariant = 'secondary'
    } else if (cleanPrompt !== '') {
      body = cleanPrompt
    } else if (cleanResponse !== '') {
      body = `↳ ${cleanResponse}`
    } else {
      body = unloaded ? copy.unloadedBody : ''
      bodyVariant = 'secondary'
    }
    return {
      kind: 'turn',
      unloaded,
      roleLabel: semanticBaseLabel('turn', language),
      turnLabel: formattedTurn,
      statusLabel: unloaded ? copy.unloadedStatus : '',
      heading,
      body,
      bodyVariant,
      hint: unloaded ? copy.loadHint : '',
    }
  }

  if (item.kind === 'question') {
    const baseRole = semanticBaseLabel('question', language)
    const roleLabel = item.questionHeader ? `${baseRole} · ${item.questionHeader}` : baseRole
    const prompt = normalizePreviewText(item.questionPrompt ?? item.title, language)
    const options = (item.questionOptions ?? [])
      .map(option => normalizePreviewText(option, language).replace(/\n+/g, ' ').trim())
      .filter(Boolean)
    const hasOptions = options.length > 0
    return {
      kind: 'question',
      unloaded: false,
      roleLabel,
      turnLabel: formattedTurn,
      statusLabel: item.interactionState !== undefined ? interactionStateLabel(item.interactionState, language) : '',
      heading: hasOptions ? prompt : '',
      body: hasOptions ? `${copy.optionsPrefix}${options.join(' · ')}` : prompt,
      bodyVariant: hasOptions ? 'options' : 'prose',
      hint: '',
    }
  }

  if (item.kind === 'answer') {
    const baseRole = semanticBaseLabel('answer', language)
    const roleLabel = item.questionHeader ? `${baseRole} · ${item.questionHeader}` : baseRole
    const answer = normalizePreviewText(item.answerText ?? item.title, language)
    const context = item.questionPrompt ? normalizePreviewText(item.questionPrompt, language) : ''
    const hasContext = context !== ''
    return {
      kind: 'answer',
      unloaded: false,
      roleLabel,
      turnLabel: formattedTurn,
      statusLabel: item.interactionState !== undefined ? interactionStateLabel(item.interactionState, language) : '',
      heading: hasContext ? answer : '',
      body: hasContext ? `${copy.replyPrefix}${context}` : answer,
      bodyVariant: hasContext ? 'secondary' : 'prose',
      hint: '',
    }
  }

  const kind: SemanticKind = item.kind
  const split = splitExplicitHeading(item.preview || item.title, language)
  return {
    kind,
    unloaded: false,
    roleLabel: semanticBaseLabel(kind, language),
    turnLabel: formattedTurn,
    statusLabel: '',
    heading: split.heading,
    body: split.body,
    bodyVariant: split.bodyVariant,
    hint: '',
  }
}
