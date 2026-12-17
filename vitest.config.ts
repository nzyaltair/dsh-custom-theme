/**
 * Standalone Vitest configuration for dsh-custom-theme.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

const inlineWebpPlugin = {
  name: 'vitest-inline-webp',
  enforce: 'pre' as const,
  load(id: string) {
    const cleanId = id.split('?', 1)[0] ?? id
    if (!cleanId.endsWith('.webp')) return null
    const bytes = readFileSync(cleanId)
    return `export const mimeType = "image/webp";\nexport const base64 = ${JSON.stringify(bytes.toString('base64'))};\n`
  },
}

export default defineConfig({
  plugins: [inlineWebpPlugin],
  resolve: {
    alias: {
      '@deepseek-ai/dsh-client-runtime/client': fileURLToPath(new URL('./tests/stubs/runtime.ts', import.meta.url)),
      '@deepseek-ai/dsh-client-store': fileURLToPath(new URL('./tests/stubs/runtime.ts', import.meta.url)),
      '@deepseek-ai/dsh-client-web-react': fileURLToPath(new URL('./tests/stubs/web-react.ts', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.spec.{ts,tsx}'],
    exclude: [...configDefaults.exclude, 'tests/browser/**'],
    environment: 'node',
  },
})
