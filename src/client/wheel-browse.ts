/** Proportional wheel displacement accumulator normalizing discrete notches and high-frequency trackpad input. */
export const WHEEL_UNITS_PER_SLOT = 100
export const WHEEL_IDLE_RESET_MS = 180

export function createWheelBrowse() {
  let remainder = 0
  let lastAt = Number.NEGATIVE_INFINITY

  const consume = (deltaY: number, deltaMode: number, capacity: number, now: number): number => {
    if (!Number.isFinite(deltaY) || deltaY === 0) return 0
    const units = deltaMode === 1
      ? deltaY * WHEEL_UNITS_PER_SLOT
      : deltaMode === 2
        ? deltaY * Math.max(1, capacity) * WHEEL_UNITS_PER_SLOT
        : deltaY * 3
    if (now - lastAt > WHEEL_IDLE_RESET_MS || (remainder !== 0 && Math.sign(units) !== Math.sign(remainder))) {
      remainder = 0
    }
    lastAt = now
    const total = remainder + units
    const steps = Math.trunc(total / WHEEL_UNITS_PER_SLOT)
    const nextRem = total - steps * WHEEL_UNITS_PER_SLOT
    remainder = Math.abs(nextRem) < 1e-9 ? 0 : nextRem
    return steps === 0 ? 0 : steps
  }

  const reset = (): void => {
    remainder = 0
    lastAt = Number.NEGATIVE_INFINITY
  }

  return { consume, reset }
}
