import assert from 'node:assert/strict'
import { createWheelBrowse, WHEEL_IDLE_RESET_MS, WHEEL_UNITS_PER_SLOT } from '../src/client/wheel-browse.ts'

// 1. Discrete pixel notches: ±100px = ±3 slots cleanly with zero remainder.
{
  const wheel = createWheelBrowse()
  assert.equal(wheel.consume(100, 0, 12, 100), 3)
  assert.equal(wheel.consume(-100, 0, 12, 120), -3)
  assert.equal(wheel.consume(0, 0, 12, 140), 0)
  assert.equal(wheel.consume(Number.NaN, 0, 12, 160), 0)
  assert.equal(wheel.consume(Number.POSITIVE_INFINITY, 0, 12, 180), 0)
}

// 2. DOM_DELTA_LINE (1) and DOM_DELTA_PAGE (2) normalization, including minimum capacity clamp.
{
  const wheel = createWheelBrowse()
  assert.equal(wheel.consume(1, 1, 12, 100), 1)
  assert.equal(wheel.consume(-2, 1, 12, 120), -2)
  assert.equal(wheel.consume(1, 2, 10, 140), 10)
  assert.equal(wheel.consume(-1, 2, 0, 160), -1)
}

// 3. Sub-pixel trackpad bursts + momentum tail: accumulate until crossing a slot boundary.
{
  const wheel = createWheelBrowse()
  // 12px * 3 = 36 units (< 100): 0 steps; 24px * 3 = 72 units -> total 108 -> 1 step, rem 8.
  assert.equal(wheel.consume(12, 0, 12, 100), 0)
  assert.equal(wheel.consume(24, 0, 12, 116), 1)
  // Another 31px * 3 = 93 units -> total 101 -> 1 step, rem 1.
  assert.equal(wheel.consume(31, 0, 12, 132), 1)
  // Tiny sub-slot momentum tail below 1 slot yields 0 until crossed.
  assert.equal(wheel.consume(10, 0, 12, 148), 0)
  // Exact 100/3 px advances 1 step and clears tiny float dust.
  const exactWheel = createWheelBrowse()
  assert.equal(exactWheel.consume(WHEEL_UNITS_PER_SLOT / 3, 0, 12, 200), 1)
  // Ensure -0 is never returned.
  const negZero = exactWheel.consume(-0, 0, 12, 210)
  assert.equal(Object.is(negZero, -0), false)
}

// 4. Idle timeout (> 180ms) discards leftover remainder instead of carrying stale sub-slot delta.
{
  const wheel = createWheelBrowse()
  assert.equal(wheel.consume(30, 0, 12, 1000), 0) // rem = 90
  // Within 180ms idle window: continues accumulating -> 90 + 15 = 105 -> 1 step.
  assert.equal(wheel.consume(5, 0, 12, 1000 + WHEEL_IDLE_RESET_MS), 1)
  assert.equal(wheel.consume(30, 0, 12, 2000), 0) // rem = 90
  // Past 180ms idle window: remainder wiped -> 5 * 3 = 15 (< 100) -> 0 steps.
  assert.equal(wheel.consume(5, 0, 12, 2000 + WHEEL_IDLE_RESET_MS + 1), 0)
}

// 5. Direction reversal discards opposing remainder immediately.
{
  const wheel = createWheelBrowse()
  assert.equal(wheel.consume(30, 0, 12, 100), 0) // rem = +90
  assert.equal(wheel.consume(-5, 0, 12, 116), 0) // would be +75 without reset; resets to 0 then -15
  assert.equal(wheel.consume(-30, 0, 12, 132), -1) // -15 + -90 = -105 -> -1 step (not -0 or delayed)
}

// 6. Explicit reset() (e.g. boundary clamp) clears accumulated remainder & timestamp.
{
  const wheel = createWheelBrowse()
  assert.equal(wheel.consume(30, 0, 12, 100), 0) // rem = 90
  wheel.reset()
  assert.equal(wheel.consume(10, 0, 12, 116), 0) // rem = 30 (not 120 -> 1 step)
  assert.equal(wheel.consume(24, 0, 12, 132), 1) // 30 + 72 = 102 -> 1 step
}

console.log('wheel-browse contracts passed')
