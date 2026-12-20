/**
 * Scheduled theme rotation: pure pool pickers plus a thin timer scheduler.
 *
 * Pure TypeScript (no DOM, no storage). The caller owns the workspace state:
 * the scheduler only computes which profile comes next and, when a timer
 * fires, reports that id through `onRotate`; committing the switch (updating
 * `activeProfileId` / `rotation.lastSwitchedAt`) and re-arming via `sync`
 * stays with the store.
 */
import type { RotationOrder, ThemeProfile, ThemeWorkspaceState } from '../theme-schema.ts'

/** Minimum delay for overdue timers so a stale `lastSwitchedAt` never spins. */
export const MIN_RESCHEDULE_MS = 5_000

/** Eligible rotation pool: every profile flagged `inRotation`, in library order. */
function rotationPool(profiles: readonly ThemeProfile[]): ThemeProfile[] {
  return profiles.filter((profile) => profile.inRotation)
}

/**
 * Pick the next profile id for scheduled rotation.
 *
 * - `sequential`: the eligible profile after `currentId` in library order,
 *   wrapping around; an unknown `currentId` starts at the first eligible entry.
 * - `random`: uniform among eligible profiles excluding `currentId` (when the
 *   pool has two or more entries) so the same theme never repeats back to back.
 * - Empty pool: `null`. Single eligible profile: that profile's id.
 *
 * @param profiles - all profiles in the library.
 * @param currentId - currently active profile id, or `null`.
 * @param order - rotation ordering strategy.
 * @param rng - random source in `[0, 1)`, injectable for deterministic tests.
 */
export function pickNextProfileId(
  profiles: readonly ThemeProfile[],
  currentId: string | null,
  order: RotationOrder,
  rng: () => number = Math.random,
): string | null {
  const pool = rotationPool(profiles)
  if (pool.length === 0) return null
  if (pool.length === 1) return pool[0]!.id

  if (order === 'random') {
    const candidates = pool.filter((profile) => profile.id !== currentId)
    const list = candidates.length > 0 ? candidates : pool
    const raw = Math.floor(rng() * list.length)
    const index = Math.min(list.length - 1, Math.max(0, raw))
    return list[index]!.id
  }

  const currentIndex = currentId === null ? -1 : pool.findIndex((profile) => profile.id === currentId)
  if (currentIndex === -1) return pool[0]!.id
  return pool[(currentIndex + 1) % pool.length]!.id
}

/**
 * Pick the previous profile id in library order among eligible profiles,
 * wrapping around. An unknown `currentId` starts at the last eligible entry.
 */
export function pickPrevProfileId(profiles: readonly ThemeProfile[], currentId: string | null): string | null {
  const pool = rotationPool(profiles)
  if (pool.length === 0) return null
  if (pool.length === 1) return pool[0]!.id
  const currentIndex = currentId === null ? -1 : pool.findIndex((profile) => profile.id === currentId)
  if (currentIndex === -1) return pool[pool.length - 1]!.id
  return pool[(currentIndex - 1 + pool.length) % pool.length]!.id
}

/**
 * Timer around `pickNextProfileId`. `sync` (re)arms a single timeout based on
 * the remaining time until `lastSwitchedAt + intervalMinutes`; when it fires
 * the scheduler reports the next id and reschedules itself for another full
 * interval unless the caller re-arms with a fresh `sync` first.
 */
export class RotationScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private generation = 0
  private signature: string | null = null

  constructor(private readonly onRotate: (nextProfileId: string) => void) {}

  /**
   * Recompute the timer from the latest workspace state. Disabled rotation or
   * fewer than two eligible profiles leaves no timer armed. Overdue timers are
   * clamped to `MIN_RESCHEDULE_MS` instead of firing synchronously.
   */
  sync(state: ThemeWorkspaceState): void {
    const { rotation, profiles } = state
    const pool = rotationPool(profiles)
    if (!rotation.enabled || pool.length < 2) {
      this.clearTimer()
      this.signature = null
      return
    }

    // The fallback rotation lease renews every five seconds and unrelated
    // commits also call sync(). Re-arming an identical state would push an
    // overdue timer out by MIN_RESCHEDULE_MS again and again, so only rebuild
    // the timer when something that affects the next switch actually changed.
    const signature = JSON.stringify([
      rotation.intervalMinutes,
      rotation.order,
      rotation.lastSwitchedAt,
      state.activeProfileId,
      pool.map((profile) => profile.id),
    ])
    if (this.timer !== undefined && this.signature === signature) return

    this.clearTimer()
    this.signature = signature

    const intervalMs = rotation.intervalMinutes * 60_000
    const last = rotation.lastSwitchedAt
    const elapsed = last > 0 ? Math.max(0, Date.now() - last) : 0
    const delay = Math.max(MIN_RESCHEDULE_MS, intervalMs - elapsed)
    this.arm(state, delay)
  }

  /**
   * Compute the id a manual next/previous action should activate without
   * invoking the callback or mutating state; the caller commits the result.
   */
  rotateNow(state: ThemeWorkspaceState, direction: 'next' | 'prev' = 'next'): string | null {
    if (direction === 'prev') return pickPrevProfileId(state.profiles, state.activeProfileId)
    return pickNextProfileId(state.profiles, state.activeProfileId, state.rotation.order)
  }

  /** Clear the pending timer and ignore any in-flight callback reschedule. */
  dispose(): void {
    this.clearTimer()
    this.signature = null
  }

  private arm(state: ThemeWorkspaceState, delay: number): void {
    const generation = this.generation
    this.timer = setTimeout(() => {
      this.timer = undefined
      const next = pickNextProfileId(state.profiles, state.activeProfileId, state.rotation.order)
      if (next !== null) this.onRotate(next)
      // The callback may have committed a new state and called sync(), which
      // bumps the generation and arms its own timer. Only self-reschedule when
      // nobody re-armed during the callback.
      if (generation === this.generation && state.rotation.enabled && rotationPool(state.profiles).length >= 2) {
        this.arm(state, state.rotation.intervalMinutes * 60_000)
      }
    }, delay)
  }

  private clearTimer(): void {
    this.generation += 1
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}
