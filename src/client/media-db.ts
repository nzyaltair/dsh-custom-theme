/**
 * IndexedDB-backed Blob storage for `dsh-custom-theme`.
 *
 * Large media assets (up to 200 MB) never touch localStorage. They live in
 * the `dsh-custom-theme-assets` database under the out-of-line-keyed `blobs`
 * object store. Every operation opens a short-lived connection and closes it
 * once the transaction settles, so no connection leaks or blocks upgrades.
 */
import { getBuiltinWallpaperBlob, isBuiltinWallpaperKey } from './default-wallpaper.ts'

export const MEDIA_DB_NAME = 'dsh-custom-theme-assets'
export const MEDIA_DB_VERSION = 1
export const BLOB_STORE = 'blobs'

/** Generate a collision-resistant key for one stored media blob. */
export function newBlobKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `media-${crypto.randomUUID()}`
  }
  const random = Math.random().toString(36).slice(2, 10)
  return `media-${Date.now().toString(36)}-${random}`
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openMediaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB is not available in this environment.'))
      return
    }
    const request = indexedDB.open(MEDIA_DB_NAME, MEDIA_DB_VERSION)
    let settled = false
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE)
      }
    }
    request.onsuccess = () => {
      const db = request.result
      if (settled) {
        db.close()
        return
      }
      settled = true
      // Another tab upgrading the schema must not be blocked by this handle.
      db.onversionchange = () => {
        db.close()
      }
      resolve(db)
    }
    request.onerror = () => {
      if (settled) return
      settled = true
      reject(request.error ?? new Error('Failed to open the media database.'))
    }
    request.onblocked = () => {
      if (settled) return
      settled = true
      reject(new Error('Media database upgrade is blocked by another open tab.'))
    }
  })
}

/** Store `blob` and resolve with its key only after the transaction commits. */
export async function putBlob(blob: Blob, key?: string): Promise<string> {
  const actualKey = key === undefined || key === '' ? newBlobKey() : key
  const db = await openMediaDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Failed to store media blob.'))
      tx.onabort = () => reject(tx.error ?? new Error('Storing media blob was aborted.'))
      tx.objectStore(BLOB_STORE).put(blob, actualKey)
    })
    return actualKey
  } finally {
    db.close()
  }
}

/** Read one blob; returns `null` for an empty or missing key. */
export async function getBlob(key: string): Promise<Blob | null> {
  if (key === '') return null
  if (hasIndexedDb()) {
    let db: IDBDatabase | null = null
    try {
      db = await openMediaDb()
      const value = await new Promise<unknown>((resolve, reject) => {
        const tx = db!.transaction(BLOB_STORE, 'readonly')
        const request = tx.objectStore(BLOB_STORE).get(key)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('Failed to read media blob.'))
        tx.onabort = () => reject(tx.error ?? new Error('Reading media blob was aborted.'))
      })
      if (value instanceof Blob) return value
      if (value !== null && typeof value === 'object' && 'arrayBuffer' in value) {
        return value as Blob
      }
    } catch {
      // Fall through to built-in asset resolution when applicable.
    } finally {
      db?.close()
    }
  }
  if (isBuiltinWallpaperKey(key)) {
    const blob = getBuiltinWallpaperBlob(key)
    if (blob !== null) {
      if (hasIndexedDb()) {
        void putBlob(blob, key).catch(() => {
          // Best-effort cache into IndexedDB; returning the in-memory Blob still renders cleanly.
        })
      }
      return blob
    }
  }
  return null
}

/** Delete one blob; an empty key is a no-op. */
export async function deleteBlob(key: string): Promise<void> {
  if (key === '') return
  await deleteBlobs([key])
}

/** Delete several blobs in a single readwrite transaction; empty input is a no-op. */
export async function deleteBlobs(keys: readonly string[]): Promise<void> {
  const uniqueKeys = [...new Set(keys.filter((key) => key !== ''))]
  if (uniqueKeys.length === 0 || !hasIndexedDb()) return
  const db = await openMediaDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete media blobs.'))
      tx.onabort = () => reject(tx.error ?? new Error('Deleting media blobs was aborted.'))
      const store = tx.objectStore(BLOB_STORE)
      for (const key of uniqueKeys) {
        store.delete(key)
      }
    })
  } finally {
    db.close()
  }
}

/** List every stored blob key; returns `[]` when the database is unavailable. */
export async function listBlobKeys(): Promise<string[]> {
  if (!hasIndexedDb()) return []
  let db: IDBDatabase
  try {
    db = await openMediaDb()
  } catch {
    return []
  }
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readonly')
      const request = tx.objectStore(BLOB_STORE).getAllKeys()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('Failed to list media blobs.'))
      tx.onabort = () => reject(tx.error ?? new Error('Listing media blobs was aborted.'))
    })
    return keys.map((key) => String(key))
  } catch {
    return []
  } finally {
    db.close()
  }
}

/**
 * Delete every stored blob whose key is not in `activeKeys`.
 * Runs in one readwrite transaction and returns the number of deleted entries.
 */
export async function pruneUnusedBlobs(activeKeys: Set<string>): Promise<number> {
  if (!hasIndexedDb()) return 0
  const db = await openMediaDb()
  try {
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite')
      const store = tx.objectStore(BLOB_STORE)
      let deleted = 0
      const request = store.getAllKeys()
      request.onsuccess = () => {
        for (const rawKey of request.result) {
          if (typeof rawKey === 'string' && activeKeys.has(rawKey)) continue
          store.delete(rawKey)
          deleted += 1
        }
      }
      tx.oncomplete = () => resolve(deleted)
      tx.onerror = () => reject(tx.error ?? new Error('Failed to prune media blobs.'))
      tx.onabort = () => reject(tx.error ?? new Error('Pruning media blobs was aborted.'))
    })
  } finally {
    db.close()
  }
}
