/**
 * Opt-in jsdom benchmark for repeated ThemeApplier.apply() calls.
 *
 * Kept outside the regular assertions so timing never gates normal test runs.
 * Set DSH_THEME_BENCH=1 to enable it. Iteration and warmup counts can be
 * overridden with DSH_THEME_BENCH_ITERS / DSH_THEME_BENCH_WARMUP.
 */
import { vi } from 'vitest'

export interface ApplierBenchmarkOptions {
  iterations?: number
  warmup?: number
}

export interface ApplierBenchmarkScenario {
  name: string
  /** Applies one pre-built snapshot; must not include snapshot construction in the timed section. */
  apply: (frame: number) => void
  /** Optional running count of host token override calls. */
  hostOverrideCalls?: () => number
}

export interface ApplierBenchmarkCounts {
  attrRead: number
  attrWrite: number
  attrRemove: number
  attrHas: number
  styleRead: number
  styleWrite: number
  styleRemove: number
  domQuery: number
  rectRead: number
  computedStyleRead: number
  hostOverrideCalls: number
}

export interface ApplierBenchmarkResult {
  name: string
  iterations: number
  warmup: number
  medianMs: number
  p95Ms: number
  counts: ApplierBenchmarkCounts
  perApply: ApplierBenchmarkCounts
}

interface ProcessLike {
  env?: Record<string, string | undefined>
}

function environment(): Record<string, string | undefined> {
  return (globalThis as { process?: ProcessLike }).process?.env ?? {}
}

function positiveInt(raw: string | undefined, fallback: number, allowZero = false): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return fallback
  const minimum = allowZero ? 0 : 1
  return Math.max(minimum, parsed)
}

export function applierBenchmarkEnabled(): boolean {
  return environment().DSH_THEME_BENCH === '1'
}

export function readApplierBenchmarkOptions(): Required<ApplierBenchmarkOptions> {
  const env = environment()
  return {
    iterations: positiveInt(env.DSH_THEME_BENCH_ITERS, 240),
    warmup: positiveInt(env.DSH_THEME_BENCH_WARMUP, 60, true),
  }
}

function round(value: number, decimals: number): number {
  return Number(value.toFixed(decimals))
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index] ?? 0
}

function measureCounts(
  scenario: ApplierBenchmarkScenario,
  iterations: number,
): ApplierBenchmarkCounts {
  const attrReadElement = vi.spyOn(Element.prototype, 'getAttribute')
  const attrWriteElement = vi.spyOn(Element.prototype, 'setAttribute')
  const attrRemoveElement = vi.spyOn(Element.prototype, 'removeAttribute')
  const attrHasElement = vi.spyOn(Element.prototype, 'hasAttribute')
  const styleReadValue = vi.spyOn(CSSStyleDeclaration.prototype, 'getPropertyValue')
  const styleReadPriority = vi.spyOn(CSSStyleDeclaration.prototype, 'getPropertyPriority')
  const styleWrite = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty')
  const styleRemove = vi.spyOn(CSSStyleDeclaration.prototype, 'removeProperty')
  const documentQuery = vi.spyOn(Document.prototype, 'querySelector')
  const documentQueryAll = vi.spyOn(Document.prototype, 'querySelectorAll')
  const documentGetById = vi.spyOn(Document.prototype, 'getElementById')
  const elementQuery = vi.spyOn(Element.prototype, 'querySelector')
  const elementQueryAll = vi.spyOn(Element.prototype, 'querySelectorAll')
  const rectRead = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  const computedStyleRead = vi.spyOn(window, 'getComputedStyle')
  const hostBefore = scenario.hostOverrideCalls?.() ?? 0
  let counts: ApplierBenchmarkCounts | undefined
  try {
    for (let frame = 0; frame < iterations; frame += 1) scenario.apply(frame)
    const hostAfter = scenario.hostOverrideCalls?.() ?? 0
    counts = {
      attrRead: attrReadElement.mock.calls.length,
      attrWrite: attrWriteElement.mock.calls.length,
      attrRemove: attrRemoveElement.mock.calls.length,
      attrHas: attrHasElement.mock.calls.length,
      styleRead: styleReadValue.mock.calls.length + styleReadPriority.mock.calls.length,
      styleWrite: styleWrite.mock.calls.length,
      styleRemove: styleRemove.mock.calls.length,
      domQuery: documentQuery.mock.calls.length
        + documentQueryAll.mock.calls.length
        + documentGetById.mock.calls.length
        + elementQuery.mock.calls.length
        + elementQueryAll.mock.calls.length,
      rectRead: rectRead.mock.calls.length,
      computedStyleRead: computedStyleRead.mock.calls.length,
      hostOverrideCalls: hostAfter - hostBefore,
    }
  } finally {
    attrReadElement.mockRestore()
    attrWriteElement.mockRestore()
    attrRemoveElement.mockRestore()
    attrHasElement.mockRestore()
    styleReadValue.mockRestore()
    styleReadPriority.mockRestore()
    styleWrite.mockRestore()
    styleRemove.mockRestore()
    documentQuery.mockRestore()
    documentQueryAll.mockRestore()
    documentGetById.mockRestore()
    elementQuery.mockRestore()
    elementQueryAll.mockRestore()
    rectRead.mockRestore()
    computedStyleRead.mockRestore()
  }
  return counts!
}

export function runApplierBenchmark(
  scenarios: readonly ApplierBenchmarkScenario[],
  options: ApplierBenchmarkOptions = {},
): ApplierBenchmarkResult[] {
  const iterations = Math.max(1, Math.floor(options.iterations ?? 240))
  const warmup = Math.max(0, Math.floor(options.warmup ?? 60))
  return scenarios.map((scenario) => {
    for (let frame = 0; frame < warmup; frame += 1) scenario.apply(frame)

    const samples: number[] = []
    for (let frame = 0; frame < iterations; frame += 1) {
      const start = performance.now()
      scenario.apply(frame)
      samples.push(performance.now() - start)
    }
    const sorted = [...samples].sort((a, b) => a - b)

    // Counts come from a separate pass so the timing pass runs without spy overhead.
    const counts = measureCounts(scenario, iterations)
    const perApply = Object.fromEntries(
      Object.entries(counts).map(([key, value]) => [key, round(value / iterations, 2)]),
    ) as unknown as ApplierBenchmarkCounts

    return {
      name: scenario.name,
      iterations,
      warmup,
      medianMs: round(percentile(sorted, 0.5), 4),
      p95Ms: round(percentile(sorted, 0.95), 4),
      counts,
      perApply,
    }
  })
}
