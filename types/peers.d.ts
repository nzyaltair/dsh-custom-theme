/**
 * Minimal ambient type declarations for optional host-provided `@deepseek-ai/*` peers.
 * Kept strictly in sync with what `dsh-custom-theme` actually consumes.
 */

declare module '@deepseek-ai/dsh-invariants' {
  export type InvariantInstaller = () => void

  export interface InvariantsService {
    register(packageName: string, installer: InvariantInstaller): () => void
  }
}

declare module '@deepseek-ai/cordis' {
  export interface Context {
    invariants: {
      register(packageName: string, installer: () => void): () => void
    }
    [key: string]: unknown
  }
}

declare module '@deepseek-ai/dsh-client-runtime/client' {
  export interface ThemeDefinitionSnapshot {
    id: string
    colorScheme: 'light' | 'dark'
  }

  export interface ThemeSnapshot {
    preference: string
    active: ThemeDefinitionSnapshot
    revision: number
  }

  export interface ClientContext {
    effect(fn: () => void | (() => void), reason?: string): () => void
    locale: {
      register(namespace: string, dictionaries: Record<string, unknown>): () => void
      bind(namespace: string): (key: string, params?: Record<string, string | number>) => string
    }
    theme: {
      getTheme?(): ThemeSnapshot
      setTheme?(id: string): void
      overrideTokens(
        source: string,
        tokens: Record<string, { light: string; dark: string }>,
      ): (() => void) | undefined
    }
    slots: {
      inject(name: string, factory: () => unknown): () => void
      register(spec: unknown, component?: unknown): () => void
    }
    [key: string]: unknown
  }

  export type EngineStoreHandle<S, A extends Record<string, (...args: any[]) => any>> = {
    create(): {
      state: S
      actions: {
        [K in keyof A]: A[K] extends (draft: S, ...rest: infer R) => infer Ret
          ? (...rest: R) => Ret
          : never
      }
      getSnapshot(): S
      setState(partial: Partial<S>): void
      subscribe(listener: () => void): () => void
    }
  }

  export function defineStore<S, A extends Record<string, (draft: S, ...rest: any[]) => any>>(spec: {
    init: () => S
    actions: A
  }): EngineStoreHandle<S, A>

  export function createSnapshotStore<S>(initial: S): {
    getSnapshot(): S
    setState(partial: Partial<S>): void
    subscribe(listener: () => void): () => void
  }
}

declare module '@deepseek-ai/dsh-client-store' {
  export function defineStore<S, A extends Record<string, (draft: S, ...rest: any[]) => any>>(spec: {
    init: () => S
    actions: A
  }): import('@deepseek-ai/dsh-client-runtime/client').EngineStoreHandle<S, A>
}

declare module '@deepseek-ai/dsh-client-web-react' {
  export function bindSnapshotSelector<S>(store: {
    getSnapshot(): S
    subscribe(listener: () => void): () => void
  }): <R>(selector: (state: S) => R) => R
}

declare module '@deepseek-ai/dsh-client-ui-theme/client' {
  export type ThemeTokenOverrides = Record<string, { light: string; dark: string }>
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  export interface PropsLocale<K extends string> {
    t: (key: K | string, params?: Record<string, string | number>) => string
  }

  export interface PropsStore<T> {
    useStore: <R>(selector: (state: T extends { create(): { state: infer S } } ? S : never) => R) => R
  }

  export type PropsRuntime<S extends string> = Record<string, unknown>

  export type BoundActions<S> = S extends { create(): { actions: infer A } } ? A : never

  export interface LocaleNamespaceMap {}
}

declare module '@deepseek-ai/dsh-client-locale/client' {
  export {}
}
