/**
 * Standalone build config for dsh-custom-theme.
 * Emits the node half (lib/index.js + lib/invariant.js) as ESM and the browser
 * half (lib/client.js) wrapped in the `window.__ModuleLoader__.load` factory
 * closure with lightningcss-inlined CSS Modules.
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, relative, resolve as resolvePath, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UserConfig } from 'tsdown'
import { transform } from 'lightningcss'

/** Host shell module table externals. */
const PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-web-react',
] as const

/** Snapshot-store engine provided by the host. */
const RUNTIME_STORE_EXEMPTION = '@deepseek-ai/dsh-client-store'

/** Vendored framework libraries allowed to inline if ever used. */
const VENDORED_LIBRARY = /^@deepseek-ai\/(cosmokit|schemastery)(\/|$)/

/** Wire/type layers allowed to inline if ever used. */
const INLINE_SAFE = /^@deepseek-ai\/dsh-(host-apiproxy|session|llm|tools|brand)(\/|$)/

/** Externals resolved from the host module loader table. */
const CLIENT_EXTERNALS: readonly string[] = [...PLATFORM_MODULES, RUNTIME_STORE_EXEMPTION]

export const PACKAGE_ID = '@nzyaltair/dsh-custom-theme'

const CSS_VIRTUAL_PREFIX = '\0dsh-css:'
const CSS_VIRTUAL_SUFFIX = '.mjs'
const ASSET_VIRTUAL_PREFIX = '\0dsh-asset:'
const ASSET_VIRTUAL_SUFFIX = '.mjs'

const REPOSITORY_ROOT = fileURLToPath(new URL('.', import.meta.url))

function browserSourcePath(source: string, sourcemapPath: string): string {
  if (!source.startsWith('.')) return source
  const physicalSource = resolvePath(dirname(sourcemapPath), source)
  const repositoryPath = relative(REPOSITORY_ROOT, physicalSource).split(sep).join('/')
  return repositoryPath.startsWith('packages/') ? `../../../${repositoryPath}` : source
}

/** Reject any unauthorized @deepseek-ai value import at build time. */
const purityGate = {
  name: 'dsh-client-bundle-purity',
  resolveId(source: string) {
    if (!source.startsWith('@deepseek-ai/')) return null
    if (CLIENT_EXTERNALS.includes(source)) return null
    if (VENDORED_LIBRARY.test(source)) return null
    if (INLINE_SAFE.test(source)) return null
    throw new Error(
      `client bundle purity: "${source}" is not an allowed external — `
      + 'use Cordis services via ctx and self-contained React controls instead of importing host UI packages.',
    )
  },
}

/** Inline bundled static WebP artwork as a base64 virtual module (no source map bloat). */
const binaryAssetInline = {
  name: 'dsh-binary-asset-inline',
  resolveId(source: string, importer: string | undefined) {
    if (!source.endsWith('.webp')) return null
    const abs = importer !== undefined ? sourceAssetPath(source, importer) : source
    return ASSET_VIRTUAL_PREFIX + abs + ASSET_VIRTUAL_SUFFIX
  },
  async load(this: { addWatchFile: (id: string) => void }, virtualId: string) {
    if (!virtualId.startsWith(ASSET_VIRTUAL_PREFIX)) return null
    const fileId = virtualId.slice(ASSET_VIRTUAL_PREFIX.length, -ASSET_VIRTUAL_SUFFIX.length)
    this.addWatchFile(fileId)
    const bytes = await readFile(fileId)
    return [
      'export const mimeType = "image/webp";',
      `export const base64 = ${JSON.stringify(bytes.toString('base64'))};`,
    ].join('\n')
  },
}

/** Compile .module.css with lightningcss and inject a loader-owned <style> tag. */
const cssModulesInline = {
  name: 'dsh-css-modules-inline',
  resolveId(source: string, importer: string | undefined) {
    if (!source.endsWith('.module.css')) return null
    const abs = importer !== undefined ? sourceAssetPath(source, importer) : source
    return CSS_VIRTUAL_PREFIX + abs + CSS_VIRTUAL_SUFFIX
  },
  async load(this: { addWatchFile: (id: string) => void }, virtualId: string) {
    if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
    const fileId = virtualId.slice(CSS_VIRTUAL_PREFIX.length, -CSS_VIRTUAL_SUFFIX.length)
    this.addWatchFile(fileId)
    const source = await readFile(fileId)
    const { code, exports: cssExports } = transform({
      filename: fileId,
      code: source,
      cssModules: { pattern: 'dct_[hash]_[local]' },
      minify: true,
    })
    const classMap: Record<string, string> = {}
    for (const [local, exp] of Object.entries(cssExports ?? {})) classMap[local] = exp.name
    return [
      `const css = ${JSON.stringify(code.toString())};`,
      `const tagId = ${JSON.stringify(`${PACKAGE_ID}/${basename(fileId)}`)};`,
      'if (typeof document !== \'undefined\') {',
      '  const existing = document.querySelector(\'style[data-plugin-css=\' + JSON.stringify(tagId) + \']\');',
      '  if (existing !== null) {',
      '    existing.textContent = css;',
      '  } else {',
      '    const tag = document.createElement(\'style\');',
      `    tag.dataset.plugin = ${JSON.stringify(PACKAGE_ID)};`,
      '    tag.dataset.pluginCss = tagId;',
      '    tag.textContent = css;',
      '    document.head.appendChild(tag);',
      '  }',
      '}',
      `export default ${JSON.stringify(classMap)};`,
    ].join('\n')
  },
}

function sourceAssetPath(source: string, importer: string): string {
  const emitted = resolvePath(dirname(importer), source)
  if (existsSync(emitted)) return emitted
  const marker = `${sep}lib${sep}types${sep}`
  const boundary = emitted.indexOf(marker)
  if (boundary < 0) return emitted
  return resolvePath(emitted.slice(0, boundary), 'src', emitted.slice(boundary + marker.length))
}

const nodeConfig: UserConfig = {
  name: PACKAGE_ID,
  entry: { index: 'src/index.ts', invariant: 'src/invariant.ts' },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: true,
  clean: false,
  tsconfig: 'tsconfig.json',
}

const clientConfig: UserConfig = {
  name: `${PACKAGE_ID}/client`,
  entry: { client: 'src/client/index.ts' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'neutral',
  inputOptions: {
    platform: 'browser',
  },
  target: 'es2022',
  dts: false,
  sourcemap: true,
  minify: true,
  clean: false,
  tsconfig: 'tsconfig.json',
  copy: [{ from: 'types/client.d.ts' }],
  deps: {
    neverBundle: [...CLIENT_EXTERNALS],
    alwaysBundle: (id: string) => !CLIENT_EXTERNALS.includes(id),
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
    'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
    'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
  },
  plugins: [purityGate, cssModulesInline, binaryAssetInline],
  outputOptions: {
    entryFileNames: 'client.js',
    sourcemapPathTransform: browserSourcePath,
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
  },
}

export default [nodeConfig, clientConfig]
