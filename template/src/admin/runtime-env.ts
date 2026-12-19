import {
  createRuntimeConfigStore,
  isProtectedConfigKey,
  type D1DatabaseLike,
} from '../kernel/runtime-config.ts'
import { resolveEffectiveSettingGroups } from './settings-registry.ts'

const EFFECTIVE_ENV_TTL_MS = 20_000
const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

interface SnapshotData {
  readonly values: ReadonlyMap<string, string>
  readonly corruptedKeys: readonly string[]
}

interface SnapshotEntry {
  readonly masterSecret: string
  expiresAt: number
  inflight?: Promise<SnapshotData>
  data?: SnapshotData
}

const snapshotCache = new WeakMap<object, SnapshotEntry>()
const knownProxies = new WeakSet<object>()

function extractD1(candidate: unknown): D1DatabaseLike | null {
  if (candidate && typeof candidate === 'object' && 'prepare' in candidate && 'batch' in candidate) {
    return candidate as D1DatabaseLike
  }
  return null
}

function masterSecretOf(env: Record<string, unknown>): string {
  return typeof env.RUNTIME_CONFIG_MASTER_KEY === 'string' ? env.RUNTIME_CONFIG_MASTER_KEY : ''
}

async function loadSnapshot(rawEnv: Record<string, unknown>, db: D1DatabaseLike): Promise<SnapshotData> {
  const masterSecret = masterSecretOf(rawEnv)
  const now = Date.now()
  const existing = snapshotCache.get(db)
  if (existing && existing.masterSecret === masterSecret) {
    if (existing.data && existing.expiresAt > now) return existing.data
    if (existing.inflight) return existing.inflight
  }

  const inflight = (async () => {
    const store = createRuntimeConfigStore({ db, env: rawEnv, schema: resolveEffectiveSettingGroups() })
    return store.getServerOverrides()
  })()

  snapshotCache.set(db, { masterSecret, expiresAt: Number.POSITIVE_INFINITY, inflight })
  try {
    const data = await inflight
    snapshotCache.set(db, { masterSecret, expiresAt: Date.now() + EFFECTIVE_ENV_TTL_MS, data })
    return data
  } catch (error) {
    const current = snapshotCache.get(db)
    if (current && current.inflight === inflight) snapshotCache.delete(db)
    throw error
  }
}

function createEffectiveEnvProxy<T extends object>(target: T, overrides: ReadonlyMap<string, string>): T {
  const localSets = new Map<string, unknown>()
  const localDeletes = new Set<string>()
  const boundCache = new Map<string, unknown>()

  const isNativeTargetValue = (prop: string): boolean => {
    if (!Reflect.has(target, prop)) return false
    const value = Reflect.get(target, prop, target)
    return value !== null && (typeof value === 'object' || typeof value === 'function')
  }

  const isOverridable = (prop: string): boolean =>
    overrides.has(prop) &&
    !isProtectedConfigKey(prop) &&
    !RESERVED_KEYS.has(prop) &&
    !isNativeTargetValue(prop)

  const readTarget = (prop: string | symbol): unknown => {
    const value = Reflect.get(target, prop, target)
    if (typeof value !== 'function') return value
    if (typeof prop !== 'string') return value.bind(target)
    if (!boundCache.has(prop)) boundCache.set(prop, value.bind(target))
    return boundCache.get(prop)
  }

  const descriptorFor = (value: unknown): PropertyDescriptor => ({
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })

  return new Proxy(target, {
    get(_t, prop) {
      if (typeof prop === 'string') {
        if (localDeletes.has(prop)) return undefined
        if (localSets.has(prop)) return localSets.get(prop)
        if (isOverridable(prop)) return overrides.get(prop)
      }
      return readTarget(prop)
    },
    has(_t, prop) {
      if (typeof prop === 'string') {
        if (localDeletes.has(prop)) return false
        if (localSets.has(prop) || isOverridable(prop)) return true
      }
      return Reflect.has(target, prop)
    },
    ownKeys() {
      const keys = new Set<string | symbol>(Reflect.ownKeys(target))
      for (const key of localDeletes) keys.delete(key)
      for (const key of localSets.keys()) keys.add(key)
      for (const key of overrides.keys()) {
        if (isOverridable(key)) keys.add(key)
      }
      return Array.from(keys)
    },
    getOwnPropertyDescriptor(_t, prop) {
      const targetDesc = Reflect.getOwnPropertyDescriptor(target, prop)
      if (targetDesc && targetDesc.configurable === false) return targetDesc
      if (typeof prop === 'string') {
        if (localDeletes.has(prop)) return undefined
        if (localSets.has(prop)) return descriptorFor(localSets.get(prop))
        if (isOverridable(prop)) return descriptorFor(overrides.get(prop))
      }
      return targetDesc
    },
    set(_t, prop, value) {
      if (
        typeof prop === 'string' &&
        !isProtectedConfigKey(prop) &&
        !RESERVED_KEYS.has(prop) &&
        !isNativeTargetValue(prop)
      ) {
        localSets.set(prop, value)
        localDeletes.delete(prop)
      }
      return true
    },
    deleteProperty(_t, prop) {
      const targetDesc = Reflect.getOwnPropertyDescriptor(target, prop)
      if (targetDesc && targetDesc.configurable === false) return false
      if (typeof prop === 'string') {
        if (isProtectedConfigKey(prop) || RESERVED_KEYS.has(prop) || isNativeTargetValue(prop)) {
          return false
        }
        localSets.delete(prop)
        localDeletes.add(prop)
      }
      return true
    },
  })
}

/**
 * Resolves a per-request effective environment that overlays non-protected D1 runtime settings
 * on top of environment bindings without mutating or copying binding objects.
 */
export async function resolveEffectiveRuntimeEnv<T extends object>(rawEnv: T): Promise<T> {
  if (!rawEnv || typeof rawEnv !== 'object') return rawEnv
  if (knownProxies.has(rawEnv)) return rawEnv
  const envRecord = rawEnv as unknown as Record<string, unknown>
  if (envRecord.OFFICIAL_DEMO === 'true') return rawEnv
  const db = extractD1(envRecord.COMMERCE_DB)
  if (!db) return rawEnv

  try {
    const snapshot = await loadSnapshot(envRecord, db)
    const proxy = createEffectiveEnvProxy(rawEnv, snapshot.values)
    knownProxies.add(proxy)
    return proxy
  } catch {
    console.warn('[runtime-env] Falling back to environment values after runtime config load failure.')
    return rawEnv
  }
}

export function invalidateEffectiveRuntimeEnvCache(db: unknown): void {
  if (db && (typeof db === 'object' || typeof db === 'function')) {
    snapshotCache.delete(db as object)
  }
}

export async function getCorruptedRuntimeConfigKeys(rawEnv: unknown): Promise<readonly string[]> {
  if (!rawEnv || typeof rawEnv !== 'object') return []
  const envRecord = rawEnv as unknown as Record<string, unknown>
  const db = extractD1(envRecord.COMMERCE_DB)
  if (!db) return []
  try {
    const snapshot = await loadSnapshot(envRecord, db)
    return snapshot.corruptedKeys
  } catch {
    return []
  }
}
