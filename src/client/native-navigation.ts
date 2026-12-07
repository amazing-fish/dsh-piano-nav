/**
 * Version-bounded DOM adapter for DSH's real TurnNavigator (validated on
 * 0.1.5-rc.2 and 0.1.7: the navigator slot moved from the flow's parent to
 * the [data-conversation-scroll] level in 0.1.7, and may render auxiliary
 * buttons alongside turn buttons).
 * This is NOT an official plugin API. Validate every accessible button
 * before takeover; fail open to the native UI on contract drift
 * (rejection reason surfaced on `lastReject` for diagnosis).
 * No React internals, source patching, copied ChatView, or private RPCs.
 */
import type { NavigationTurn } from './navigation-model.ts'
export interface NativeLabels {
  navigation(): string
  jump(turn: number, unloaded: boolean): string
}
interface SavedSurface { nav: HTMLElement; visibility: string; priority: string; aria: string | null }

/** Find nav landmarks under `container` without walking the large `skip` transcript subtree. */
export function findNavSurfaces(container: HTMLElement | null, skip: HTMLElement): HTMLElement[] {
  if (container === null) return []
  const result: HTMLElement[] = []
  const stack: HTMLElement[] = []
  for (let child = container.lastElementChild; child !== null; child = child.previousElementSibling) {
    if (child !== skip) stack.push(child as HTMLElement)
  }
  while (stack.length > 0) {
    const element = stack.pop()!
    if (element.tagName === 'NAV' || element.getAttribute('role') === 'navigation') result.push(element)
    for (let child = element.lastElementChild; child !== null; child = child.previousElementSibling) {
      if (child !== skip) stack.push(child as HTMLElement)
    }
  }
  return result
}

/** Whether a hidden="until-found" element is an official revealable process disclosure wrapper. */
export function isRevealableProcessHidden(element: HTMLElement): boolean {
  if (element.getAttribute('hidden') !== 'until-found') return false
  return element.dataset.turnProcessHidden === 'true'
    || element.hasAttribute('data-chat-group-key')
    || element.hasAttribute('data-step-process-body')
}

export function createNativeNavigation(flow: HTMLElement, labels: NativeLabels) {
  const local = flow.parentElement
  const scrollport = flow.closest<HTMLElement>('[data-conversation-scroll]') ?? local
  let nav: HTMLElement | null = null
  let saved: SavedSurface | undefined
  let emptyWindow = 0
  let buttons = new Map<number, HTMLButtonElement>()
  let turns: readonly NavigationTurn[] = []
  let allRows = new Map<string, HTMLElement>()
  let rows = new Map<string, HTMLElement>()
  let revealableKeys = new Set<string>()
  let orderedRows: HTMLElement[] = []
  let mappedAnchors = new Set<string>()
  let mappedRows: HTMLElement[] = []
  // Only bridges synchronous input before the next native DOM publication.
  // Once reconciled, the native aria-busy state is the sole pending authority.
  let issuedUnloaded = false
  const readerPointer = (event: Event): void => {
    const target = event.target as HTMLElement | null
    if (target?.closest('input,textarea,select,[contenteditable="true"]') != null) return
    api.cancel()
  }
  const refreshRows = (): void => {
    allRows = new Map()
    rows = new Map()
    revealableKeys = new Set()
    orderedRows = []
    const flowHidden = flow.closest('[hidden]') !== null
    // Memoize ancestor visibility states inside `flow` so rows sharing a parent
    // container avoid redundant O(depth) closest('[hidden]') traversals.
    // 0 = visible, 1 = revealable (hidden="until-found" process wrapper), 2 = hard-hidden.
    const stateCache = new Map<HTMLElement, 0 | 1 | 2>()
    const classify = (element: HTMLElement): 0 | 1 | 2 => {
      const cached = stateCache.get(element)
      if (cached !== undefined) return cached
      let own: 0 | 1 | 2 = 0
      if (element.hasAttribute('hidden')) {
        own = isRevealableProcessHidden(element) ? 1 : 2
      }
      if (own === 2 || element === flow) {
        const result: 0 | 1 | 2 = flowHidden ? 2 : own
        stateCache.set(element, result)
        return result
      }
      const parent = element.parentElement
      const inherited = parent === null ? (flowHidden ? 2 : 0) : classify(parent)
      const combined: 0 | 1 | 2 = inherited === 2 ? 2 : own === 1 || inherited === 1 ? 1 : 0
      stateCache.set(element, combined)
      return combined
    }
    const indexKey = (key: string, row: HTMLElement, state: 0 | 1 | 2, allowOverwrite: boolean): void => {
      if (!allowOverwrite && allRows.has(key)) return
      allRows.set(key, row)
      if (state === 0) rows.set(key, row)
      else if (state === 1) revealableKeys.add(key)
    }
    for (const row of flow.querySelectorAll<HTMLElement>('[data-chat-anchor-key]')) {
      const key = row.dataset.chatAnchorKey
      if (key === undefined) continue
      const state = classify(row)
      indexKey(key, row, state, true)
      // DSH 0.2.3+ splits grouped nodes onto JSON anchor keys while keeping the
      // canonical node key in `data-chat-node-key`.
      const nodeKey = row.dataset.chatNodeKey
      if (nodeKey !== undefined && nodeKey !== key) {
        const preferResponse = row.dataset.chatGroupPart === undefined || row.dataset.chatGroupPart === 'response'
        indexKey(nodeKey, row, state, preferResponse)
      }
      if (state === 0) orderedRows.push(row)
    }
    mappedRows = orderedRows.filter(row => mappedAnchors.has(row.dataset.chatAnchorKey ?? '') || (row.dataset.chatNodeKey !== undefined && mappedAnchors.has(row.dataset.chatNodeKey)))
  }
  const setMappedAnchors = (anchors: Iterable<string>): void => {
    mappedAnchors = new Set(anchors)
    mappedRows = orderedRows.filter(row => mappedAnchors.has(row.dataset.chatAnchorKey ?? '') || (row.dataset.chatNodeKey !== undefined && mappedAnchors.has(row.dataset.chatNodeKey)))
  }
  const release = (): void => {
    issuedUnloaded = false
    scrollport?.removeEventListener('pointerdown', readerPointer)
    if (saved === undefined) return
    const old = saved
    saved = undefined
    if (old.nav.style.getPropertyValue('visibility') === 'hidden' && old.nav.style.getPropertyPriority('visibility') === 'important') {
      if (old.visibility) old.nav.style.setProperty('visibility', old.visibility, old.priority)
      else old.nav.style.removeProperty('visibility')
    }
    if (old.nav.getAttribute('aria-hidden') === 'true') {
      if (old.aria === null) old.nav.removeAttribute('aria-hidden')
      else old.nav.setAttribute('aria-hidden', old.aria)
    }
  }
  const rowFor = (key: string): HTMLElement | null => {
    const row = rows.get(key) ?? allRows.get(key)
    return row?.isConnected && row.closest('[hidden]') === null ? row : null
  }
  const rawRow = (key: string): HTMLElement | null => {
    const row = allRows.get(key)
    return row?.isConnected ? row : null
  }
  const hasVisibleRow = (key: string): boolean => rows.has(key)
  const canRevealRow = (key: string): boolean => revealableKeys.has(key)
  const hasAnchor = (key: string): boolean => allRows.has(key)
  const anchorAtOrBefore = (clientY: number, retried = false): string | null => {
    let low = 0
    let high = mappedRows.length - 1
    let chosen: HTMLElement | null = null
    // Only rows represented in the Piano participate, so unkeyed process/control
    // anchors cannot force a fallback to the beginning of the Turn.
    while (low <= high) {
      const middle = (low + high) >>> 1
      const row = mappedRows[middle]
      if (!row.isConnected || row.hidden) {
        if (retried) return null
        refreshRows()
        return anchorAtOrBefore(clientY, true)
      }
      if (row.getBoundingClientRect().top <= clientY) {
        chosen = row
        low = middle + 1
      } else high = middle - 1
    }
    if (chosen !== null && chosen.closest('[hidden]') !== null) {
      if (retried) return null
      refreshRows()
      return anchorAtOrBefore(clientY, true)
    }
    if (chosen === null) return null
    const anchorKey = chosen.dataset.chatAnchorKey
    if (anchorKey !== undefined && mappedAnchors.has(anchorKey)) return anchorKey
    const nodeKey = chosen.dataset.chatNodeKey
    return nodeKey !== undefined && mappedAnchors.has(nodeKey) ? nodeKey : anchorKey ?? null
  }
  const flushReaderPosition = (): void => {
    // Feed the original ChatView's scroll/restoration ledger after a precise
    // segment landing. Do not duplicate chatScroll or its follow state.
    scrollport?.dispatchEvent(new Event('scroll'))
    scrollport?.dispatchEvent(new Event('scrollend'))
  }
  const alignAnchor = (anchorKey: string): boolean => {
    if (scrollport === null || !flow.isConnected) return false
    let row = rowFor(anchorKey)
    if (row === null) { refreshRows(); row = rowFor(anchorKey) }
    if (row === null) return false
    scrollport.scrollTop += row.getBoundingClientRect().top - scrollport.getBoundingClientRect().top - 24
    flushReaderPosition()
    return true
  }
  const busy = (): number | null => {
    for (const [turn, button] of buttons) if (button.getAttribute('aria-busy') === 'true') return turn
    return null
  }
  /** Whether ANY official button is mid-load, including ones virtualized out
   *  of our partial map (Piano-issued or native-issued jumps alike). The
   *  cancellation gate must not depend on map visibility. */
  const hasNativeBusy = (): boolean => nav !== null && nav.querySelector('button[aria-busy="true"]') !== null
  let emptySince: number | null = null
  let emptyRecheckScheduled = false
  const api = {
    refreshRows, rowFor, rawRow, hasVisibleRow, canRevealRow, hasAnchor, setMappedAnchors, anchorAtOrBefore, alignAnchor, release, busy,
    /** Why the most recent reconcile refused takeover; null when it accepted. */
    lastReject: null as string | null,
    /** How many turns the most recent reconcile left unmapped (virtualized-out buttons); null when none. */
    lastSkip: null as string | null,
    /** Set by the strip: a self-driven recheck (empty-window hold) changed
     *  the takeover state outside the strip's render flow, so its cached
     *  nativeReady/mode is stale and it must schedule a re-render. Passive
     *  reconcile calls from the strip itself do NOT fire this. */
    onExternalReconcile: null as (() => void) | null,
    /** While holding an empty virtualizer window, drive the recheck ourselves:
     *  child-list mutations stop firing once every button is gone, so nobody
     *  else would re-run reconcile to notice the refill or the deadline. */
    scheduleEmptyRecheck(): void {
      if (emptyRecheckScheduled) return
      emptyRecheckScheduled = true
      const raf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) => { setTimeout(() => callback(performance.now()), 16); return 0 }
      raf(() => {
        emptyRecheckScheduled = false
        if (saved !== undefined) {
          // Both outcomes leave the strip's cached nativeReady stale: a
          // surrender released the native surface it still thinks it owns,
          // a recovery refilled the mapping it thinks is empty.
          api.reconcileNav(turns)
          api.onExternalReconcile?.()
        }
      })
    },
    /** Reconcile only the native TurnNavigator surface without rescanning transcript rows. */
    reconcileNav(next: readonly NavigationTurn[]): boolean {
      turns = next
      // DSH 0.1.7 mounts the TurnNavigator slot at the [data-conversation-scroll]
      // level (a sticky overlay beside the flow), no longer inside
      // flow.parentElement. Search the scrollport while skipping the large
      // transcript flow subtree, so 0.1.5 and 0.1.7 layouts both resolve fast.
      const scope = scrollport ?? local
      // Do not mistake an unmatched/ambiguous native landmark for the genuine
      // absence that the official single-Turn renderer normally produces.
      const surfaces = findNavSurfaces(scope, flow)
      const candidates = surfaces.filter(element => element.getAttribute('aria-label') === labels.navigation())
      const candidate = surfaces.length === 1 && candidates.length === 1 ? candidates[0] : null
      if (surfaces.length !== 1) api.lastReject = `surfaces:${surfaces.length}`
      else if (candidate === null) api.lastReject = 'label-mismatch'
      const nextButtons = new Map<number, HTMLButtonElement>()
      if (candidate !== null) {
        const all = [...candidate.querySelectorAll<HTMLButtonElement>('button')]
        const byLabel = new Map<string, HTMLButtonElement[]>()
        for (const button of all) {
          const label = button.getAttribute('aria-label') ?? ''
          const entries = byLabel.get(label) ?? []
          entries.push(button); byLabel.set(label, entries)
        }
        // 0.1.7's navigator virtualizes its button list: edge turns (typically
        // turn 1) enter and leave the rendered window every frame. A turn
        // whose label is genuinely absent from the surface is a transient
        // rendering-window fact, not a contract break — skip it; the next
        // reconcile re-maps the full set once the window covers it. The kind
        // is our inference too: when the official side has already (not yet)
        // loaded the turn, try the other label variant. But a button that IS
        // rendered, yet disabled without a pending load or ambiguous by
        // label, is an explicit official state and fails open — that is the
        // disabled-state contract asserted by scripts/integration.mjs.
        let skipped = 0
        const claimed = new Set<HTMLButtonElement>()
        // When the surface renders at least one button per turn, an absent
        // label is label drift on a rendered button (contract break — fail
        // open). When it renders fewer, the virtualization window is simply
        // not covering every turn: absence is a transient window fact.
        const plentiful = all.length >= turns.length
        for (const turn of turns) {
          const primary = byLabel.get(labels.jump(turn.turn, turn.anchor.kind === 'unloaded')) ?? []
          const alternate = byLabel.get(labels.jump(turn.turn, turn.anchor.kind !== 'unloaded')) ?? []
          for (const list of [primary, alternate]) for (const button of list) claimed.add(button)
          let button: HTMLButtonElement | null = null
          let absent = true
          let rendered = 0
          for (const list of [primary, alternate]) {
            if (list.length === 0) continue
            absent = false
            rendered += list.length
            if (list.length === 1 && !list[0].disabled) { button = list[0]; break }
          }
          if (button !== null) { nextButtons.set(turn.turn, button); continue }
          if (absent && !plentiful) { skipped++; continue }
          // Rendered but unmappable. A sole mid-load button (disabled while
          // carrying aria-busy) is the transient load state of an unloaded
          // jump — skip until it settles; anything else fails open.
          const sole = rendered === 1 ? (primary[0] ?? alternate[0]) : null
          if (sole !== null && sole.getAttribute('aria-busy') === 'true') { skipped++; continue }
          api.lastReject = `button-match:turn${turn.turn}:${rendered}:${turn.anchor.kind}`
          release(); nav = null; buttons.clear(); return false
        }
        // Every rendered button must be consumed by a recognized turn
        // mapping. A mixed partial window (one valid button + one drifted
        // label) would otherwise take over while hiding the drifted control:
        // an unloaded turn's load entry point would vanish behind a disabled
        // Piano key. Unrecognized buttons always fail open. (Neither 0.1.5
        // nor 0.1.7 renders auxiliary buttons inside the nav — the old
        // all.length === turns.length contract held on 0.1.5 precisely
        // because turn marks were the only buttons there.)
        for (const button of all) {
          if (claimed.has(button)) continue
          api.lastReject = `button-match:unrecognized:${all.length}`
          release(); nav = null; buttons.clear(); return false
        }
        api.lastSkip = skipped === 0 ? null : `skipped:${skipped}`
        if (nextButtons.size === 0) {
          // A demonstrably empty window: not one button rendered at all
          // (all.length === 0) and every turn skipped — the virtualizer
          // collapsed. Releasing here would flash the native shell and
          // re-feed the takeover oscillation; hold the takeover on a wall-clock
          // budget (~1.5s) instead. Keys without mapped buttons degrade via
          // hasButton()/row scrolling; stale map entries fail their
          // isConnected checks once React swaps the nodes out. A nonempty
          // surface with no mappable button (drifted labels, unknown controls)
          // never enters this branch — it fails open below.
          const empty = all.length === 0 && skipped === turns.length && turns.length > 0
          const now = performance.now()
          if (empty && (emptySince === null ? (emptySince = now, true) : now - emptySince < 1500)) {
            emptyWindow++
            api.lastSkip = `empty-window:${emptyWindow}`
            api.lastReject = null
            api.scheduleEmptyRecheck()
            if (candidate === nav) return true
            release(); nav = null; buttons.clear(); return false
          }
          api.lastReject = `button-match:none:skipped${skipped}`
          emptySince = null
          release(); nav = null; buttons.clear(); return false
        }
        emptyWindow = 0
        emptySince = null
        // 0.1.5 asserted all.length === turns.length. Verified against
        // upstream 0.1.7-rc.2 (TurnNavigator.tsx): its nav renders exactly one
        // TurnMark button per virtualized turn and a non-button preview div —
        // no auxiliary buttons. 0.1.5-era surfaces may carry auxiliary
        // controls; every mapped turn already has exactly one enabled match
        // above, so surplus buttons cannot corrupt the mapping.
      } else if (surfaces.length !== 0 || turns.length > 1 || turns.some(turn => turn.anchor.kind === 'unloaded')) {
        if (api.lastReject === null) api.lastReject = `absent-nav:turns${turns.length}`
        release(); nav = null; buttons.clear(); return false
      }
      if (candidate !== nav) release()
      nav = candidate
      buttons = nextButtons
      issuedUnloaded = false
      api.lastReject = null
      return true
    },
    /** Refresh transcript rows and reconcile the native TurnNavigator surface. */
    reconcile(next: readonly NavigationTurn[]): boolean {
      refreshRows()
      return api.reconcileNav(next)
    },
    claim(): void {
      if (nav === null || saved?.nav === nav) return
      saved = { nav, visibility: nav.style.getPropertyValue('visibility'), priority: nav.style.getPropertyPriority('visibility'), aria: nav.getAttribute('aria-hidden') }
      // Keep the original React owner callable while exposing only Piano.
      // Hide with visibility, NOT display: none — display:none removes the
      // layout box, and 0.1.7's virtualized navigator collapses its rendered
      // button window to empty when its buttons stop intersecting. The hidden
      // surface kept that window alive through every takeover frame, which
      // alternated takeover and surrender at rAF rate (skipped:N == all).
      nav.style.setProperty('visibility', 'hidden', 'important')
      nav.setAttribute('aria-hidden', 'true')
      // A temporary geometry fallback released us mid-hold, which stops the
      // self-driven recheck (its gate is saved !== undefined). Reclaiming
      // must not blindly trust the strip's cached readiness: if the surface
      // is still empty, resume the deadline supervision here — otherwise an
      // empty navigator could be owned indefinitely with nobody left to
      // notice the lapse.
      if (nav.querySelector('button') === null && turns.length > 0) {
        if (emptySince === null) emptySince = performance.now()
        api.scheduleEmptyRecheck()
      }
      // Scrollbar dragging and selecting transcript text are reader intent
      // too; these need not emit wheel, touchstart or a navigation key.
      scrollport?.addEventListener('pointerdown', readerPointer, { passive: true })
    },
    active(): number | null {
      for (const [turn, button] of buttons) if (button.getAttribute('aria-current') === 'true') return turn
      return null
    },
    /** Whether the official surface currently renders a live button for this turn
     *  (false while virtualization keeps it outside the rendered window). */
    hasButton(turn: number): boolean {
      return buttons.get(turn)?.isConnected === true
    },
    navigate(turn: number, anchorKey: string | null): boolean {
      if (scrollport === null || !flow.isConnected) return false
      const button = buttons.get(turn)
      let row = anchorKey === null ? null : rowFor(anchorKey)
      if (anchorKey !== null && row === null) {
        refreshRows()
        row = rowFor(anchorKey)
      }
      if (button?.isConnected) {
        if (saved === undefined) return false
        issuedUnloaded = anchorKey === null
        button.click()
      } else if (row === null) {
        // No official button (virtualized out) and no rendered row — the
        // unloaded-turn load action cannot run locally. Every turn with a
        // rendered row stays navigable through direct scrolling, including
        // multi-turn sessions whose edge button is momentarily absent.
        return false
      }
      if (row !== null) {
        scrollport.scrollTop += row.getBoundingClientRect().top - scrollport.getBoundingClientRect().top - 24
        flushReaderPosition()
      }
      return true
    },
    /** Cancel landing, not shared network I/O, through the native superseding action. */
    cancel(): void {
      // All input routes (wheel/touch/keyboard/pointer/dispose) share this
      // ownership gate. Native fallback must not be controlled by a hidden Piano.
      // hasNativeBusy() scans the official surface directly, so a pending load
      // stays cancellable even when its button is virtualized out of the map
      // (Piano-issued or native-issued), and settles closed once it completes.
      if (saved === undefined || scrollport === null || (!issuedUnloaded && !hasNativeBusy())) return
      refreshRows()
      const top = scrollport.scrollTop
      const line = scrollport.getBoundingClientRect().top + 24
      let chosen: { turn: number; distance: number } | undefined
      for (const turn of turns) {
        if (turn.anchor.kind !== 'loaded' || !buttons.get(turn.turn)?.isConnected) continue
        const row = rowFor(turn.anchor.key)
        if (row === null) continue
        const distance = Math.abs(row.getBoundingClientRect().top - line)
        if (chosen === undefined || distance < chosen.distance) chosen = { turn: turn.turn, distance }
      }
      if (chosen !== undefined) {
        issuedUnloaded = false
        buttons.get(chosen.turn)?.click()
        scrollport.scrollTop = top
        flushReaderPosition()
      }
    },
  }
  return api
}
