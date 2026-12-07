/** Real strip + Chromium mouse.wheel() continuity, boundary, blank-margin, and CDP Layout=0 verification. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildRailFixture, railHtml } from './rail-browser-fixture.mjs'

const tools = createRequire(path.resolve('.browser-tools/package.json'))
const { chromium } = tools('playwright')
const browser = await chromium.launch({ headless: true })
const bundle = await buildRailFixture()
const results = []
await mkdir('test-results', { recursive: true })

const snapshot = page => page.evaluate(() => {
  const reads = window.pointerGeometryReads ?? 0
  window.pointerGeometryReads = 0
  const rail = document.querySelector('.smcp-unified')
  const selected = document.querySelector('.smcp-bar-hover')
  const bars = [...document.querySelectorAll('.smcp-bar')]
    .map(el => {
      const match = /scaleX\(([^)]+)\)/.exec(el.style.transform)
      return {
        key: el.dataset.key,
        turn: Number(el.dataset.turn),
        id: el.id,
        top: parseFloat(el.style.top),
        width: match ? parseFloat(match[1]) * 48 : parseFloat(el.style.width),
        base: el.classList.contains('smcp-bar-current') ? 24 : 10,
      }
    })
    .sort((a, b) => a.top - b.top)
  return {
    reads,
    selected: selected?.dataset.key ?? null,
    selectedId: selected?.id ?? null,
    selectedTurn: selected ? Number(selected.dataset.turn) : null,
    described: rail.getAttribute('aria-activedescendant'),
    preview: document.querySelector('.smcp-tooltip-title')?.textContent ?? '',
    visible: !!document.querySelector('.smcp-tooltip-visible'),
    perf: { ...window.__smcpDebug.perf },
    clicks: [...window.railFixture.clicks],
    bars,
  }
})

const setupPage = async (reducedMotion) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.setContent(railHtml)
  await page.evaluate(() => {
    window.historyOnly = false
    window.railOptions = { hidden: true, processCount: 6, leadingHistory: 70 }
    window.__wheelEvents = []
    document.addEventListener('wheel', e => {
      window.__wheelEvents.push({ deltaY: e.deltaY, defaultPrevented: e.defaultPrevented })
    }, { capture: false })
  })
  await page.addScriptTag({ content: bundle })
  await page.clock.pauseAt(new Date('2026-01-01T00:00:10Z'))
  await page.clock.runFor(160)
  await page.evaluate(() => new Promise(resolve => {
    const observer = new ResizeObserver(() => { observer.disconnect(); resolve() })
    observer.observe(document.querySelector('[data-chat-flow]'))
  }))
  await page.clock.runFor(32)
  await page.evaluate(() => {
    const rail = document.querySelector('.smcp-unified')
    const parent = rail.offsetParent.getBoundingClientRect()
    window.__railGeom = {
      left: parent.left + parseFloat(rail.style.left),
      top: parent.top + parseFloat(rail.style.top),
    }
    window.pointerGeometryReads = 0
    for (const bar of document.querySelectorAll('.smcp-bar')) {
      const rect = bar.getBoundingClientRect.bind(bar)
      bar.getBoundingClientRect = () => {
        window.pointerGeometryReads++
        return rect()
      }
    }
  })
  return { page, errors }
}

const barCoords = async (page, slotIndex, xOffset) => page.evaluate(({ slotIndex, xOffset }) => {
  const bars = [...document.querySelectorAll('.smcp-bar')]
    .map(el => ({ top: parseFloat(el.style.top), height: parseFloat(el.style.height), key: el.dataset.key }))
    .sort((a, b) => a.top - b.top)
  const slot = bars[slotIndex]
  return {
    x: window.__railGeom.left + xOffset,
    y: window.__railGeom.top + slot.top + slot.height / 2,
    key: slot.key,
  }
}, { slotIndex, xOffset })

try {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const { page, errors } = await setupPage(reducedMotion)
    try {
      const s0 = await snapshot(page)
      assert.ok(s0.bars.length >= 20, `expected >= 20 visible bars, got ${s0.bars.length}`)
      const midIndex = Math.floor(s0.bars.length / 2)

      // 1. Stationary hover at x=2px then x=32px -> wheel scrolls continuously without losing selection/wave/tooltip/click.
      const enterPos = await barCoords(page, midIndex, 2)
      await page.mouse.move(enterPos.x, enterPos.y)
      await page.clock.runFor(160)
      const hoverPos = await barCoords(page, midIndex, 32)
      await page.mouse.move(hoverPos.x, hoverPos.y)
      await page.clock.runFor(32)
      const sHover = await snapshot(page)
      assert.equal(sHover.selected, enterPos.key)
      assert.equal(sHover.visible, true)
      assert.ok(Math.abs(sHover.bars[midIndex].width - 48) < 0.05)

      // Scroll up 2 discrete notches (-100 each -> -6 slots total), resetting reads before measuring wheel frames.
      await page.evaluate(() => { window.pointerGeometryReads = 0 })
      await page.mouse.wheel(0, -100)
      await page.clock.runFor(16)
      const sW1 = await snapshot(page)
      assert.equal(sW1.reads, 0, 'wheel frame must not trigger bar getBoundingClientRect')
      assert.equal(sW1.selected, sW1.bars[midIndex].key)
      assert.notEqual(sW1.selected, sHover.selected)
      assert.ok(Math.abs(sW1.bars[midIndex].width - 48) < 0.05)
      assert.equal(sW1.visible, true)
      assert.notEqual(sW1.preview, sHover.preview)
      assert.equal(sW1.described, sW1.selectedId)

      // Click stationary cursor at x=32px without any intermediate mouse.move!
      const clicksBefore = sW1.clicks.length
      await page.mouse.click(hoverPos.x, hoverPos.y)
      await page.clock.runFor(32)
      const sClicked = await snapshot(page)
      assert.equal(sClicked.clicks.length, clicksBefore + 1, 'stationary post-wheel click at x=32px must navigate')
      assert.equal(sClicked.clicks.at(-1), sW1.selectedTurn)

      // 2. Sub-pixel trackpad deltas & direction reversal while keeping pointer stationary at x=32px.
      await page.mouse.move(hoverPos.x, hoverPos.y)
      await page.clock.runFor(32)
      const sBeforeMicro = await snapshot(page)
      await page.mouse.wheel(0, -12)
      await page.clock.runFor(16)
      const sMicro1 = await snapshot(page)
      assert.equal(sMicro1.bars[0].key, sBeforeMicro.bars[0].key, 'sub-slot delta stays on same window')
      assert.equal(sMicro1.selected, sBeforeMicro.selected, 'sub-slot delta preserves active selection')
      await page.mouse.wheel(0, -24) // -12 + -24 = -36 -> -108 units -> 1 slot step
      await page.clock.runFor(16)
      const sMicro2 = await snapshot(page)
      assert.notEqual(sMicro2.bars[0].key, sBeforeMicro.bars[0].key, 'accumulated trackpad deltas cross 1-slot threshold')
      assert.equal(sMicro2.selected, sMicro2.bars[midIndex].key)
      assert.ok(Math.abs(sMicro2.bars[midIndex].width - 48) < 0.05)

      // Opposing reversal wipes stale remainder instead of subtracting softly into old direction.
      await page.mouse.wheel(0, 10)
      await page.clock.runFor(16)
      const sRev = await snapshot(page)
      assert.equal(sRev.bars[0].key, sMicro2.bars[0].key)

      // 3. CDP devtools.timeline trace over a 30-event continuous wheel burst at x=32px.
      const client = await page.context().newCDPSession(page)
      const traceEvents = []
      client.on('Tracing.dataCollected', ({ value }) => traceEvents.push(...value))
      await client.send('Tracing.start', { categories: 'devtools.timeline' })
      await page.evaluate(() => { window.pointerGeometryReads = 0 })
      const perfBeforeBurst = (await snapshot(page)).perf
      for (let i = 0; i < 30; i++) {
        await page.mouse.wheel(0, -100)
        await page.clock.runFor(16)
      }
      const sAfterBurst = await snapshot(page)
      const traceDone = new Promise(resolve => client.once('Tracing.tracingComplete', resolve))
      await client.send('Tracing.end')
      await traceDone
      await client.detach()

      const layoutEvents = traceEvents.filter(e => e.name === 'Layout')
      assert.equal(sAfterBurst.reads, 0, '30-event wheel burst at x=32px has 0 pointerGeometryReads')
      assert.equal(sAfterBurst.perf.nodeRebuilds, perfBeforeBurst.nodeRebuilds, 'wheel burst avoids nodeRebuilds')
      assert.equal(sAfterBurst.perf.railProjections, perfBeforeBurst.railProjections, 'wheel burst reuses railProjections cleanly')
      // Verify zero Forced Synchronous Layouts and zero broad non-contained layouts during the burst.
      const forcedLayouts = layoutEvents.filter(e => Boolean(e.args?.beginData?.stackTrace))
      assert.equal(forcedLayouts.length, 0, `unexpected Forced Synchronous Layout events during wheel burst: ${JSON.stringify(forcedLayouts.slice(0, 3))}`)
      const nonContainedLayouts = layoutEvents.filter(e => (e.args?.beginData?.dirtyObjects ?? 0) > 20)
      assert.equal(nonContainedLayouts.length, 0, `unexpected broad Layout events during wheel burst: ${JSON.stringify(layoutEvents.slice(0, 3))}`)

      // 4. Top & bottom boundary idempotency + defaultPrevented=true.
      const topEnter = await barCoords(page, 0, 2)
      await page.mouse.move(topEnter.x, topEnter.y)
      await page.clock.runFor(160)
      const topPos = await barCoords(page, 0, 32)
      await page.mouse.move(topPos.x, topPos.y)
      await page.clock.runFor(32)
      const sAtTop = await snapshot(page)
      assert.equal(sAtTop.bars[0].key, 'turn:1')
      assert.equal(sAtTop.selected, 'turn:1')
      const wheelCountBefore = await page.evaluate(() => window.__wheelEvents.length)
      await page.mouse.wheel(0, -100)
      await page.clock.runFor(16)
      const sTopBound = await snapshot(page)
      const topWheelEvt = await page.evaluate(n => window.__wheelEvents.slice(n), wheelCountBefore)
      assert.equal(topWheelEvt.at(-1)?.defaultPrevented, true, 'top boundary wheel still prevents outer scroll')
      assert.equal(sTopBound.selected, 'turn:1', 'top boundary preserves hover selection')
      assert.ok(Math.abs(sTopBound.bars[0].width - 48) < 0.05)

      // Also scroll all the way to the bottom boundary and verify downward clamp idempotency.
      for (let i = 0; i < 40; i++) {
        await page.mouse.wheel(0, 100)
        await page.clock.runFor(16)
      }
      const lastIndex = s0.bars.length - 1
      const botEnter = await barCoords(page, lastIndex, 2)
      await page.mouse.move(botEnter.x, botEnter.y)
      await page.clock.runFor(160)
      const botPos = await barCoords(page, lastIndex, 32)
      await page.mouse.move(botPos.x, botPos.y)
      await page.clock.runFor(32)
      const sAtBot = await snapshot(page)
      assert.equal(sAtBot.selected, sAtBot.bars[lastIndex].key)
      const botWheelBefore = await page.evaluate(() => window.__wheelEvents.length)
      await page.mouse.wheel(0, 100)
      await page.clock.runFor(16)
      const sBotBound = await snapshot(page)
      const botWheelEvt = await page.evaluate(n => window.__wheelEvents.slice(n), botWheelBefore)
      assert.equal(botWheelEvt.at(-1)?.defaultPrevented, true, 'bottom boundary wheel still prevents outer scroll')
      assert.equal(sBotBound.selected, sAtBot.selected, 'bottom boundary preserves hover selection')
      assert.ok(Math.abs(sBotBound.bars[lastIndex].width - 48) < 0.05)

      // 5. Blank margin (x=52px) & pointerleave & Escape isolation.
      const blankPos = await barCoords(page, midIndex, 52)
      await page.mouse.move(blankPos.x, blankPos.y)
      await page.clock.runFor(32)
      let sBlank = await snapshot(page)
      assert.equal(sBlank.selected, null)
      assert.equal(sBlank.visible, false)
      await page.mouse.wheel(0, 100)
      await page.clock.runFor(16)
      sBlank = await snapshot(page)
      assert.equal(sBlank.selected, null, 'wheel in blank margin never activates hover')
      assert.equal(sBlank.visible, false)

      // Hover at x=30px via entry then Escape -> lease must not survive Escape.
      const e2 = await barCoords(page, midIndex, 2)
      await page.mouse.move(e2.x, e2.y)
      await page.clock.runFor(160)
      const h30 = await barCoords(page, midIndex, 30)
      await page.mouse.move(h30.x, h30.y)
      await page.clock.runFor(32)
      assert.notEqual((await snapshot(page)).selected, null)
      await page.keyboard.press('Escape')
      await page.clock.runFor(32)
      assert.equal((await snapshot(page)).selected, null)
      await page.mouse.wheel(0, 100)
      await page.clock.runFor(16)
      assert.equal((await snapshot(page)).selected, null, 'wheel after Escape at x=30px does not recapture lease')

      // pointerleave resets browse window & selection cleanly.
      await page.mouse.move(e2.x, e2.y)
      await page.clock.runFor(160)
      await page.mouse.move(e2.x - 120, e2.y)
      await page.clock.runFor(32)
      const sLeft = await snapshot(page)
      assert.equal(sLeft.selected, null)
      assert.equal(sLeft.visible, false)

      assert.deepEqual(errors, [])
      const entry = {
        reducedMotion,
        burstLayoutEvents: layoutEvents.length,
        forcedLayouts: forcedLayouts.length,
        burstBroadLayouts: nonContainedLayouts.length,
        burstFrames: sAfterBurst.perf.renders - perfBeforeBurst.renders,
        selectedAfterTopClamp: sTopBound.selected,
      }
      results.push(entry)
      console.log(`ok ${results.length} - ${JSON.stringify(entry)}`)
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}

await writeFile('test-results/wheel-browser.json', JSON.stringify({ passed: results.length, results }, null, 2))
console.log(`${results.length} Chromium wheel continuity scenarios passed`)
