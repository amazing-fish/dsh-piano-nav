# Changelog

## 1.7.0 — 2026-12-28

- Redesign Piano hover preview cards with deduplication, structured 7-kind layouts, and plain-text Markdown cleanup (#98, Refs #97):
  - Rebuild `src/client/tooltip.ts` as the single pure view-model projection (`buildTooltipModel`, `normalizePreviewText`), keeping width at `min(560px, calc(100vw - 32px))` and neutral light/dark surfaces while splitting explicit Markdown `#` headings only (per CommonMark §4.2, preserving trailing identifiers like `C#`/`F#`) and rendering single-line, long single-paragraph, and multi-paragraph prose as one continuous block with zero duplication.
  - Structure all 7 key kinds: empty-prompt history turns no longer repeat the turn label and show `Unloaded` status + click-to-load hint; `question`/`answer` surface `question.header` with orthogonal prompt/options and answer/context slots; collapsed process groups summarize the first 2–3 segments plus remaining count and expand hint.
  - Add a semantic Meta Header (key-matched swatch synced via `syncPalette(tooltip.style, ...)`, role label, turn number, and DSH `Tag`-style status/count pill), hide empty slots, adapt vertical anchor offset to tooltip height, and clean high-frequency Markdown noise (repeated blank lines, table dividers/rows, bold/underline/inline code, fenced code blocks, links/images, and localized `[image]`/`[file]`) without `innerHTML`.
  - Sync `visibleSlots[visibleIndex].item` alongside `railSlots[i].item` in `replaceTurnItems` so streaming tooltips and `aria-label`s never read stale snapshots, add `scripts/tooltip-contract.mjs` (also wired into CI), and update `scripts/rail-collapse.mjs`, `scripts/settings-browser.mjs`, and `scripts/wheel-browser.mjs`.

## 1.6.0 — 2026-12-07

- Preserve Piano hover selection, wave peak, tooltip preview, and post-wheel clickability across wheel scrolling (#95, Refs #94):
  - Reproject stationary cursor selection in the same render frame after `wheel()` advances `browseStart`, extending horizontal capture lease validity across the hovered envelope (`x <= nextWidth + 3` px and `|dy| <= keyGap / 2`) without firing extra `pointermove` events or `getBoundingClientRect()` reads.
  - Introduce proportional wheel displacement accumulator (`createWheelBrowse`, `WHEEL_UNITS_PER_SLOT = 100`, `WHEEL_IDLE_RESET_MS = 180`) in `src/client/wheel-browse.ts` normalizing pixel, line, and page `deltaMode` inputs, accumulating sub-pixel trackpad bursts, and resetting remainder cleanly on idle timeout or reversal.
  - Keep top/bottom scroll boundaries idempotent while still preventing host scroll (`event.preventDefault()`), keep blank margin (`x = 52px`) and unhovered bars (`x = 30px`) inert, preserve smooth exit wave on `pointerleave`, cleanly reset lease on `Escape`/keyboard/blur/`dispose`, and verify zero Forced Synchronous Layouts via Chromium CDP tracing (`scripts/wheel-browser.mjs` and `scripts/wheel-browse.mjs`).

## 1.5.2 — 2026-12-07

- Eliminate low-turn high-CPU forced layout and non-composited repaints (#92, Refs #91):
  - Isolate `.smcp-strip` (`contain: size layout style`) and `.smcp-tooltip`
    (`contain: layout style`), and switch `.smcp-strip .smcp-bar` animation from
    layout `width` writes to composited `transform: scaleX(w / 48)` with zero
    steady-state `getBoundingClientRect()` reads in `keyHitAt()`.
  - Remove synchronous `tooltip.offsetWidth`/`offsetHeight` reads in favor of
    `ResizeObserver` dimension caching and text deduplication, gate `readingKey()`
    on non-scroll frames, and add an in-place fast path for keyed streaming updates.
  - Update DSH focus/danger CSS token fallback chains to `--dsw-focus-ring-color`
    and `--dsw-alias-state-error-primary`.
- Fix high-turn (80–150 turns) history click and collapsed process expansion UX (#92, Refs #91):
  - Fall back to the public `session.loadThrough(seq)` API (with synchronous-throw
    rollback and post-materialization row alignment) when native `TurnNavigator`
    virtualization omits an unloaded turn's button, reducing unloaded dead keys to 0%
    while continuing to delegate to native `button.click()` when mounted.
  - Anchor expanded process groups, in-group member clicks, and outside-key
    retirements to the clicked rail slot (`Δtop = 0px`, shifting upward only on
    bottom overflow), eliminate redundant double synchronous `flushRender()` in
    `click() -> engage()`, and replace cross-frame `beforematch` polling with a
    targeted `MutationObserver`.
- Adapt to DSH `0.2.3-alpha.3` / `0.2.3-alpha.4` contracts (#92, Refs #91):
  - Recognize `ChatGroupSeat` `hidden="until-found"` wrappers (`data-chat-group-key`,
    `data-step-process-body`), index split `data-chat-node-key` rows (preferring
    `response`), ignore nested `[data-step-process-content][data-chat-flow]`
    containers, observe `[data-slot="conversation.chat.flow"]` child mutations,
    and mirror `conversation.snapshot.inheritedHistoryFolded` withholding.
- Configure repository-owned Gemini PR Review workflow and prompt (#90).

## 1.5.1 — 2026-11-26

- Eliminate lag and stutter on long expanded conversations (#88):
  - Narrow DOM mutation observers so transcript `aria-label`/`disabled` churn inside
    expanded messages never triggers renders, and ignore vertical-only `flow`
    `ResizeObserver` height growth while keeping horizontal width changes responsive.
  - Skip full-session item rebuilds, anchor re-indexing, and rail-slot re-projection
    when virtualized native navigation buttons churn, while scrolling across segments,
    or during non-question tool-call streaming/appends.
  - Reuse per-turn segments across structural rebuilds and update rail slots in-place
    for text-only streaming without re-projecting the whole conversation, while
    preserving fallback invalidation, coalesced pointer/view frames, and duplicate
    tool `callId` census accuracy.
  - Replace full transcript DOM scans during scrolling with O(log N) binary search
    over mapped anchor rows and reuse a single hit-test when the center sample hits
    an unkeyed row.
- Extend npm registry propagation verification retry window to 4 minutes in CI (#87).

## 1.5.0 — 2026-11-25

- Recover rail visibility, containing-block placement, and preview tooltip clamping
  when a DSH 0.2.2+ host wraps the conversation container in a `display: contents`
  layer (#82, #84). Measure the nearest ancestor that owns a box and align placement
  and viewport hit-testing with that frame while leaving hosts with a boxed root unchanged.
- Pin authored user input (`user` / `steering`) against host-generated goal and
  system flow kinds (`turn-trigger`, `command-input`, `command`, compaction, retry,
  error, and process rows) so automatic goal continuations never masquerade as user
  keys (#85).
- Adopt the latest DSH plugin packaging and display metadata specification:
  declare package `icon` (`assets/icon.svg`), export `./locale/*.json` and
  `./cordis.patch.yml`, add localized `locale/en.json`, `locale/zh.json`, and
  `locale/zh-tw.json` display metadata with subdirectory `meta.detail` documents
  (`docs/DETAIL*.md`), set `dsh.manifestVersion: 1`, and verify the installed
  tarball metadata contract across npm 11 and npm 12 pack output formats.

## 1.4.1 — 2026-10-24

- Recover idle conversations when the native navigator first appears inside an
  existing nested slot. Observe descendant structure only while the surface is
  absent; resume the existing narrow observers after discovery, without polling
  or requiring composer input.

## 1.4.0 — 2026-10-22

- Adopt the original three-key Piano mark in the plugin settings page, with
  staggered dark keys and a blue accent. The PNG is embedded in the client
  bundle, so the installed plugin needs no separate image download.
- Share the same mark in the Chinese and English README, with an editable SVG
  source and a reproducible `pnpm build:icon` command.

## 1.3.7 — 2026-10-21

- Recover Piano without composer input when the native navigator returns beneath
  the ChatView container after conversation switching. Keep observing a connected
  empty navigation slot until its surface reappears; preserve native fallback
  while unavailable and release the observers on unmount.

## 1.3.6 — 2026-10-21

- Run full verification on master pushes and automatically publish stable version
  increases after the exact source passes CI. Keep OIDC, manual fallback, registry
  byte verification and Release recovery for both publishing entry points.
- Expand folded process groups and navigate to their first member in one click
  or keyboard activation, revealing native hidden process contents before landing.
- Preserve explicit process expansion while browsing the rail with the mouse
  wheel, including groups longer than the visible window.

## 1.3.5 — 2026-10-20

- Recover question/answer navigation when the host publishes loaded Turn metadata
  without changing Chat order or node-store identity. Keep keyed updates local.
- Coalesce navigation-preview and keyed-node publications through the existing
  streaming update interval, retaining the latest content without token-driven
  global refresh bursts.
- Add an on-demand, content-free question diagnostic summary to distinguish
  source, projection, native-anchor, Turn assembly and visible-window gaps.

## 1.3.4 — 2026-10-19

- Keep completed process groups stable while scrolling or resizing; reading
  position changes highlight/windowing only. Preserve explicit expansion,
  same-group navigation, retirement and busy/pending/failure protection.

- Add a manually triggered GitHub Actions OIDC publishing workflow. Guard
  the requested master commit/version and tested archive; verify the downloaded
  registry package before creating a versioned GitHub Release for market update
  notes. Account 2FA stays enabled; npm and GitHub publication are separate jobs.

## 1.3.3 — 2026-10-18

- Apply only changed color variables while dragging; keep color rows independent
  of the settings page and omit navigation rendering and geometry reads for
  palette-only changes. Decode host settings only on confirmed updates and
  avoid duplicate visual notifications or completion handlers.
- Preview color edits, automatic theme colors and palette resets immediately
  across the picker, legend, demo and actual rail while saving in the background.
  Preserve the latest intent through older acknowledgments, roll back failed
  writes and reject stale revision reads; show pending persistence explicitly.
- Keep tooltip surfaces neutral in light/dark themes even when a host layer
  is tinted, while retaining system forced-color behavior.

## 1.3.2 — 2026-10-18

- Keep hover and previews active throughout the currently painted key,
  including its expanded portion; exit beyond its visible width plus 3px.
  Revalidate the resulting width after diagonal movement; retain finite motion,
  painted click geometry and inert blank margins.
- Coalesce consecutive unstarted edits of the same color into the latest value;
  keep in-flight writes, field changes and reset/unset ordering intact. Emit a
  diagnostic warning containing the original host error when persistence fails.
- Reserve localized settings feedback and the preview's expanded demo space so
  failed saves, retries and process folding do not move the page. Retain errors
  until the corresponding operation succeeds; respect reduced motion. Ignore
  obsolete clipboard completions so copy feedback follows the latest attempt.
- Restore clear theme defaults for history keys and keep custom history colors
  shared by actual borders, the legend, preview and color picker. Apply hover
  and current emphasis to unloaded borders; correct the preview's history label.
- Retain transparent unloaded keys and existing key sizes; 1–2px keys do not
  have enough interior height to display a hollow centre.
- Size the settings preview to its expanded demo keys within the visible window instead of the full window capacity.
- Keep a disclosed process group open when navigating its members; retain retirement on other keys, group replacement and Escape.
- Preserve the latest color-picker draft during asynchronous saves; roll back failed writes and restrict picker activation to the 32px swatch.

Published and registry-verified on 2026-10-18; latest was 1.3.2 at verification.
See the [historical publication record](https://github.com/amazing-fish/dsh-piano-nav/blob/master/docs/releases/1.3.2.md).

## 1.3.1 — 2026-10-17

- Persist six semantic color overrides, shared by actual keys, the settings
  legend and layout preview. Automatic colors follow the host theme.
- Restore one kind, all colors in one mutation, or all preferences; retain old documents and
  reject arbitrary CSS. Preserve current/hover emphasis and non-color labels.
- Refresh cached history fallback titles on language changes while keeping
  color-only updates free of navigation rebuilds.
- Add a shared-projection preview and three-language guidance for history,
  folding, keyboard navigation, window capacity and viewport-limited height.
- Rename the GitHub repository to amazing-fish/dsh-piano-nav and synchronize
  package metadata, current links, media references and the listing entry.

Published as npm latest on 2026-10-17. The registry download matches the
reviewed artifact byte for byte; install, host/client loading and the six
color controls were verified. See the
[publication record](https://github.com/amazing-fish/dsh-piano-nav/blob/master/docs/releases/1.3.1.md).

## 1.3.0 — 2026-10-17

First independent npm release under **dsh-piano-nav**. See the
[publication record](https://github.com/amazing-fish/dsh-piano-nav/blob/master/docs/releases/1.3.0.md)
for the source commit, artifact integrity and registry verification.

- Establish the independent product identity, maintainer information, current
  Chinese/English documentation and package verification; retain attribution.
- Consolidate full-history navigation, the checked native bridge, semantic
  input/process/final/question/answer keys and native fallback.
- Include compact process groups, persistent explicit expansion, native
  reveal-before-landing and navigation-triggered retirement fixes.
- Include continuous pointer-coordinate waves and pointer-only frame updates.
- Retain three-language settings, keyboard access, themes, reduced motion,
  session lifecycle handling and native-component regression coverage.

These capabilities were developed across earlier repository commits and PRs.
This release consolidates them under the new package identity.

## Earlier lineage

The previous manifest was `1.3.0-rc.1` under the original scoped name. Earlier
`1.0.0`–`1.2.0` notes and screenshots belong to the upstream lineage and are
preserved in the repository's `docs/archive/`; they are not publication records
for the new npm package.
