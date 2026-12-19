import { AdminOperationError, type JsonSchemaObject } from './contracts.ts'

export interface FieldValidator<T> {
  readonly schema: Record<string, unknown>
  readonly optional?: boolean
  parse(raw: unknown, fieldPath: string): T
}

export type InferShape<S extends Record<string, FieldValidator<unknown>>> = {
  [K in keyof S]: S[K] extends FieldValidator<infer T> ? T : never
}

function fail(path: string, reason: string): never {
  throw new AdminOperationError('invalid_input', `Invalid field "${path}": ${reason}`, 400, { field: path })
}

export function str(options: {
  min?: number
  max?: number
  pattern?: RegExp
  trim?: boolean
  description?: string
} = {}): FieldValidator<string> {
  const schema: Record<string, unknown> = { type: 'string' }
  if (options.min !== undefined) schema.minLength = options.min
  if (options.max !== undefined) schema.maxLength = options.max
  if (options.pattern) schema.pattern = options.pattern.source
  if (options.description) schema.description = options.description

  return {
    schema,
    parse(raw, path) {
      if (typeof raw !== 'string') fail(path, 'expected string')
      const val = options.trim === false ? raw : raw.trim()
      if (options.min !== undefined && val.length < options.min) fail(path, `minimum length ${options.min}`)
      if (options.max !== undefined && val.length > options.max) fail(path, `maximum length ${options.max}`)
      if (options.pattern && !options.pattern.test(val)) fail(path, 'does not match required format')
      return val
    },
  }
}

export function int(options: {
  min?: number
  max?: number
  nonZero?: boolean
  description?: string
} = {}): FieldValidator<number> {
  const schema: Record<string, unknown> = { type: 'integer' }
  if (options.min !== undefined) schema.minimum = options.min
  if (options.max !== undefined) schema.maximum = options.max
  if (options.description) schema.description = options.description

  return {
    schema,
    parse(raw, path) {
      const value = typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(path, 'expected integer')
      if (options.min !== undefined && value < options.min) fail(path, `minimum ${options.min}`)
      if (options.max !== undefined && value > options.max) fail(path, `maximum ${options.max}`)
      if (options.nonZero && value === 0) fail(path, 'must be non-zero')
      return value
    },
  }
}

export function bool(options: { description?: string } = {}): FieldValidator<boolean> {
  const schema: Record<string, unknown> = { type: 'boolean' }
  if (options.description) schema.description = options.description
  return {
    schema,
    parse(raw, path) {
      if (typeof raw === 'boolean') return raw
      if (raw === 'true') return true
      if (raw === 'false') return false
      fail(path, 'expected boolean')
    },
  }
}

export function enumOf<const T extends readonly string[]>(
  values: T,
  options: { description?: string } = {},
): FieldValidator<T[number]> {
  const allowed = new Set<string>(values)
  const schema: Record<string, unknown> = { type: 'string', enum: [...values] }
  if (options.description) schema.description = options.description
  return {
    schema,
    parse(raw, path) {
      if (typeof raw !== 'string' || !allowed.has(raw)) {
        fail(path, `expected one of: ${values.join(', ')}`)
      }
      return raw as T[number]
    },
  }
}

export function arr<T>(
  item: FieldValidator<T>,
  options: { min?: number; max?: number; description?: string } = {},
): FieldValidator<T[]> {
  const schema: Record<string, unknown> = { type: 'array', items: item.schema }
  if (options.min !== undefined) schema.minItems = options.min
  if (options.max !== undefined) schema.maxItems = options.max
  if (options.description) schema.description = options.description
  return {
    schema,
    parse(raw, path) {
      if (!Array.isArray(raw)) fail(path, 'expected array')
      if (options.min !== undefined && raw.length < options.min) fail(path, `minimum items ${options.min}`)
      if (options.max !== undefined && raw.length > options.max) fail(path, `maximum items ${options.max}`)
      return raw.map((entry, idx) => item.parse(entry, `${path}[${idx}]`))
    },
  }
}

export function recordOf<T>(
  valueValidator: FieldValidator<T>,
  options: { maxKeys?: number; description?: string } = {},
): FieldValidator<Record<string, T>> {
  const schema: Record<string, unknown> = {
    type: 'object',
    additionalProperties: valueValidator.schema,
  }
  if (options.description) schema.description = options.description
  return {
    schema,
    parse(raw, path) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(path, 'expected object')
      const entries = Object.entries(raw as Record<string, unknown>)
      if (options.maxKeys !== undefined && entries.length > options.maxKeys) {
        fail(path, `maximum ${options.maxKeys} keys`)
      }
      const out: Record<string, T> = Object.create(null) as Record<string, T>
      for (const [key, value] of entries) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          fail(`${path}.${key}`, 'reserved key name')
        }
        out[key] = valueValidator.parse(value, `${path}.${key}`)
      }
      return out
    },
  }
}

export function nullable<T>(inner: FieldValidator<T>): FieldValidator<T | null> {
  return {
    schema: { anyOf: [inner.schema, { type: 'null' }] },
    parse(raw, path) {
      if (raw === null) return null
      return inner.parse(raw, path)
    },
  }
}

export function optional<T>(inner: FieldValidator<T>): FieldValidator<T | undefined> {
  return {
    schema: inner.schema,
    optional: true,
    parse(raw, path) {
      if (raw === undefined) return undefined
      return inner.parse(raw, path)
    },
  }
}

export interface ObjectSchema<T> {
  readonly jsonSchema: JsonSchemaObject
  parse(raw: unknown): T
}

export function strictObject<S extends Record<string, FieldValidator<unknown>>>(
  shape: S,
): ObjectSchema<InferShape<S>> {
  const properties: Record<string, Record<string, unknown>> = {}
  const required: string[] = []
  const allowedKeys = new Set<string>(Object.keys(shape))

  for (const [key, validator] of Object.entries(shape)) {
    properties[key] = validator.schema
    if (!validator.optional) required.push(key)
  }

  const jsonSchema: JsonSchemaObject = {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }

  return {
    jsonSchema,
    parse(raw: unknown): InferShape<S> {
      const source = raw === undefined ? {} : raw
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        throw new AdminOperationError('invalid_input', 'Input payload must be a JSON object.', 400)
      }
      const inputObj = source as Record<string, unknown>
      for (const key of Object.keys(inputObj)) {
        if (!allowedKeys.has(key)) {
          throw new AdminOperationError('unknown_field', `Unexpected field "${key}".`, 400, { field: key })
        }
      }
      const result: Record<string, unknown> = {}
      for (const [key, validator] of Object.entries(shape)) {
        const value = inputObj[key]
        if (value === undefined) {
          if (validator.optional) {
            result[key] = undefined
            continue
          }
          fail(key, 'required')
        }
        result[key] = validator.parse(value, key)
      }
      return result as InferShape<S>
    },
  }
}
