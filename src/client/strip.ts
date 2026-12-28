/** One visible Piano over the official full-history navigation owner. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { observeChatNodes } from './chat-source.ts'
import { buildNavigationNodesWithQuestions, turnOf } from './keys.ts'
import type { KeyDescriptor } from './keys.ts'
import { buildQuestionKeys, canSkipToolCallUpdate, createQuestionDiagnostics } from './question-keys.ts'
import { buildPianoItems, buildPianoItemsForTurn, mergeNavigationTurns } from './navigation-model.ts'
import type { NavigationTurn, PianoItem } from './navigation-model.ts'
import { projectRailSlots, railSlotIndex } from './rail-slots.ts'
import type { RailSlot } from './rail-slots.ts'
import { createNativeNavigation, findNavSurfaces } from './native-navigation.ts'
import { createSemanticLanding } from './semantic-landing.ts'
import { SEMANTIC_CSS, semanticLabel, landingFailure } from './semantic-style.ts'
import { buildTooltipModel } from './tooltip.ts'
import type { TooltipBodyVariant } from './tooltip.ts'
import type { SmContextPianoKey } from './locales.ts'
import type { PianoSelectedSessionSource } from './session-probe.tsx'
import { syncPalette } from '../core/colors.ts'
import { createPointerWave } from './pointer-wave.ts'
import { createWheelBrowse } from './wheel-browse.ts'
import { DEFAULT_SETTINGS, DEFAULT_SETTINGS_SOURCE, railHeight } from '../core/config.ts'
import type { PianoSettingsSource } from '../core/config.ts'

export function visibleWindow(total: number, center: number, size = DEFAULT_SETTINGS.maxVisible): { start: number; end: number } {
  if (total <= 0 || size <= 0) return { start: 0, end: 0 }
  const count = Math.min(total, size)
  const start = Math.max(0, Math.min(total - count, center - Math.floor(count / 2)))
  return { start, end: start + count }
}
export function stackPositions(count: number, height = railHeight(DEFAULT_SETTINGS), pitch = DEFAULT_SETTINGS.keyGap, markHeight = DEFAULT_SETTINGS.keyHeight): number[] {
  if (count <= 0) return []
  const top = (height - ((count - 1) * pitch + markHeight)) / 2 + markHeight / 2
  return Array.from({ length: count }, (_, index) => top + index * pitch)
}
let instanceCount = 0

const DIRTY_NODES = 1 << 0
const DIRTY_TURNS = 1 << 1
const DIRTY_NAV = 1 << 2
const DIRTY_ROWS = 1 << 3
const DIRTY_LAYOUT = 1 << 4
const DIRTY_NATIVE_STATE = 1 << 5
const DIRTY_VIEW = 1 << 6
const DIRTY_KEYED_NODES = 1 << 7
const DIRTY_READER = 1 << 8
const DIRTY_POINTER = 1 << 9
const DIRTY_ITEMS = 1 << 10
const DIRTY_ALL = DIRTY_NODES | DIRTY_TURNS | DIRTY_NAV | DIRTY_ROWS | DIRTY_LAYOUT | DIRTY_NATIVE_STATE | DIRTY_VIEW | DIRTY_ITEMS
const STREAM_SEMANTIC_MIN_INTERVAL_MS = 120

/** Attach to the visible ChatView, never to a background/hidden conversation. */
export function attachKeyStrip(ctx: ClientContext, t: Translate<SmContextPianoKey>, selection: PianoSelectedSessionSource, settings: PianoSettingsSource = DEFAULT_SETTINGS_SOURCE): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' || document.body === null) return () => {}
  let flow: HTMLElement | undefined
  let stop: (() => void) | undefined
  let disposed = false
  let observer: MutationObserver
  const watchLifecycle = (): void => {
    observer.disconnect()
    if (flow?.isConnected !== true) {
      // No active ChatView: discovery is rare, so a broad watcher is acceptable.
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
      return
    }
    // Once mounted, watch only the active flow's ancestor chain. React message
    // body churn is below the flow and must not wake the global lifecycle path.
    observer.observe(flow, { attributes: true, attributeFilter: ['hidden'] })
    let node: HTMLElement | null = flow.parentElement
    while (node !== null) {
      observer.observe(node, { childList: true, attributes: true, attributeFilter: ['hidden'] })
      if (node === document.body) break
      node = node.parentElement
    }
  }
  const reconcile = (): void => {
    if (disposed) return
    const enabled = settings.getSnapshot().enabled
    if (enabled && flow?.isConnected === true && flow.closest('[hidden]') === null) return
    const next = enabled
      ? [...document.querySelectorAll<HTMLElement>('[data-chat-flow]:not([data-step-process-content])')]
        .find(el => el.closest('[hidden]') === null && el.parentElement?.closest('[data-chat-flow]') === null)
      : undefined
    if (next === flow) { watchLifecycle(); return }
    stop?.()
    stop = undefined
    flow = next
    if (next !== undefined) {
      try { stop = mount(ctx, next, t, selection, settings) }
      catch { console.warn('[dsh-piano-nav] navigator unavailable; native navigation retained') }
    }
    watchLifecycle()
  }
  observer = new MutationObserver(reconcile)
  watchLifecycle()
  const unsubscribe = settings.subscribe(reconcile)
  reconcile()
  return () => { disposed = true; observer.disconnect(); unsubscribe(); stop?.() }
}

function mount(ctx: ClientContext, flow: HTMLElement, t: Translate<SmContextPianoKey>, selection: PianoSelectedSessionSource, settings: PianoSettingsSource): () => void {
  const local = flow.parentElement
  const scrollport = flow.closest<HTMLElement>('[data-conversation-scroll]') ?? local
  const root = scrollport?.parentElement
  if (local === null || scrollport == null || root == null) return () => {}
  const nativeT = ctx.locale.bind('chat')
  const owner = createNativeNavigation(flow, {
    navigation: () => nativeT('chat.turnNavigation.label'),
    jump: (turn, unloaded) => nativeT(unloaded ? 'chat.turnNavigation.jumpLoad' : 'chat.turnNavigation.jump', { turn }),
  })
  // The empty-window hold drives its own rechecks; when one surrenders or
  // recovers outside our render flow, our cached nativeReady/mode is stale.
  owner.onExternalReconcile = () => { schedule(DIRTY_NAV | DIRTY_NATIVE_STATE | DIRTY_VIEW) }
  const landing = createSemanticLanding(flow, owner)
  const prefix = `smcp-${++instanceCount}-`
  const strip = document.createElement('div')
  strip.className = 'smcp-strip smcp-unified'
  strip.tabIndex = 0
  strip.setAttribute('role', 'navigation')
  strip.setAttribute('aria-label', t('nav.aria'))
  strip.hidden = true
  const tooltip = document.createElement('div')
  tooltip.className = 'smcp-tooltip'
  tooltip.id = `${prefix}preview`
  tooltip.setAttribute('role', 'tooltip')
  const tooltipHeader = document.createElement('div')
  tooltipHeader.className = 'smcp-tooltip-header'
  const tooltipMeta = document.createElement('div')
  tooltipMeta.className = 'smcp-tooltip-meta'
  const swatch = document.createElement('span')
  swatch.className = 'smcp-tooltip-swatch'
  swatch.setAttribute('aria-hidden', 'true')
  const badge = document.createElement('span')
  badge.className = 'smcp-key-label'
  const turnEl = document.createElement('span')
  turnEl.className = 'smcp-tooltip-turn'
  tooltipMeta.append(swatch, badge, turnEl)
  const statusEl = document.createElement('span')
  statusEl.className = 'smcp-tooltip-status'
  tooltipHeader.append(tooltipMeta, statusEl)
  const title = document.createElement('div')
  title.className = 'smcp-tooltip-title'
  const body = document.createElement('div')
  body.className = 'smcp-tooltip-body'
  const hintEl = document.createElement('div')
  hintEl.className = 'smcp-tooltip-hint'
  tooltip.append(tooltipHeader, title, body, hintEl)
  const status = document.createElement('div')
  status.className = 'smcp-navigation-status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  strip.append(status)
  const style = document.createElement('style')
  style.textContent = '.smcp-unified[hidden]{display:none!important}.smcp-unified .smcp-bar[aria-busy="true"]{opacity:.4}.smcp-navigation-status{position:absolute;left:0;top:100%;width:220px;font-size:12px;line-height:1.4;padding-top:12px;color:var(--dsw-alias-label-secondary,#73757a)}' + SEMANTIC_CSS
  const originalPosition = root.style.position
  const forcedPosition = window.getComputedStyle(root).position === 'static'
  if (forcedPosition) root.style.position = 'relative'
  root.append(strip, tooltip, style)

  let alive = true
  let frame = 0
  let dirty = DIRTY_ALL
  let binding: SessionBinding | undefined
  let sessionLoadingOlder = false
  let inheritedHistoryFolded = false
  let sourceStop: (() => void) | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let streamRefresh: ReturnType<typeof setTimeout> | undefined
  let streamDirtyFlags = 0
  let lastStreamSemanticAt = Number.NEGATIVE_INFINITY
  let retries = 0
  let nodes: readonly ChatConversationViewNode[] = []
  let turns: NavigationTurn[] = []
  let segments: KeyDescriptor[] = []
  let questionKeys: ReadonlyMap<string, KeyDescriptor[]> = new Map()
  let nodeByKey = new Map<string, ChatConversationViewNode>()
  let nodeIndexByKey = new Map<string, number>()
  let turnKeys = new Map<number, string[]>()
  let turnNodesByTurn = new Map<number, ChatConversationViewNode[]>()
  let segmentsByTurn = new Map<number, KeyDescriptor[]>()
  let turnByNumber = new Map<number, NavigationTurn>()
  let turnItemRanges = new Map<number, { start: number; count: number }>()
  const keyedDirtyKeys = new Set<string>()
  let items: PianoItem[] = []
  let itemByKey = new Map<string, PianoItem>()
  let itemIndexByKey = new Map<string, number>()
  let firstItemByAnchor = new Map<string, string>()
  let active: string | null = null
  let activeSlotKey: string | null = null
  let selected: string | null = null
  let browseStart: string | null = null
  let windowStart = 0
  let windowSlotStart = 0
  let pointerInside = false
  let pendingPointer: { x: number; y: number } | null = null
  let lastPointer: { x: number; y: number } | null = null
  let pointerSelection = false
  let pendingWheelReproject: { x: number; y: number; lease: boolean } | null = null
  // Fraction of a pitch relative to the selected key, independent of its
  // window index so layout/streaming can preserve the selected preview.
  let pointerOffset: number | null = null
  const pointerWave = createPointerWave()
  const wheelBrowse = createWheelBrowse()
  const motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let requestedTurn: number | null = null
  let directBusyTurn: number | null = null
  let pendingDirectLanding: { turn: number; ticket: number } | null = null
  let failedTurn: number | null = null
  let localFailure = false
  let activation = 0
  let suppressWaveSchedule = false
  let lastCssTransitionAt = Number.NEGATIVE_INFINITY
  let nativeReady = false
  let gateMisses = 0
  let nativeActiveTurn: number | null = null
  let busyTurn: number | null = null
  let warned = false
  let top = 0
  let left = 0
  let flowLeft = 0
  let width = 0
  let height = 0
  let capacity = 1
  let stripViewportTop = 0
  let stripViewportLeft = 0
  let readingLineY = 0
  let areaHeight = 0
  let lastObservedFlowWidth: number | null = null
  let hitTestXs: number[] = []
  let railSlots: RailSlot[] = []
  let visiblePositions: number[] = []
  let visibleSlots: RailSlot[] = []
  const expandedKeys = new Set<string>()
  // Retired disclosures stay folded even if navigation leaves the reading
  // line inside the old process (notably at the scroll-clamped final answer).
  const collapsedKeys = new Set<string>()
  let projectionDirty = true
  let projectedProtection = ''
  const clearExpansion = (): void => {
    if (expandedKeys.size === 0) return
    for (const key of expandedKeys) collapsedKeys.add(key)
    expandedKeys.clear(); projectionDirty = true
  }
  let tooltipKey: string | null = null
  let tooltipPosition: string | null = null
  let tooltipKind = ''
  let tooltipUnloaded = ''
  let tooltipBadge = ''
  let tooltipTurn = ''
  let tooltipStatus = ''
  let tooltipTitle = ''
  let tooltipBody = ''
  let tooltipBodyVariant: TooltipBodyVariant | '' = ''
  let tooltipHint = ''
  let cachedTooltipWidth = 560
  let cachedTooltipHeight = 110
  const buttons = new Map<string, HTMLButtonElement>()
  const paintedWidths = new Map<string, number>()
  const perf = { renders: 0, readerSkips: 0, nodeRebuilds: 0, keyedSemanticUpdates: 0, itemRebuilds: 0, turnRebuilds: 0, domReconciles: 0, mappedAnchorRebuilds: 0, railProjections: 0, pointerFrames: 0, hitTests: 0, barWrites: 0 }
  const debug = { mounted: true, bars: 0, total: 0, windowStart: 0, sessionId: undefined as string | undefined, hiddenReason: null as string | null, mode: 'native-fallback', nativeReject: null as string | null, nativeSkip: null as string | null, gateMisses: 0, layout: { left: 0, flowLeft: 0, width: 0, top: 0, root: 'root' as string }, perf,
    questions: () => questionSummary() }
  const writeData = (button: HTMLButtonElement, name: string, value: string): void => {
    if (button.dataset[name] === value) return
    button.dataset[name] = value
    perf.barWrites++
  }
  const writeAttr = (button: HTMLButtonElement, name: string, value: string): void => {
    if (button.getAttribute(name) === value) return
    button.setAttribute(name, value)
    perf.barWrites++
  }
  const writeStyle = (button: HTMLButtonElement, name: 'top' | 'height' | 'width' | 'transform', value: string): void => {
    if (button.style[name] === value) return
    button.style[name] = value
    perf.barWrites++
  }
  const writeClass = (button: HTMLButtonElement, name: string, enabled: boolean): void => {
    if (button.classList.contains(name) === enabled) return
    button.classList.toggle(name, enabled)
    perf.barWrites++
  }
  const debugHost = globalThis as unknown as { __smcpDebug?: typeof debug }
  debugHost.__smcpDebug = debug

  const copy = (kind: 'turn' | 'loading' | 'failed', turn: number): string => {
    const language = settings.getSnapshot().language
    if (language === 'en') return kind === 'turn' ? `Turn ${turn}` : kind === 'loading'
      ? `Loading turn ${turn}…` : `Turn ${turn} was not loaded. Select it to retry.`
    if (language === 'zh-TW') return kind === 'turn' ? `第 ${turn} 輪` : kind === 'loading'
      ? `正在載入第 ${turn} 輪…` : `第 ${turn} 輪未載入，點擊重試。`
    return kind === 'turn' ? `第 ${turn} 轮` : kind === 'loading'
      ? `正在加载第 ${turn} 轮…` : `第 ${turn} 轮未加载，点击重试。`
  }
  const closePreview = (): void => {
    tooltipKey = null
    tooltipPosition = null
    if (tooltip.classList.contains('smcp-tooltip-visible')) tooltip.classList.remove('smcp-tooltip-visible')
    if (strip.hasAttribute('aria-describedby')) strip.removeAttribute('aria-describedby')
  }
  const collapsedCopy = (count: number): string => {
    const language = settings.getSnapshot().language
    return language === 'en' ? `AI · Process output (${count} segments) · Click to expand and jump to first`
      : language === 'zh-TW' ? `AI · 過程輸出（${count} 段）· 點擊展開並定位首條` : `AI · 过程输出（${count} 段）· 点击展开并定位首条`
  }
  const slotForKey = (key: string | null): RailSlot | undefined => {
    const index = key === null ? -1 : itemIndexByKey.get(key) ?? -1
    return visibleSlots.find(slot => index >= slot.start && index < slot.end)
  }
  const fallback = (reason: string): void => {
    activation++; landing.cancel()
    directBusyTurn = null; pendingDirectLanding = null
    owner.release()
    strip.hidden = true
    closePreview()
    pendingPointer = null; lastPointer = null; pendingWheelReproject = null; pointerOffset = null; pointerInside = false; pointerSelection = false
    pointerWave.reset(); wheelBrowse.reset()
    debug.mode = 'native-fallback'
    debug.hiddenReason = reason
    debug.nativeReject = owner.lastReject
    debug.nativeSkip = owner.lastSkip
  }
  const flushRender = (): void => {
    if (!alive) return
    const pending = dirty
    dirty = 0
    try { render(pending) }
    catch {
      fallback('contract')
      if (!warned) { warned = true; console.warn('[dsh-piano-nav] navigator contract changed; native UI restored') }
    }
  }
  const schedule = (flags = DIRTY_VIEW): void => {
    dirty |= flags
    if (!alive || frame !== 0) return
    frame = window.requestAnimationFrame(() => { frame = 0; flushRender() })
  }
  const clearStreamRefresh = (discardDirty = false): void => {
    if (streamRefresh !== undefined) window.clearTimeout(streamRefresh)
    streamRefresh = undefined
    if (discardDirty) { keyedDirtyKeys.clear(); streamDirtyFlags = 0 }
  }
  const flushStreamSemantic = (): void => {
    const pending = streamDirtyFlags
    streamDirtyFlags = 0
    lastStreamSemanticAt = window.performance.now()
    if (pending !== 0) schedule(pending)
  }
  const scheduleKeyedSemantic = (keys: readonly string[], flags = DIRTY_KEYED_NODES): void => {
    for (const key of keys) keyedDirtyKeys.add(key)
    streamDirtyFlags |= flags
    const now = window.performance.now()
    const wait = STREAM_SEMANTIC_MIN_INTERVAL_MS - (now - lastStreamSemanticAt)
    if (wait <= 0) {
      clearStreamRefresh()
      flushStreamSemantic()
      return
    }
    if (streamRefresh !== undefined) return
    streamRefresh = window.setTimeout(() => {
      streamRefresh = undefined
      if (!alive) return
      flushStreamSemantic()
    }, wait)
  }
  const readingKey = (): string | null => {
    perf.hitTests++
    const hitTest = document.elementsFromPoint?.bind(document)
    if (typeof hitTest === 'function') {
      for (const x of hitTestXs) {
        let lastRow: HTMLElement | null = null
        let hitAnchoredRow = false
        for (const element of hitTest(x, readingLineY)) {
          if (element === flow) break
          const row = (element as HTMLElement).closest<HTMLElement>('[data-chat-anchor-key]')
          if (row === null || row === lastRow) continue
          lastRow = row
          const anchor = row.dataset.chatAnchorKey
          if (anchor === undefined) continue
          const key = firstItemByAnchor.get(anchor)
            ?? (row.dataset.chatNodeKey === undefined ? undefined : firstItemByAnchor.get(row.dataset.chatNodeKey))
          if (key === undefined) {
            if (flow.contains(row)) hitAnchoredRow = true
            continue
          }
          if (!flow.contains(row) || row.closest('[hidden]') !== null) continue
          return key
        }
        // Center sample already hit an unkeyed transcript row (e.g., tool call);
        // skip the second full hit-test and go straight to binary-search fallback.
        if (hitAnchoredRow) break
      }
    }
    const preceding = owner.anchorAtOrBefore(readingLineY)
    if (preceding !== null) {
      const key = firstItemByAnchor.get(preceding)
      if (key !== undefined) return key
    }
    return nativeActiveTurn === null ? null : itemByKey.has(`turn:${nativeActiveTurn}`) ? `turn:${nativeActiveTurn}` : null
  }
  const availableSegment = (segment: KeyDescriptor): KeyDescriptor[] => {
    const visible = owner.hasVisibleRow(segment.anchorKey)
    if (!visible && !((segment.kind === 'question' || segment.kind === 'answer' || segment.kind === 'output' || segment.kind === 'final')
      && owner.canRevealRow(segment.anchorKey))) return []
    // Native process disclosure may change only the DOM, leaving the source
    // node's visibility untouched. The mounted row is the display authority.
    return [segment.kind === 'output' ? { ...segment, folded: !visible } : segment]
  }
  // Explicit debug read only; no transcript scan on streaming or pointer frames.
  const questionSummary = () => {
    const snapshot = binding === undefined ? undefined : ctx.uiConversation.binding(binding).target('chat').getSnapshot()
    const order = new Set(snapshot?.order ?? [])
    const materialized = snapshot?.nodes.values() ?? []
    const projection = createQuestionDiagnostics()
    buildQuestionKeys(nodes, turnOf, projection)
    const interactive = (item: { kind?: string }) => item.kind === 'question' || item.kind === 'answer'
    const generated = segments.filter(interactive)
    const available = generated.flatMap(availableSegment)
    return {
      source: { orderedNodes: order.size, observedNodes: nodes.length, materializedNodes: materialized.length,
        missingOrderedNodes: [...order].filter(key => snapshot?.nodes.get(key) === undefined).length,
        toolNodesOutsideOrder: materialized.filter(node => node.kind === 'tool-call' && !order.has(node.key)).length },
      projection,
      display: { generated: generated.length, unavailableAnchors: generated.length - available.length,
        unassembled: available.filter(segment => segment.turn === null || turnByNumber.get(segment.turn)?.anchor.kind !== 'loaded').length,
        assembled: items.filter(interactive).length, visible: visibleSlots.filter(slot => interactive(slot.item)).length },
    }
  }
  const effectiveBusyTurn = (): number | null => busyTurn ?? directBusyTurn
  const projectSlots = (): RailSlot[] => {
    const currentBusy = effectiveBusyTurn()
    const protection = `${currentBusy}:${requestedTurn}:${failedTurn}`
    // Reader position affects highlighting/windowing only, never process grouping.
    if (projectionDirty || projectedProtection !== protection) {
      railSlots = projectRailSlots(items, -1, expandedKeys,
        new Set([currentBusy, requestedTurn, failedTurn].filter((turn): turn is number => turn !== null)), collapsedKeys)
      projectionDirty = false; projectedProtection = protection
      perf.railProjections++
    }
    return railSlots
  }
  const rebuildItemIndex = (): void => {
    projectionDirty = true
    itemByKey = new Map()
    itemIndexByKey = new Map()
    firstItemByAnchor = new Map()
    turnItemRanges = new Map()
    items.forEach((item, index) => {
      itemByKey.set(item.key, item)
      itemIndexByKey.set(item.key, index)
      if (item.anchorKey !== null && !firstItemByAnchor.has(item.anchorKey)) firstItemByAnchor.set(item.anchorKey, item.key)
      const range = turnItemRanges.get(item.turn)
      if (range === undefined) turnItemRanges.set(item.turn, { start: index, count: 1 })
      else range.count++
    })
    owner.setMappedAnchors(firstItemByAnchor.keys())
    for (const key of collapsedKeys) if (!itemByKey.has(key)) collapsedKeys.delete(key)
    perf.mappedAnchorRebuilds++
  }
  const sameStrings = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
    if (a === b) return true
    if (a === undefined || b === undefined || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  const segmentsEqual = (a: readonly KeyDescriptor[] | undefined, b: readonly KeyDescriptor[]): boolean => {
    if (a === undefined || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i]
      if (x.key !== y.key || x.anchorKey !== y.anchorKey || x.role !== y.role || x.kind !== y.kind
        || x.turn !== y.turn || x.folded !== y.folded || x.interactionState !== y.interactionState
        || x.title !== y.title || x.preview !== y.preview
        || x.questionHeader !== y.questionHeader || x.questionPrompt !== y.questionPrompt
        || x.answerText !== y.answerText || !sameStrings(x.questionOptions, y.questionOptions)) return false
    }
    return true
  }
  const sameNodes = (a: readonly ChatConversationViewNode[] | undefined, b: readonly ChatConversationViewNode[]): boolean => {
    if (a === undefined || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  const rebuildSemanticState = (): boolean => {
    keyedDirtyKeys.clear()
    const prevQuestionKeys = questionKeys
    const nextQuestionKeys = buildQuestionKeys(nodes, turnOf)
    const nextNodeByKey = new Map<string, ChatConversationViewNode>()
    const nextNodeIndexByKey = new Map<string, number>()
    const nextTurnKeys = new Map<number, string[]>()
    const nextTurnNodes = new Map<number, ChatConversationViewNode[]>()
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]
      nextNodeByKey.set(node.key, node)
      nextNodeIndexByKey.set(node.key, index)
      const turn = turnOf(node)
      if (turn === null) continue
      let keys = nextTurnKeys.get(turn)
      let list = nextTurnNodes.get(turn)
      if (keys === undefined || list === undefined) {
        keys = []; list = []
        nextTurnKeys.set(turn, keys)
        nextTurnNodes.set(turn, list)
      }
      keys.push(node.key)
      list.push(node)
    }
    const nextSegmentsByTurn = new Map<number, KeyDescriptor[]>()
    let changed = nextTurnNodes.size !== segmentsByTurn.size
    for (const [turn, turnNodes] of nextTurnNodes) {
      const prevNodes = turnNodesByTurn.get(turn)
      const prevSegments = segmentsByTurn.get(turn)
      let reuse = prevSegments !== undefined && sameNodes(prevNodes, turnNodes)
      if (reuse) {
        for (const node of turnNodes) {
          if (node.kind !== 'tool-call') continue
          const prevQ = prevQuestionKeys.get(node.key)
          const nextQ = nextQuestionKeys.get(node.key)
          if (prevQ !== nextQ && !(prevQ !== undefined && nextQ !== undefined && segmentsEqual(prevQ, nextQ))) {
            reuse = false
            break
          }
        }
      }
      if (reuse) {
        nextSegmentsByTurn.set(turn, prevSegments!)
        continue
      }
      const computed = buildNavigationNodesWithQuestions(turnNodes, nextQuestionKeys)
      nextSegmentsByTurn.set(turn, computed)
      if (!changed && !segmentsEqual(prevSegments, computed)) changed = true
    }
    questionKeys = nextQuestionKeys
    nodeByKey = nextNodeByKey
    nodeIndexByKey = nextNodeIndexByKey
    turnKeys = nextTurnKeys
    turnNodesByTurn = nextTurnNodes
    segmentsByTurn = nextSegmentsByTurn
    if (changed) {
      segments = [...segmentsByTurn.values()].flat()
      perf.nodeRebuilds++
    }
    return changed
  }
  const rebuildItemsFromSegments = (): void => {
    segments = [...segmentsByTurn.values()].flat()
    // If a structural node update introduced an anchor not yet seen by the
    // DOM row index, refresh rows once before filtering availability.
    for (const segment of segments) {
      if (!owner.hasAnchor(segment.anchorKey)) { owner.refreshRows(); break }
    }
    const availableSegments = segments.flatMap(availableSegment)
    items = buildPianoItems(turns, availableSegments, turn => copy('turn', turn))
    rebuildItemIndex()
    perf.itemRebuilds++
    debug.total = items.length
  }
  const replaceTurnItems = (turn: number, nextItems: PianoItem[]): boolean => {
    const range = turnItemRanges.get(turn)
    if (range === undefined || range.count !== nextItems.length) return false
    const previous = items.slice(range.start, range.start + range.count)
    if (previous.some((item, index) => item.key !== nextItems[index]?.key)) return false
    const groupingStable = previous.every((item, index) => {
      const next = nextItems[index]
      return item.kind === next.kind && item.role === next.role && item.turn === next.turn && item.folded === next.folded
    })
    if (!groupingStable) projectionDirty = true
    const anchorsStable = previous.every((item, index) => item.anchorKey === nextItems[index]?.anchorKey)
    if (!anchorsStable) {
      const oldKeys = new Set(previous.map(item => item.key))
      for (const item of previous) {
        if (item.anchorKey !== null && oldKeys.has(firstItemByAnchor.get(item.anchorKey) ?? '')) firstItemByAnchor.delete(item.anchorKey)
      }
    }
    nextItems.forEach((item, offset) => {
      const index = range.start + offset
      items[index] = item
      itemByKey.set(item.key, item)
      itemIndexByKey.set(item.key, index)
      if (!anchorsStable && item.anchorKey !== null && !firstItemByAnchor.has(item.anchorKey)) firstItemByAnchor.set(item.anchorKey, item.key)
    })
    // Keep existing rail slot representative items fresh without re-projecting
    // the full conversation when streaming only changed text/preview.
    if (groupingStable && !projectionDirty && railSlots.length > 0) {
      const rangeEnd = range.start + range.count
      const firstSlot = railSlotIndex(railSlots, range.start)
      if (firstSlot >= 0) {
        for (let i = firstSlot; i < railSlots.length && railSlots[i].start < rangeEnd; i++) {
          const slot = railSlots[i]
          slot.item = items[slot.sourceIndex]
          const visibleIndex = i - windowSlotStart
          if (visibleIndex >= 0 && visibleIndex < visibleSlots.length && visibleSlots[visibleIndex].sourceIndex === slot.sourceIndex) {
            visibleSlots[visibleIndex].item = slot.item
          }
        }
      }
    }
    // Streaming text normally changes only preview/title. Avoid re-filtering every
    // transcript row when the stable Piano key -> DOM anchor mapping is unchanged.
    if (!anchorsStable) {
      owner.setMappedAnchors(firstItemByAnchor.keys())
      perf.mappedAnchorRebuilds++
    }
    return true
  }
  const refreshKeyedSemantic = (): { changed: boolean; inPlaceTurns: Set<number> | null } => {
    const dirtyKeys = [...keyedDirtyKeys]
    keyedDirtyKeys.clear()
    if (dirtyKeys.length === 0) return { changed: false, inPlaceTurns: null }
    const dirtyTurns = new Set<number>()
    let requiresFullSemantic = false
    for (const key of dirtyKeys) {
      const index = nodeIndexByKey.get(key)
      const previous = nodeByKey.get(key)
      const next = index === undefined ? undefined : nodes[index]
      if (previous === undefined || next === undefined || next.key !== key || previous.kind !== next.kind) {
        requiresFullSemantic = true
        break
      }
      if (previous.kind === 'tool-call' || next.kind === 'tool-call') {
        // Non-question tool calls (bash, file ops, search, subagents) with
        // unchanged call IDs never affect Piano keys or duplicate-call census.
        if (canSkipToolCallUpdate(previous, next)) {
          nodeByKey.set(key, next)
          const t = turnOf(next)
          if (t !== null) {
            const list = turnNodesByTurn.get(t)
            if (list !== undefined) {
              const pos = list.indexOf(previous)
              if (pos >= 0) list[pos] = next
            }
          }
          continue
        }
        requiresFullSemantic = true
        break
      }
      const oldTurn = turnOf(previous)
      const nextTurn = turnOf(next)
      if (oldTurn !== nextTurn || nextTurn === null) {
        requiresFullSemantic = true
        break
      }
      nodeByKey.set(key, next)
      const list = turnNodesByTurn.get(nextTurn)
      if (list !== undefined) {
        const pos = list.indexOf(previous)
        if (pos >= 0) list[pos] = next
      }
      dirtyTurns.add(nextTurn)
    }
    if (requiresFullSemantic) {
      // Earlier keys in this batch may have updated `turnNodesByTurn` in-place;
      // invalidate their cached segments so `rebuildSemanticState()` recomputes them.
      for (const turn of dirtyTurns) segmentsByTurn.delete(turn)
      if (rebuildSemanticState()) {
        rebuildItemsFromSegments()
        return { changed: true, inPlaceTurns: null }
      }
      return { changed: false, inPlaceTurns: null }
    }
    if (dirtyTurns.size === 0) return { changed: false, inPlaceTurns: null }
    let rebuildAllItems = false
    for (const turn of dirtyTurns) {
      const keys = turnKeys.get(turn)
      const navigationTurn = turnByNumber.get(turn)
      if (keys === undefined || navigationTurn === undefined) {
        rebuildAllItems = true
        continue
      }
      const turnNodes = keys.flatMap(key => {
        const node = nodeByKey.get(key)
        return node === undefined ? [] : [node]
      })
      const nextSegments = buildNavigationNodesWithQuestions(turnNodes, questionKeys)
      segmentsByTurn.set(turn, nextSegments)
      const nextItems = buildPianoItemsForTurn(navigationTurn, nextSegments.flatMap(availableSegment), value => copy('turn', value))
      if (!replaceTurnItems(turn, nextItems)) rebuildAllItems = true
      perf.keyedSemanticUpdates++
    }
    if (rebuildAllItems) {
      rebuildItemsFromSegments()
      return { changed: true, inPlaceTurns: null }
    }
    debug.total = items.length
    return { changed: true, inPlaceTurns: dirtyTurns }
  }
  // `root` is adopted before the host paints, so it is not guaranteed to own a
  // box: a host layer using `display: contents` reports clientWidth 0, an
  // all-zero rect, and — because it generates no box — it is not the containing
  // block either, even though a `position: relative` is set on it. The strip
  // then positions against the nearest ancestor that does generate one, so
  // placement must be expressed in that ancestor's frame, not the collapsed
  // root's all-zero frame.
  const measureRoot = (): HTMLElement => {
    let node: HTMLElement | null = root
    while (node !== null && node !== document.body) {
      const cs = window.getComputedStyle(node)
      if (cs.display !== 'contents' && cs.display !== 'none' && node.clientWidth > 0) return node
      node = node.parentElement
    }
    return root
  }
  const measureLayout = (): void => {
    const anchor = measureRoot()
    const rootRect = root.getBoundingClientRect()
    const flowRect = flow.getBoundingClientRect()
    const scrollRect = scrollport.getBoundingClientRect()
    width = anchor.clientWidth || anchor.getBoundingClientRect().width || window.innerWidth
    // Coordinates follow the box that actually contains the strip. When the
    // root owns a box those are the root's own numbers, so hosts without a
    // collapsed layer are unaffected.
    const origin = anchor === root ? rootRect : anchor.getBoundingClientRect()
    const originLeft = rootRect.width > 0 ? rootRect.left : origin.left
    const originTop = rootRect.height > 0 ? rootRect.top : origin.top
    flowLeft = flowRect.left - originLeft
    areaHeight = root.clientHeight || anchor.clientHeight || window.innerHeight
    left = Math.max(16, flowLeft - 108)
    const config = settings.getSnapshot()
    const available = Math.max(0, scrollport.clientHeight - (composerSeat?.offsetHeight ?? 0))
    height = Math.min(railHeight(config), Math.max(config.keyHeight, available - 48))
    capacity = Math.min(config.maxVisible, Math.max(1, Math.floor((height - config.keyHeight) / config.keyGap) + 1))
    top = Math.max(8, (scrollRect.top - originTop) + (available - height) / 2)
    stripViewportTop = originTop + top
    stripViewportLeft = originLeft + left
    readingLineY = scrollRect.top + Math.min(120, scrollport.clientHeight * .18)
    hitTestXs = flowRect.width > 0
      ? [flowRect.left + flowRect.width / 2, Math.min(flowRect.right - 1, flowRect.left + 18)]
      : []
    if (flowRect.width > 0) lastObservedFlowWidth = flowRect.width
    debug.layout.left = left; debug.layout.flowLeft = flowLeft; debug.layout.width = width; debug.layout.top = top
    debug.layout.root = anchor === root ? 'root' : `ancestor:${anchor.className}`
  }
  const renderTooltip = (pending: number, focusedSlot: RailSlot | undefined): void => {
    const config = settings.getSnapshot()
    const focusIndex = focusedSlot?.displayIndex ?? -1
    const focused = selected === null || focusedSlot === undefined ? undefined : itemByKey.get(selected)
    if (focused !== undefined && focusedSlot !== undefined) {
      const collapsed = focusedSlot.end - focusedSlot.start > 1
      const previewIdentity = `${focused.key}:${collapsed ? focusedSlot.end - focusedSlot.start : 1}:${config.language}`
      const previewChanged = tooltipKey !== previewIdentity
      const contentChanged = previewChanged || (pending & (DIRTY_NODES | DIRTY_KEYED_NODES | DIRTY_TURNS)) !== 0
      let textChanged = false
      if (contentChanged) {
        tooltipKey = previewIdentity
        const model = buildTooltipModel(focusedSlot, items, config.language, value => copy('turn', value))
        const nextUnloaded = String(model.unloaded)
        if (tooltipKind !== model.kind) { tooltipKind = model.kind; tooltip.dataset.kind = model.kind; textChanged = true }
        if (tooltipUnloaded !== nextUnloaded) { tooltipUnloaded = nextUnloaded; tooltip.dataset.unloaded = nextUnloaded; textChanged = true }
        if (tooltipBadge !== model.roleLabel) { tooltipBadge = model.roleLabel; badge.textContent = model.roleLabel; textChanged = true }
        if (tooltipTurn !== model.turnLabel) { tooltipTurn = model.turnLabel; turnEl.textContent = model.turnLabel; textChanged = true }
        if (tooltipStatus !== model.statusLabel) { tooltipStatus = model.statusLabel; statusEl.textContent = model.statusLabel; textChanged = true }
        const statusHidden = model.statusLabel === ''
        if (statusEl.hidden !== statusHidden) { statusEl.hidden = statusHidden; textChanged = true }
        if (tooltipTitle !== model.heading) { tooltipTitle = model.heading; title.textContent = model.heading; textChanged = true }
        const titleHidden = model.heading === ''
        if (title.hidden !== titleHidden) { title.hidden = titleHidden; textChanged = true }
        if (tooltipBody !== model.body) { tooltipBody = model.body; body.textContent = model.body; textChanged = true }
        const bodyHidden = model.body === ''
        if (body.hidden !== bodyHidden) { body.hidden = bodyHidden; textChanged = true }
        if (tooltipBodyVariant !== model.bodyVariant) { tooltipBodyVariant = model.bodyVariant; body.dataset.variant = model.bodyVariant; textChanged = true }
        if (tooltipHint !== model.hint) { tooltipHint = model.hint; hintEl.textContent = model.hint; textChanged = true }
        const hintHidden = model.hint === ''
        if (hintEl.hidden !== hintHidden) { hintEl.hidden = hintHidden; textChanged = true }
      }
      const nextTooltipPosition = `${left}:${width}:${top}:${visiblePositions[focusIndex]}`
      if (previewChanged || textChanged || (pending & DIRTY_LAYOUT) !== 0 || tooltipPosition !== nextTooltipPosition) {
        tooltipPosition = nextTooltipPosition
        const previewWidth = cachedTooltipWidth
        const previewHeight = cachedTooltipHeight
        const rootHeight = areaHeight
        const anchorOffset = Math.min(44, Math.max(24, Math.round(previewHeight * 0.42)))
        const nextLeft = `${Math.max(8, Math.min(left + 64, width - previewWidth - 8))}px`
        const nextTop = `${Math.max(8, Math.min(top + visiblePositions[focusIndex] - anchorOffset, rootHeight - previewHeight - 8))}px`
        if (tooltip.style.left !== nextLeft) tooltip.style.left = nextLeft
        if (tooltip.style.top !== nextTop) tooltip.style.top = nextTop
      }
      if (!tooltip.classList.contains('smcp-tooltip-visible')) tooltip.classList.add('smcp-tooltip-visible')
      const focusedId = buttons.get(focusedSlot.item.key)!.id
      if (strip.getAttribute('aria-activedescendant') !== focusedId) strip.setAttribute('aria-activedescendant', focusedId)
      if (strip.getAttribute('aria-describedby') !== tooltip.id) strip.setAttribute('aria-describedby', tooltip.id)
    } else {
      closePreview()
      if (strip.hasAttribute('aria-activedescendant')) strip.removeAttribute('aria-activedescendant')
    }
  }
  const renderFeedback = (pending: number): void => {
    const focusedSlot = slotForKey(selected)
    const focusIndex = focusedSlot?.displayIndex ?? -1
    renderTooltip(pending, focusedSlot)
    // Only amplitude eases on entry/exit. Y continues to follow the latest
    // sample directly; retirement has no semantic selection or click lease.
    const wave = pointerWave.sample(window.performance.now(), motionPreference?.matches)
    const waveSlot = slotForKey(wave.anchor?.key ?? null)
    if (wave.anchor !== null && waveSlot === undefined) pointerWave.reset()
    const followingPointer = focusIndex >= 0 && pointerOffset !== null
    if (strip.classList.contains('smcp-pointer-follow') !== followingPointer) strip.classList.toggle('smcp-pointer-follow', followingPointer)
    // Also suppress CSS chasing on the final fade frame. The next non-pointer
    // render restores normal keyboard/reader transitions from the settled width.
    const pointerFrame = pending === DIRTY_POINTER || (followingPointer && (pending & DIRTY_POINTER) !== 0) || wave.moving
    if (strip.classList.contains('smcp-pointer-frame') !== pointerFrame) strip.classList.toggle('smcp-pointer-frame', pointerFrame)
    const waveCenter = followingPointer ? focusIndex + pointerOffset!
      : focusedSlot !== undefined ? focusIndex
      : waveSlot === undefined ? null : waveSlot.displayIndex + (wave.anchor?.offset ?? 0)
    const strength = followingPointer || focusedSlot === undefined ? wave.strength : 1
    const cssAnimated = !followingPointer && !pointerFrame
    let anyBarChanged = false
    visibleSlots.forEach(slot => {
      const button = buttons.get(slot.item.key)
      if (button === undefined) return
      writeClass(button, 'smcp-bar-hover', slot === focusedSlot)
      const w = barWidth(slot.item, slot.displayIndex, waveCenter, strength)
      const prevW = paintedWidths.get(slot.item.key)
      if (prevW !== undefined && Math.abs(prevW - w) > 0.01) anyBarChanged = true
      paintedWidths.set(slot.item.key, w)
      writeStyle(button, 'transform', `scaleX(${w / 48})`)
    })
    if (cssAnimated && anyBarChanged) lastCssTransitionAt = window.performance.now()
    if (!suppressWaveSchedule && wave.moving && waveSlot !== undefined) schedule(DIRTY_POINTER)
  }
  const readInheritedFolded = (conversation: ReturnType<ClientContext['uiConversation']['binding']> | undefined): boolean => {
    const snap = (conversation as { snapshot?: { getSnapshot(): { inheritedHistoryFolded?: boolean } } } | undefined)?.snapshot?.getSnapshot()
    return snap?.inheritedHistoryFolded === true
  }
  const canLoadDirectly = (turn: number): boolean => {
    if (typeof binding?.session?.loadThrough !== 'function') return false
    return turnByNumber.get(turn)?.anchor.kind === 'unloaded'
  }
  const turnsEqual = (a: readonly NavigationTurn[], b: readonly NavigationTurn[]): boolean => {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i]
      if (x.turn !== y.turn || x.prompt !== y.prompt || x.response !== y.response || x.anchor.kind !== y.anchor.kind) return false
      if (x.anchor.kind === 'loaded' ? x.anchor.key !== (y.anchor as { kind: 'loaded'; key: string }).key
        : x.anchor.seq !== (y.anchor as { kind: 'unloaded'; seq: number }).seq) return false
    }
    return true
  }
  const render = (pending: number): void => {
    if (pending === DIRTY_POINTER) {
      perf.renders++
      if (!nativeReady || strip.hidden) { pendingPointer = null; pendingWheelReproject = null; return }
      applyPointer()
      renderFeedback(pending)
      perf.pointerFrames++
      return
    }
    let turnsChanged = false
    if ((pending & DIRTY_TURNS) !== 0) {
      const conversation = binding === undefined ? undefined : ctx.uiConversation.binding(binding)
      const snapshot = conversation?.target('chat').getSnapshot()
      const loaded = snapshot?.navigation.items() ?? []
      inheritedHistoryFolded = readInheritedFolded(conversation)
      const outline = inheritedHistoryFolded ? undefined : binding?.session.projections.faceOf('turnOutline').getSnapshot()
      const nextTurns = mergeNavigationTurns(loaded, outline)
      if (!turnsEqual(turns, nextTurns)) {
        turns = nextTurns
        turnByNumber = new Map(turns.map(turn => [turn.turn, turn]))
        turnsChanged = true
        perf.turnRebuilds++
      }
    }
    let nodesChanged = false
    let keyedChanged = false
    let inPlaceTurns: Set<number> | null = null
    if ((pending & DIRTY_NODES) !== 0) nodesChanged = rebuildSemanticState()
    else if ((pending & DIRTY_KEYED_NODES) !== 0) {
      const keyed = refreshKeyedSemantic()
      keyedChanged = keyed.changed
      inPlaceTurns = keyed.inPlaceTurns
    }
    // Non-semantic updates (e.g., streaming bash/file tool calls) leave turns and
    // Piano keys untouched; skip full rendering when nothing else is dirty, while
    // preserving explicit pointer/view requests coalesced into the same frame.
    if (!turnsChanged && !nodesChanged && !keyedChanged && debug.mode === 'piano'
      && (pending & (DIRTY_NAV | DIRTY_ROWS | DIRTY_ITEMS | DIRTY_LAYOUT | DIRTY_NATIVE_STATE | DIRTY_READER | DIRTY_VIEW)) === 0
      && (pending & (DIRTY_NODES | DIRTY_KEYED_NODES)) !== 0) {
      if ((pending & DIRTY_POINTER) !== 0) {
        perf.renders++
        if (!nativeReady || strip.hidden) { pendingPointer = null; pendingWheelReproject = null; return }
        applyPointer()
        renderFeedback(DIRTY_POINTER)
        perf.pointerFrames++
      }
      return
    }
    // In-place keyed streaming text updates leave rail geometry, slot grouping,
    // and bar transforms unchanged. Update only affected aria-labels and an
    // actively previewed tooltip instead of running a full rail render.
    if (keyedChanged && !turnsChanged && !nodesChanged && !projectionDirty && inPlaceTurns !== null
      && debug.mode === 'piano' && nativeReady && !strip.hidden
      && (pending & (DIRTY_NAV | DIRTY_ROWS | DIRTY_ITEMS | DIRTY_LAYOUT | DIRTY_NATIVE_STATE | DIRTY_READER | DIRTY_VIEW)) === 0) {
      perf.renders++
      const config = settings.getSnapshot()
      for (const slot of visibleSlots) {
        if (!inPlaceTurns.has(slot.item.turn)) continue
        const button = buttons.get(slot.item.key)
        if (button === undefined) continue
        const collapsed = slot.end - slot.start > 1
        writeAttr(button, 'aria-label', collapsed ? collapsedCopy(slot.end - slot.start) : `${copy('turn', slot.item.turn)} · ${semanticLabel(slot.item, config.language)}: ${slot.item.title}`)
      }
      if ((pending & DIRTY_POINTER) !== 0) {
        applyPointer()
        renderFeedback(DIRTY_POINTER | DIRTY_KEYED_NODES)
        perf.pointerFrames++
      } else if (selected !== null) {
        const focusedSlot = slotForKey(selected)
        if (focusedSlot !== undefined && inPlaceTurns.has(focusedSlot.item.turn)) {
          renderTooltip(DIRTY_KEYED_NODES, focusedSlot)
        }
      }
      return
    }
    perf.renders++
    if ((pending & DIRTY_ROWS) !== 0) owner.refreshRows()
    if ((pending & (DIRTY_NAV | DIRTY_ROWS)) !== 0 || turnsChanged) {
      nativeReady = owner.reconcileNav(turns)
      perf.domReconciles++
    }
    if (nodesChanged || turnsChanged || (pending & (DIRTY_ROWS | DIRTY_ITEMS)) !== 0) rebuildItemsFromSegments()
    if (pendingDirectLanding !== null && pendingDirectLanding.ticket === activation) {
      const pendingDest = turnByNumber.get(pendingDirectLanding.turn)
      if (pendingDest?.anchor.kind === 'loaded') {
        if (owner.alignAnchor(pendingDest.anchor.key)) {
          pendingDirectLanding = null
          directBusyTurn = null
          requestedTurn = null
          failedTurn = null
        }
      } else if (directBusyTurn === null && !sessionLoadingOlder) {
        pendingDirectLanding = null
      }
    }
    const prevNativeActiveTurn = nativeActiveTurn
    if ((pending & (DIRTY_NATIVE_STATE | DIRTY_NAV | DIRTY_ROWS)) !== 0 || turnsChanged) {
      busyTurn = owner.busy()
      nativeActiveTurn = owner.active()
    }
    if ((pending & DIRTY_LAYOUT) !== 0 || width === 0) measureLayout()
    const gateFails = (): boolean => !nativeReady || items.length === 0 || width < 520 || left + 70 > flowLeft
    if (gateFails()) {
      // Layout-only failures while taken over can ride on stale numbers
      // (claim/release repaints land mid-frame; mount-time measurements may
      // predate the first flow layout). Re-measure once — a stale-number
      // failure clears immediately. If the fresh measurement still fails,
      // tolerate up to 3 consecutive misses, scheduling a follow-up frame per
      // miss (ResizeObserver fires once per real change; without a re-schedule
      // the threshold would never be reached) before handing the UI back.
      // Ownership failures (!nativeReady — reconcile already released the
      // native surface) and empty items always fall back immediately:
      // hysteresis is for geometry only.
      let recovered = false
      if (debug.mode === 'piano' && nativeReady && items.length !== 0) {
        measureLayout()
        if (!gateFails()) recovered = true
        else if (++gateMisses < 3) { debug.gateMisses = gateMisses; schedule(DIRTY_LAYOUT); return }
      }
      if (!recovered) {
        gateMisses = 0; debug.gateMisses = 0
        fallback(!nativeReady ? 'contract' : items.length === 0 ? 'empty' : width < 520 ? 'narrow' : 'overlap')
        return
      }
    }
    gateMisses = 0; debug.gateMisses = 0
    const readerOnly = (pending & DIRTY_READER) !== 0 && (pending & ~DIRTY_READER) === 0
    if (readerOnly) {
      const nextActive = readingKey() ?? `turn:${nativeActiveTurn ?? turns.at(-1)?.turn}`
      if (nextActive === active) {
        perf.readerSkips++
        return
      }
      active = nextActive
    }
    const config = settings.getSnapshot()
    const activeBusyTurn = effectiveBusyTurn()
    const loadedBusy = sessionLoadingOlder
    if (requestedTurn !== null && activeBusyTurn === null && !loadedBusy) {
      const destination = turnByNumber.get(requestedTurn)
      failedTurn = destination?.anchor.kind === 'unloaded' ? requestedTurn : null
      requestedTurn = null
    }
    const needsReader = (pending & (DIRTY_READER | DIRTY_ROWS | DIRTY_LAYOUT | DIRTY_TURNS | DIRTY_NODES | DIRTY_ITEMS)) !== 0
      || nativeActiveTurn !== prevNativeActiveTurn
      || active === null || !itemByKey.has(active)
    if (!readerOnly && needsReader) active = readingKey() ?? `turn:${nativeActiveTurn ?? turns.at(-1)?.turn}`
    if (selected !== null && !itemByKey.has(selected)) selected = null
    const centerKey = selected !== null && (document.activeElement === strip || pointerInside || activeBusyTurn !== null) ? selected : active
    const center = Math.max(0, centerKey === null ? 0 : itemIndexByKey.get(centerKey) ?? 0)
    for (const key of expandedKeys) if (!itemByKey.has(key)) { expandedKeys.delete(key); projectionDirty = true }
    railSlots = projectSlots()
    const manual = railSlotIndex(railSlots, browseStart === null ? -1 : itemIndexByKey.get(browseStart) ?? -1)
    windowSlotStart = manual < 0 ? visibleWindow(railSlots.length, railSlotIndex(railSlots, center), capacity).start
      : Math.max(0, Math.min(railSlots.length - capacity, manual))
    visibleSlots = railSlots.slice(windowSlotStart, windowSlotStart + capacity).map((slot, displayIndex) => ({ ...slot, displayIndex }))
    activeSlotKey = slotForKey(active)?.item.key ?? null
    windowStart = visibleSlots[0]?.start ?? 0
    const stripTop = `${top}px`
    const stripLeft = `${left}px`
    const stripHeight = `${height}px`
    if (strip.style.top !== stripTop) strip.style.top = stripTop
    if (strip.style.transform !== 'none') strip.style.transform = 'none'
    if (strip.style.left !== stripLeft) strip.style.left = stripLeft
    if (strip.style.height !== stripHeight) strip.style.height = stripHeight
    visiblePositions = stackPositions(visibleSlots.length, height, config.keyGap, config.keyHeight)
    const retained = new Set(visibleSlots.map(slot => slot.item.key))
    for (const [key, button] of buttons) if (!retained.has(key)) { button.remove(); buttons.delete(key); paintedWidths.delete(key) }
    applyPointer()
    visibleSlots.forEach(slot => {
      const { item, displayIndex: index } = slot
      const collapsed = slot.end - slot.start > 1
      let button = buttons.get(item.key)
      if (button === undefined) {
        button = document.createElement('button')
        button.type = 'button'; button.tabIndex = -1; button.className = 'smcp-bar'
        button.dataset.key = item.key
        button.id = prefix + encodeURIComponent(item.key)
        buttons.set(item.key, button); strip.append(button)
      }
      writeData(button, 'turn', String(item.turn))
      writeData(button, 'role', item.role)
      writeData(button, 'kind', collapsed ? 'output' : item.kind ?? 'turn')
      writeData(button, 'collapsed', String(collapsed))
      writeData(button, 'count', String(slot.end - slot.start))
      writeData(button, 'unloaded', String(!collapsed && item.anchorKey === null))
      // A turn that needs history loading is actionable through its native button
      // when mounted, or directly through the public session.loadThrough(seq) API
      // when native TurnNavigator virtualization omits its button.
      const navBlocked = !collapsed && item.anchorKey === null && !owner.hasButton(item.turn) && !canLoadDirectly(item.turn)
      if (navBlocked !== button.hasAttribute('disabled')) {
        if (navBlocked) button.setAttribute('disabled', '')
        else button.removeAttribute('disabled')
        perf.barWrites++
      }
      writeAttr(button, 'aria-label', collapsed ? collapsedCopy(slot.end - slot.start) : `${copy('turn', item.turn)} · ${semanticLabel(item, config.language)}: ${item.title}`)
      if (collapsed) writeAttr(button, 'aria-expanded', 'false')
      else if (button.hasAttribute('aria-expanded')) { button.removeAttribute('aria-expanded'); perf.barWrites++ }
      writeAttr(button, 'aria-current', String(item.key === activeSlotKey))
      writeAttr(button, 'aria-busy', String(item.turn === activeBusyTurn))
      writeClass(button, 'smcp-bar-current', item.key === activeSlotKey)
      writeStyle(button, 'top', `${visiblePositions[index] - config.keyHeight / 2}px`)
      writeStyle(button, 'height', `${config.keyHeight}px`)
    })
    renderFeedback(pending)
    const nextStatus = localFailure ? landingFailure(config.language)
      : activeBusyTurn !== null ? copy('loading', activeBusyTurn) : failedTurn !== null ? copy('failed', failedTurn) : ''
    if (status.textContent !== nextStatus) status.textContent = nextStatus
    if (strip.hidden) strip.hidden = false
    owner.claim()
    debug.mode = 'piano'; debug.hiddenReason = null; debug.nativeReject = null; debug.nativeSkip = owner.lastSkip; debug.bars = visibleSlots.length; debug.windowStart = windowStart
  }
  const bind = (): void => {
    const id = selection.getSnapshot()
    const next = id === undefined ? undefined : ctx.sessions.binding(id)
    if (next === binding && sourceStop !== undefined) return
    sourceStop?.(); sourceStop = undefined
    clearStreamRefresh(true)
    // Retire any native delayed landing while the old binding still owns the
    // real TurnNavigator. Relying on the outgoing ChatView to unmount first is
    // timing-sensitive when sessions switch during an in-flight history load.
    owner.cancel()
    fallback('binding')
    binding = next; nodes = []; selected = active = browseStart = null
    clearExpansion()
    collapsedKeys.clear(); projectionDirty = true
    sessionLoadingOlder = next?.session.getSnapshot().loadingOlder ?? false
    inheritedHistoryFolded = false
    requestedTurn = directBusyTurn = failedTurn = null; pendingDirectLanding = null; localFailure = false
    debug.sessionId = id === undefined ? undefined : String(id)
    if (retry !== undefined) clearTimeout(retry)
    retry = undefined
    if (next === undefined) {
      turns = []; segments = []; items = []
      questionKeys = new Map(); nodeByKey.clear(); nodeIndexByKey.clear(); turnKeys.clear(); turnNodesByTurn.clear(); segmentsByTurn.clear(); turnByNumber.clear(); turnItemRanges.clear()
      itemByKey.clear(); itemIndexByKey.clear(); firstItemByAnchor.clear()
      for (const button of buttons.values()) button.remove()
      buttons.clear(); paintedWidths.clear()
      if (id !== undefined && retries++ < 20) retry = setTimeout(() => { retry = undefined; bind() }, 300)
      schedule(DIRTY_ALL); return
    }
    retries = 0
    const conversation = ctx.uiConversation.binding(next)
    const target = conversation.target('chat')
    inheritedHistoryFolded = readInheritedFolded(conversation)
    const stops: (() => void)[] = []
    try {
      stops.push(observeChatNodes(target, (value, change, dirtyKeys) => {
        if (!alive || binding !== next) return
        nodes = value
        if (change === 'navigation') {
          scheduleKeyedSemantic([], DIRTY_TURNS | DIRTY_NATIVE_STATE | DIRTY_VIEW)
          return
        }
        if (change === 'keyed') {
          scheduleKeyedSemantic(dirtyKeys ?? [])
          return
        }
        const carry = streamDirtyFlags & ~DIRTY_KEYED_NODES
        clearStreamRefresh(true)
        lastStreamSemanticAt = window.performance.now()
        schedule(DIRTY_NODES | DIRTY_TURNS | carry)
      }))
      const conversationSnapshot = (conversation as { snapshot?: { subscribe(listener: () => void): () => void; getSnapshot(): { inheritedHistoryFolded?: boolean } } }).snapshot
      if (conversationSnapshot !== undefined) {
        stops.push(conversationSnapshot.subscribe(() => {
          const nextFolded = conversationSnapshot.getSnapshot()?.inheritedHistoryFolded === true
          if (nextFolded === inheritedHistoryFolded) return
          inheritedHistoryFolded = nextFolded
          schedule(DIRTY_TURNS | DIRTY_NATIVE_STATE | DIRTY_VIEW)
        }))
      }
      stops.push(next.session.projections.faceOf('turnOutline').subscribe(() => schedule(DIRTY_TURNS | DIRTY_NATIVE_STATE | DIRTY_VIEW)))
      sessionLoadingOlder = next.session.getSnapshot().loadingOlder ?? false
      stops.push(next.session.subscribe(() => {
        const nextLoadingOlder = next.session.getSnapshot().loadingOlder ?? false
        if (nextLoadingOlder === sessionLoadingOlder) return
        sessionLoadingOlder = nextLoadingOlder
        schedule(DIRTY_NATIVE_STATE | DIRTY_VIEW)
      }))
      sourceStop = () => { for (const dispose of stops) dispose() }
    } catch (error) {
      for (const dispose of stops.reverse()) dispose()
      throw error
    }
    schedule(DIRTY_ALL)
  }
  const anchorBrowseAfterActivation = (item: PianoItem, clickedSlot: RailSlot | undefined, wasExpanded: boolean, stayInExpansion: boolean): void => {
    if (stayInExpansion) {
      browseStart ??= items[windowStart]?.key ?? null
      return
    }
    if (wasExpanded && clickedSlot !== undefined) {
      const nextSlots = projectSlots()
      const itemSlot = railSlotIndex(nextSlots, itemIndexByKey.get(item.key) ?? -1)
      if (itemSlot >= 0) {
        const maxWindowStart = Math.max(0, nextSlots.length - capacity)
        const start = Math.max(0, Math.min(maxWindowStart, itemSlot - clickedSlot.displayIndex))
        browseStart = nextSlots[start]?.item.key ?? null
        return
      }
    }
    if (pointerInside && clickedSlot !== undefined) {
      browseStart ??= items[windowStart]?.key ?? null
      return
    }
    browseStart = null
  }
  const activate = (item: PianoItem | undefined): void => {
    if (item === undefined || !nativeReady || strip.hidden) return
    const clickedSlot = slotForKey(item.key)
    const wasExpanded = expandedKeys.size > 0
    const stayInExpansion = expandedKeys.has(item.key)
    // A disclosed group is a navigation list: moving between its members
    // must preserve it. Other semantic/history keys still retire the group.
    if (!stayInExpansion) clearExpansion()
    // When native TurnNavigator virtualization omits an unloaded turn's button,
    // use the public session.loadThrough(seq) contract to page history directly
    // and align once the turn materializes. Only disable/skip if the session
    // host provides neither a native button nor loadThrough.
    if (item.anchorKey === null && !owner.hasButton(item.turn)) {
      const turn = turnByNumber.get(item.turn)
      const session = binding?.session
      const loadThrough = session?.loadThrough
      if (turn?.anchor.kind !== 'unloaded' || session === undefined || typeof loadThrough !== 'function') {
        schedule(DIRTY_VIEW)
        return
      }
      const ticket = ++activation
      landing.cancel()
      owner.cancel()
      failedTurn = null; localFailure = false
      requestedTurn = item.turn
      directBusyTurn = item.turn
      pendingDirectLanding = { turn: item.turn, ticket }
      selected = item.key; active = item.key
      anchorBrowseAfterActivation(item, clickedSlot, wasExpanded, stayInExpansion)
      strip.focus({ preventScroll: true })
      schedule(DIRTY_NATIVE_STATE | DIRTY_VIEW)
      const seq = turn.anchor.seq as Parameters<typeof loadThrough>[0]
      void new Promise<void>(resolve => {
        resolve(loadThrough.call(session, seq))
      }).then(
        () => {
          if (!alive || ticket !== activation) return
          directBusyTurn = null
          schedule(DIRTY_TURNS | DIRTY_ROWS | DIRTY_NATIVE_STATE | DIRTY_VIEW)
        },
        () => {
          if (!alive || ticket !== activation) return
          directBusyTurn = null
          pendingDirectLanding = null
          requestedTurn = null
          failedTurn = item.turn
          schedule(DIRTY_NATIVE_STATE | DIRTY_VIEW)
        },
      )
      return
    }
    const ticket = ++activation
    directBusyTurn = null; pendingDirectLanding = null
    failedTurn = null; localFailure = false
    requestedTurn = item.anchorKey === null ? item.turn : null
    selected = item.key; active = item.key
    anchorBrowseAfterActivation(item, clickedSlot, wasExpanded, stayInExpansion)
    strip.focus({ preventScroll: true })
    void landing.navigate(item).then(ok => {
      if (!alive || ticket !== activation || ok === undefined) return
      if (!ok) { requestedTurn = null; localFailure = true }
      schedule()
    })
    schedule()
  }
  // Hover and clicks follow the visible key, including its expanded portion.
  // Neither path accepts the unused 58px container or an unpainted target.
  const BAR_HIT_TOLERANCE = 3
  const baseWidth = (item: PianoItem): number => item.key === activeSlotKey ? 24 : 10
  const barWidth = (item: PianoItem, index: number, focusIndex: number | null, strength = 1): number => {
    const base = baseWidth(item)
    const wave = focusIndex === null ? 0 : Math.exp(-((index - focusIndex) ** 2) / (2 * 1.35 ** 2))
    // A newly current key may still be painting between 10px and its 24px
    // base. A signed acquisition preserves it without inverting other keys.
    return Math.max(10, base + (48 - base) * wave * strength)
  }
  const nearestIndex = (clientY: number): number => {
    if (visibleSlots.length === 0) return -1
    let best = 0
    const y = clientY - stripViewportTop
    for (let i = 1; i < visibleSlots.length; i++) {
      if (Math.abs(visiblePositions[i] - y) < Math.abs(visiblePositions[best] - y)) best = i
    }
    return best
  }
  const keyHitAt = (clientX: number, clientY: number): { index: number; painted: number } | null => {
    const index = nearestIndex(clientY)
    if (index < 0) return null
    const slot = visibleSlots[index]
    if (slot === undefined) return null
    // Hidden members must not leave a tall invisible click/hover region.
    if (Math.abs(clientY - stripViewportTop - visiblePositions[index]) > settings.getSnapshot().keyGap / 2) return null
    const item = slot.item
    // Steady-state pointer frames already know exact painted widths without
    // forcing a layout read; only sample the DOM when entering mid-transition
    // after a reader/keyboard CSS transform animation.
    const button = buttons.get(item.key)
    const painted = button !== undefined && !pointerInside && window.performance.now() - lastCssTransitionAt < 120
      ? button.getBoundingClientRect().width
      : paintedWidths.get(item.key) ?? baseWidth(item)
    const x = clientX - stripViewportLeft
    return x >= -BAR_HIT_TOLERANCE && x <= painted + BAR_HIT_TOLERANCE ? { index, painted } : null
  }
  const applyPointer = (): void => {
    const sample = pendingPointer ?? (pendingWheelReproject === null ? null : { x: pendingWheelReproject.x, y: pendingWheelReproject.y })
    const lease = pendingWheelReproject?.lease ?? false
    pendingPointer = null
    pendingWheelReproject = null
    if (sample === null) return
    const now = window.performance.now(), reducedMotion = motionPreference?.matches
    let index = -1
    let painted = 0
    if (lease) {
      index = nearestIndex(sample.y)
      if (index >= 0 && Math.abs(sample.y - stripViewportTop - visiblePositions[index]) > settings.getSnapshot().keyGap / 2) {
        index = -1
      }
    } else {
      const hit = keyHitAt(sample.x, sample.y)
      if (hit !== null) {
        index = hit.index
        painted = hit.painted
      }
    }
    const slot = index < 0 ? undefined : visibleSlots[index]
    pointerInside = true
    lastPointer = sample
    browseStart ??= items[windowStart]?.key ?? null
    selected = slot?.item.key ?? null
    pointerOffset = slot === undefined ? null
      : (sample.y - stripViewportTop - visiblePositions[index]) / settings.getSnapshot().keyGap
    let paintedStrength = 0
    if (slot !== undefined) {
      const peak = barWidth(slot.item, slot.displayIndex, slot.displayIndex + pointerOffset!) - baseWidth(slot.item)
      paintedStrength = lease ? 1 : (peak === 0 ? 0 : (painted - baseWidth(slot.item)) / peak)
    }
    pointerWave.point(slot === undefined ? null : { key: slot.item.key, offset: pointerOffset! }, now, reducedMotion, paintedStrength)
    if (slot !== undefined) {
      // A new Y offset or scrolled bar can narrow this frame's key. Revalidate
      // the resulting paint without a second DOM read, even if no later pointer event arrives.
      const nextWidth = barWidth(
        slot.item,
        slot.displayIndex,
        slot.displayIndex + pointerOffset!,
        lease ? 1 : pointerWave.sample(now, reducedMotion).strength,
      )
      const dx = sample.x - stripViewportLeft
      if (dx < -BAR_HIT_TOLERANCE || dx > nextWidth + BAR_HIT_TOLERANCE) {
        selected = null; pointerOffset = null; pointerSelection = false
        pointerWave.point(null, now, reducedMotion)
      } else {
        pointerSelection = true
      }
    } else {
      pointerSelection = false
    }
  }
  const clearPointer = (): void => { pendingPointer = null; pendingWheelReproject = null; pointerOffset = null; pointerWave.reset() }
  const pointerMove = (event: PointerEvent): void => {
    // Read painted geometry once for the latest sample in the next frame,
    // rather than once for every raw high-frequency pointer event.
    // Keep pendingWheelReproject so coalesced pointermove + wheel evaluates
    // the fresh coordinates under the active capture lease.
    pendingPointer = { x: event.clientX, y: event.clientY }
    schedule(DIRTY_POINTER)
  }
  const retireExpansion = (): void => { clearExpansion(); clearPointer(); pointerSelection = false; wheelBrowse.reset(); selected = null; browseStart = null; schedule(DIRTY_VIEW) }
  const releaseHover = (): void => {
    selected = null
    if (expandedKeys.size === 0) browseStart = null
    // Leaving an unexpanded rail also releases manual browsing and recenters
    // its window on the reader; this requires the normal projection/window path.
    schedule(DIRTY_VIEW)
  }
  const clearHover = (): void => { clearPointer(); lastPointer = null; pointerInside = false; pointerSelection = false; wheelBrowse.reset(); releaseHover() }
  const pointerLeave = (): void => {
    pendingPointer = null; pendingWheelReproject = null; lastPointer = null
    pointerOffset = null; pointerInside = false; pointerSelection = false
    wheelBrowse.reset()
    pointerWave.point(null, window.performance.now(), motionPreference?.matches)
    releaseHover()
  }
  const engage = (key: string | null): void => {
    // Home/End followed by Enter, or a second activation after disclosure,
    // can arrive before rAF. Apply the queued projection before resolving it.
    if (frame !== 0) { window.cancelAnimationFrame(frame); frame = 0; flushRender() }
    if (!nativeReady || strip.hidden) return
    const slot = slotForKey(key)
    if (slot === undefined) return
    clearPointer()
    if (slot.end - slot.start > 1) {
      const clickedDisplayIndex = slot.displayIndex
      const groupLen = slot.end - slot.start
      clearExpansion()
      for (let index = slot.start; index < slot.end; index++) {
        const member = items[index].key
        collapsedKeys.delete(member); expandedKeys.add(member)
      }
      projectionDirty = true
      // A group is a navigation entry too: disclose and land on its first
      // member in one action, using the same native reveal/landing path.
      activate(items[slot.start])
      const nextSlots = projectSlots()
      const runStart = railSlotIndex(nextSlots, slot.start)
      const maxWindowStart = Math.max(0, nextSlots.length - capacity)
      // Anchor the expanded group's first member at the clicked slot position,
      // shifting upward only as much as needed to fit the disclosed members.
      const anchoredStart = runStart - clickedDisplayIndex
      const minStartToFit = runStart + Math.min(groupLen, capacity) - capacity
      const start = Math.max(0, Math.min(maxWindowStart, Math.max(anchoredStart, minStartToFit)))
      browseStart = nextSlots[start]?.item.key ?? null
      schedule(DIRTY_VIEW)
      return
    }
    activate(itemByKey.get(key ?? ''))
  }
  const click = (event: MouseEvent): void => {
    // A click can arrive before the queued pointer/layout frame. Resolve
    // geometry only after that frame, just as engage resolves slot identity.
    // Suppress pointer-wave rescheduling during this flush so engage() does not
    // trigger a redundant second synchronous render in the same click handler.
    if (frame !== 0) {
      window.cancelAnimationFrame(frame); frame = 0
      suppressWaveSchedule = true
      try { flushRender() } finally { suppressWaveSchedule = false }
    }
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key
    if (key !== undefined) { engage(key); return }
    const hit = keyHitAt(event.clientX, event.clientY)
    if (hit !== null) {
      pointerInside = true
      lastPointer = { x: event.clientX, y: event.clientY }
      pointerSelection = true
      engage(visibleSlots[hit.index].item.key)
    }
  }
  const wheel = (event: WheelEvent): void => {
    if (event.deltaY === 0 || items.length === 0) return
    event.preventDefault()
    const steps = wheelBrowse.consume(event.deltaY, event.deltaMode, capacity, window.performance.now())
    if (steps === 0) return
    const nextSlots = projectSlots()
    const anchorKey = browseStart ?? items[windowStart]?.key
    const current = Math.max(0, railSlotIndex(nextSlots, itemIndexByKey.get(anchorKey ?? '') ?? -1))
    const maxStart = Math.max(0, nextSlots.length - capacity)
    const index = Math.max(0, Math.min(maxStart, current + steps))
    if (index === current) {
      wheelBrowse.reset()
      return
    }
    browseStart = nextSlots[index]?.item.key ?? null
    const hasCoords = event.clientX !== 0 || event.clientY !== 0
    const coords = hasCoords ? { x: event.clientX, y: event.clientY } : (pendingPointer ?? lastPointer)
    pendingPointer = null
    if (coords !== null && (pointerInside || hasCoords)) {
      lastPointer = coords
      pendingWheelReproject = { x: coords.x, y: coords.y, lease: pointerSelection }
    } else {
      pendingWheelReproject = null
      selected = null
      pointerOffset = null
      pointerSelection = false
      pointerWave.reset()
    }
    schedule(pendingWheelReproject === null ? DIRTY_VIEW : DIRTY_VIEW | DIRTY_POINTER)
  }
  const cancelLocal = (): void => {
    activation++; landing.cancel()
    directBusyTurn = null; pendingDirectLanding = null
    requestedTurn = failedTurn = null; localFailure = false; schedule(DIRTY_NATIVE_STATE | DIRTY_VIEW)
  }
  const cancel = (): void => { cancelLocal(); owner.cancel() }
  const keydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') { clearPointer(); pointerSelection = false; wheelBrowse.reset(); event.preventDefault(); cancel(); retireExpansion(); return }
    if (event.key === 'Enter' || event.key === ' ') {
      clearPointer(); pointerSelection = false; wheelBrowse.reset(); event.preventDefault(); engage(selected ?? active ?? items[windowStart]?.key ?? null); return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return
    event.preventDefault()
    clearPointer()
    pointerSelection = false
    wheelBrowse.reset()
    const index = Math.max(0, itemIndexByKey.get(selected ?? active ?? '') ?? 0)
    const page = Math.max(1, visibleSlots.length)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : event.key === 'PageUp' ? -page : page)))
    selected = items[next]?.key ?? null
    const slot = railSlotIndex(railSlots, next)
    browseStart = railSlots[visibleWindow(railSlots.length, slot, page).start]?.item.key ?? null
    schedule(DIRTY_VIEW)
  }
  const readerKey = (event: KeyboardEvent): void => {
    if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]') !== null) return
    if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' '].includes(event.key)) cancel()
  }
  const readerPointer = (event: Event): void => {
    // NativeNavigation already handles pointerdown once, including touch.
    // This listener only retires the short local disclosure transaction.
    if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable="true"]') === null) cancelLocal()
  }
  const onScroll = (): void => { schedule(DIRTY_READER) }
  let composerSeat = scrollport.querySelector<HTMLElement>('[data-composer-seat]')
  let resize: ResizeObserver | null = null
  const touchesAnchor = (node: Node): boolean => node instanceof window.Element
    && (node.matches('[data-chat-anchor-key]') || node.querySelector('[data-chat-anchor-key]') !== null)
  const touchesNavigation = (node: Node): boolean => node instanceof window.Element
    && (node.matches('nav,[role="navigation"]') || node.querySelector('nav,[role="navigation"]') !== null)
  const touchesComposer = (node: Node): boolean => node instanceof window.Element
    && (node.matches('[data-composer-seat]') || node.querySelector('[data-composer-seat]') !== null)
  let composerParent: HTMLElement | null = composerSeat?.parentElement ?? null
  let composerDom: MutationObserver | null = null
  const observeComposerParent = (): void => {
    composerDom?.disconnect()
    if (composerDom === null) return
    composerDom.observe(scrollport, { childList: true })
    if (composerParent !== null && composerParent !== scrollport) composerDom.observe(composerParent, { childList: true })
  }
  const syncComposerSeat = (): void => {
    const next = scrollport.querySelector<HTMLElement>('[data-composer-seat]')
    const nextParent = next?.parentElement ?? null
    if (next === composerSeat && nextParent === composerParent) return
    if (composerSeat !== null) resize?.unobserve(composerSeat)
    composerSeat = next
    composerParent = nextParent
    if (composerSeat !== null) resize?.observe(composerSeat)
    observeComposerParent()
  }
  const childListDirtyFlags = (record: MutationRecord): number => {
    const target = record.target instanceof window.Element ? record.target : record.target.parentElement
    const outsideFlow = target === null || !flow.contains(target)
    let flags = 0
    if (outsideFlow && target?.closest('nav,[role="navigation"]') !== null) flags |= DIRTY_NAV
    if (outsideFlow && flags === 0) {
      for (const node of record.addedNodes) if (touchesNavigation(node)) { flags |= DIRTY_NAV; break }
      if (flags === 0) for (const node of record.removedNodes) if (touchesNavigation(node)) { flags |= DIRTY_NAV; break }
    }
    if (!outsideFlow || target === flow) {
      for (const node of record.addedNodes) if (touchesAnchor(node)) { flags |= DIRTY_ROWS; break }
      if ((flags & DIRTY_ROWS) === 0) for (const node of record.removedNodes) if (touchesAnchor(node)) { flags |= DIRTY_ROWS; break }
    } else {
      for (const node of record.addedNodes) if (node !== flow && touchesAnchor(node)) { flags |= DIRTY_ROWS; break }
      if ((flags & DIRTY_ROWS) === 0) for (const node of record.removedNodes) if (node !== flow && touchesAnchor(node)) { flags |= DIRTY_ROWS; break }
    }
    return flags
  }
  let nativeSurface: HTMLElement | null = null
  let nativeSurfaceParent: HTMLElement | null = null
  let observedNavSurfaces: HTMLElement[] = []
  // Same scope contract as native-navigation reconcile: DSH 0.1.7 mounts the
  // TurnNavigator at the [data-conversation-scroll] level, outside
  // flow.parentElement. Surface discovery, structure and attribute observation
  // must cover that scope too, or a claimed navigator silently stops syncing.
  const nativeScope = scrollport ?? local
  // Observe aria/disabled attributes ONLY on native nav surfaces, never on the
  // large expanded transcript subtree inside `flow`.
  const nativeAttributeDom = new MutationObserver(records => {
    let flags = 0
    for (const record of records) {
      if (record.attributeName === 'hidden' || record.attributeName === 'aria-label' || record.attributeName === 'disabled') {
        flags |= DIRTY_NAV | DIRTY_VIEW
      } else if (record.attributeName === 'aria-current' || record.attributeName === 'aria-busy') {
        flags |= DIRTY_NATIVE_STATE | DIRTY_VIEW
      }
    }
    if (flags !== 0) schedule(flags)
  })
  // Inside `flow`, only `hidden` changes affect process/anchor disclosure.
  // Watching `hidden` alone avoids every aria-label/disabled mutation inside
  // expanded messages, code blocks, and tool cards.
  const flowHiddenDom = new MutationObserver(records => {
    for (const record of records) {
      const target = record.target instanceof window.Element ? record.target as HTMLElement : null
      if (target === null) continue
      if (target.hasAttribute('data-chat-anchor-key')
        || target.dataset.turnProcessHidden === 'true'
        || target.hasAttribute('data-chat-group-key')
        || target.hasAttribute('data-step-process-body')) {
        schedule(DIRTY_ROWS | DIRTY_VIEW)
        return
      }
    }
  })
  flowHiddenDom.observe(flow, { subtree: true, attributes: true, attributeFilter: ['hidden'] })
  // DSH 0.2.3+ wraps ChatNodeSeat/ChatGroupSeat items inside a direct
  // [data-slot="conversation.chat.flow"] container under [data-chat-flow].
  // Observe that direct child list too so streaming/paging seat mutations still
  // trigger DIRTY_ROWS without subtree-observing Markdown message churn.
  let flowSlot: HTMLElement | null = null
  const flowSlotDom = new MutationObserver(records => {
    let flags = 0
    for (const record of records) flags |= childListDirtyFlags(record)
    if (flags !== 0) schedule(flags | DIRTY_VIEW)
  })
  const syncFlowSlotObserver = (): void => {
    let next: HTMLElement | null = null
    for (let child = flow.firstElementChild; child !== null; child = child.nextElementSibling) {
      if (child.getAttribute('data-slot') === 'conversation.chat.flow') {
        next = child as HTMLElement
        break
      }
    }
    if (next === flowSlot) return
    flowSlotDom.disconnect()
    flowSlot = next
    if (flowSlot !== null) flowSlotDom.observe(flowSlot, { childList: true })
  }
  // Rebind first: when the observed slot swaps in a new nav, keep watching the
  // live surface instead of the detached one.
  const nativeStructureDom = new MutationObserver(() => {
    syncNativeSurfaceObserver()
    schedule(DIRTY_NAV | DIRTY_VIEW)
  })
  const syncNativeSurfaceObserver = (): void => {
    const surfaces = findNavSurfaces(nativeScope, flow)
    const next = surfaces.find(element => element.getAttribute('aria-label') === nativeT('chat.turnNavigation.label')) ?? null
    // Before the first surface (or after its slot disappears), the navigator
    // may arrive below an already-mounted wrapper. Direct-child observation
    // cannot see that publication. Discover it at any depth while absent;
    // childListDirtyFlags filters transcript churn without rendering.
    // Once found, return to the shallow boundary plus the known native slot.
    structureDom.observe(nativeScope, { childList: true, subtree: next === null })
    // Rebind native attribute observer only when the set of nav landmarks changed.
    const navListChanged = surfaces.length !== observedNavSurfaces.length
      || surfaces.some((el, i) => el !== observedNavSurfaces[i])
    if (navListChanged) {
      nativeAttributeDom.disconnect()
      observedNavSurfaces = surfaces
      for (const surface of surfaces) {
        nativeAttributeDom.observe(surface, { subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-label', 'aria-current', 'aria-busy', 'disabled'] })
      }
    }
    // Keep the connected slot observed while its navigator is absent. Otherwise
    // a later insertion below the scrollport has no observer to wake Piano.
    const nextParent = next?.parentElement ?? (nativeSurfaceParent !== null
      && nativeScope.contains(nativeSurfaceParent) ? nativeSurfaceParent : null)
    // The same nav can be re-slotted under a new wrapper; its parent must be
    // observed too, or a later in-slot replacement goes unseen.
    if (next === nativeSurface && nextParent === nativeSurfaceParent) return
    nativeStructureDom.disconnect()
    nativeSurface = next
    nativeSurfaceParent = nextParent
    if (nativeSurface !== null) {
      nativeStructureDom.observe(nativeSurface, { childList: true, subtree: true })
    }
    if (nextParent !== null && nextParent !== nativeScope) nativeStructureDom.observe(nextParent, { childList: true })
  }
  const structureDom = new MutationObserver(records => {
    let flags = 0
    let flowMutated = false
    for (const record of records) {
      if (record.target === flow) flowMutated = true
      flags |= childListDirtyFlags(record)
    }
    if (flowMutated) syncFlowSlotObserver()
    if (flags === 0) return
    if ((flags & DIRTY_NAV) !== 0) syncNativeSurfaceObserver()
    schedule(flags | DIRTY_VIEW)
  })
  // Official ChatView renders ChatNodeSeat wrappers as direct children of
  // [data-chat-flow] (0.2.0) or [data-slot="conversation.chat.flow"] (0.2.3+).
  // Watching only those structural boundaries avoids Markdown/token body churn.
  structureDom.observe(flow, { childList: true })
  syncFlowSlotObserver()
  structureDom.observe(nativeScope, { childList: true })
  // Official ChatView places TurnNavigator beside the flow in this nested
  // container. Watch it even before the first nav or after the old one unmounts.
  structureDom.observe(local, { childList: true })
  syncNativeSurfaceObserver()
  composerDom = new MutationObserver(records => {
    if (!records.some(record => [...record.addedNodes, ...record.removedNodes].some(touchesComposer))) return
    syncComposerSeat()
    schedule(DIRTY_LAYOUT | DIRTY_VIEW)
  })
  observeComposerParent()
  resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
    // Expanding/streaming messages only grow `flow` vertically, which never
    // changes rail geometry (`measureLayout` reads `flow`'s horizontal box only).
    let needsLayout = entries.length === 0
    let tooltipResized = false
    for (const entry of entries) {
      if (entry.target === tooltip) {
        const box = entry.borderBoxSize?.[0]
        const nextW = box?.inlineSize ?? entry.contentRect?.width
        const nextH = box?.blockSize ?? entry.contentRect?.height
        const wChanged = nextW !== undefined && nextW > 0 && Math.abs(nextW - cachedTooltipWidth) >= 1
        const hChanged = nextH !== undefined && nextH > 0 && Math.abs(nextH - cachedTooltipHeight) >= 1
        if (wChanged) cachedTooltipWidth = nextW
        if (hChanged) cachedTooltipHeight = nextH
        if ((wChanged || hChanged) && tooltip.classList.contains('smcp-tooltip-visible')) tooltipResized = true
        continue
      }
      if (entry.target !== flow) { needsLayout = true; continue }
      const nextWidth = entry.contentRect?.width
      if (nextWidth === undefined || lastObservedFlowWidth === null || Math.abs(nextWidth - lastObservedFlowWidth) >= 0.5) {
        if (nextWidth !== undefined) lastObservedFlowWidth = nextWidth
        needsLayout = true
      }
    }
    if (tooltipResized) {
      tooltipPosition = null
      schedule(needsLayout ? (DIRTY_LAYOUT | DIRTY_VIEW) : DIRTY_VIEW)
    } else if (needsLayout) {
      schedule(DIRTY_LAYOUT | DIRTY_VIEW)
    }
  })
  resize?.observe(root); resize?.observe(flow); resize?.observe(scrollport); resize?.observe(tooltip)
  if (composerSeat !== null) resize?.observe(composerSeat)
  strip.addEventListener('pointermove', pointerMove); strip.addEventListener('pointerleave', pointerLeave)
  strip.addEventListener('blur', clearHover)
  const motionChanged = (): void => { schedule(DIRTY_POINTER) }
  motionPreference?.addEventListener?.('change', motionChanged)
  strip.addEventListener('click', click); strip.addEventListener('wheel', wheel, { passive: false }); strip.addEventListener('keydown', keydown)
  scrollport.addEventListener('scroll', onScroll, { passive: true }); scrollport.addEventListener('wheel', cancel, { passive: true })
  scrollport.addEventListener('touchstart', readerPointer, { passive: true }); scrollport.addEventListener('pointerdown', readerPointer, { passive: true })
  scrollport.addEventListener('keydown', readerKey)
  const listStop = ctx.sessions.list.subscribe(() => { retries = 0; bind() })
  const selectedStop = selection.subscribe(() => { retries = 0; bind() })
  let appliedSettings = settings.getSnapshot()
  syncPalette(strip.style, appliedSettings)
  syncPalette(tooltip.style, appliedSettings)
  const settingsStop = settings.subscribe(() => {
    const next = settings.getSnapshot()
    syncPalette(strip.style, next, appliedSettings)
    syncPalette(tooltip.style, next, appliedSettings)
    let flags = 0
    if (next.language !== appliedSettings.language) flags |= DIRTY_NODES | DIRTY_TURNS | DIRTY_ITEMS | DIRTY_LAYOUT | DIRTY_VIEW
    if (next.keyHeight !== appliedSettings.keyHeight || next.keyGap !== appliedSettings.keyGap || next.maxVisible !== appliedSettings.maxVisible) flags |= DIRTY_LAYOUT | DIRTY_VIEW
    appliedSettings = next
    if (flags !== 0) schedule(flags)
  })
  const dispose = (): void => {
    if (!alive) return
    alive = false; activation++; landing.cancel()
    directBusyTurn = null; pendingDirectLanding = null; paintedWidths.clear()
    wheelBrowse.reset(); lastPointer = null; pendingWheelReproject = null; pointerSelection = false; pointerInside = false
    clearPointer()
    motionPreference?.removeEventListener?.('change', motionChanged)
    if (binding?.session.sessionId === selection.getSnapshot()) owner.cancel()
    owner.release(); sourceStop?.(); listStop(); selectedStop(); settingsStop(); structureDom.disconnect(); flowSlotDom.disconnect(); nativeStructureDom.disconnect(); nativeAttributeDom.disconnect(); flowHiddenDom.disconnect(); composerDom?.disconnect(); resize?.disconnect()
    if (retry !== undefined) clearTimeout(retry)
    clearStreamRefresh(true)
    if (frame !== 0) window.cancelAnimationFrame(frame)
    scrollport.removeEventListener('scroll', onScroll); scrollport.removeEventListener('wheel', cancel)
    scrollport.removeEventListener('touchstart', readerPointer); scrollport.removeEventListener('pointerdown', readerPointer)
    scrollport.removeEventListener('keydown', readerKey)
    strip.remove(); tooltip.remove(); style.remove()
    if (forcedPosition && root.style.position === 'relative') root.style.position = originalPosition
    if (debugHost.__smcpDebug === debug) delete debugHost.__smcpDebug
  }
  try { bind() } catch (error) { dispose(); throw error }
  return dispose
}
