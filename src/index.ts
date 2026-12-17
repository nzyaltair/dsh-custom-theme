/**
 * Host entry for `dsh-custom-theme`.
 *
 * Deliberately lightweight with zero runtime host dependencies: all theme
 * studio state, IndexedDB media hosting, token overrides, and scheduled
 * rotation live in the browser client half (`./client`).
 */
import type { Context } from '@deepseek-ai/cordis'

export * from './theme-schema.ts'

/** No host-side work required; everything runs in the WebUI client half. */
export function apply(_ctx: Context): void {}
