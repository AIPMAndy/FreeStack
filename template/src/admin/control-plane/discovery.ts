import { starter } from '../../starter-meta.ts'
import type { AdminPrincipal, ErasedAdminOperationSpec } from './contracts.ts'
import type { AdminOperationRegistry } from './registry.ts'

export interface OperationCatalogEntry {
  readonly id: string
  readonly mcpName: string
  readonly group: string
  readonly summary: string
  readonly description: string
  readonly capability: string
  readonly mode: 'read' | 'write'
  readonly risk: 'low' | 'medium' | 'high' | 'human_only'
  readonly openWorld: boolean
  readonly requiresIdempotencyKey: boolean
  readonly http: { readonly method: string; readonly path: string }
  readonly inputSchema: Record<string, unknown>
}

export interface OperationsCatalogResponse {
  readonly ok: true
  readonly site: {
    readonly origin: string
    readonly environment: 'test' | 'live' | null
    readonly version: string
  }
  readonly principal: {
    readonly kind: AdminPrincipal['kind']
    readonly actorId: string
    readonly agentId?: string
    readonly policy?: Extract<AdminPrincipal, { kind: 'admin_agent' }>['policy']
  }
  readonly count: number
  readonly operations: readonly OperationCatalogEntry[]
}

export function toCatalogEntry(spec: ErasedAdminOperationSpec): OperationCatalogEntry {
  return {
    id: spec.id,
    mcpName: spec.mcpName,
    group: spec.group,
    summary: spec.summary,
    description: spec.description,
    capability: spec.capability,
    mode: spec.mode,
    risk: spec.risk,
    openWorld: spec.openWorld,
    requiresIdempotencyKey: spec.mode === 'write',
    http: spec.http,
    inputSchema: spec.inputSchema as unknown as Record<string, unknown>,
  }
}

export function buildOperationsCatalog(
  registry: AdminOperationRegistry,
  principal: AdminPrincipal,
  meta: { readonly origin: string; readonly environment: 'test' | 'live' | null },
): OperationsCatalogResponse {
  const allowed = registry.listForPrincipal(principal)
  return {
    ok: true,
    site: {
      origin: meta.origin,
      environment: meta.environment,
      version: starter.version,
    },
    principal:
      principal.kind === 'admin_agent'
        ? {
            kind: principal.kind,
            actorId: principal.actorId,
            agentId: principal.agentId,
            policy: principal.policy,
          }
        : {
            kind: principal.kind,
            actorId: principal.actorId,
          },
    count: allowed.length,
    operations: allowed.map(toCatalogEntry),
  }
}

function toOpenApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')
}

function extractPathParamNames(path: string): string[] {
  const names: string[] = []
  for (const match of path.matchAll(/:([A-Za-z0-9_]+)/g)) {
    if (match[1]) names.push(match[1])
  }
  return names
}

/**
 * Generates a live, capability-pruned OpenAPI 3.1.0 specification for the authenticated principal.
 * Human-only operations and capabilities outside the caller's grants are never included.
 */
export function buildAdminOpenApiSpec(
  registry: AdminOperationRegistry,
  principal: AdminPrincipal,
  origin: string,
): Record<string, unknown> {
  const allowed = registry.listForPrincipal(principal)
  const paths: Record<string, Record<string, unknown>> = {}

  paths['/api/owner/agent/operations'] = {
    get: {
      operationId: 'agent_operations_list',
      summary: 'List operations permitted for the current Admin credential',
      tags: ['control-plane'],
      responses: {
        '200': {
          description: 'Capability-pruned operation catalog',
          content: {
            'application/json': {
              schema: { type: 'object' },
            },
          },
        },
      },
    },
  }

  paths['/api/owner/agent/execute'] = {
    post: {
      operationId: 'agent_operation_execute',
      summary: 'Execute any authorized admin operation via unified typed RPC',
      tags: ['control-plane'],
      parameters: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description: 'Required for write operations when authenticated as an Admin Agent (8-128 chars).',
          schema: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,128}$' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                operation: {
                  type: 'string',
                  enum: allowed.map(spec => spec.id),
                },
                input: { type: 'object' },
                idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,128}$' },
              },
              required: ['operation'],
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Operation completed',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ExecutionEnvelope' },
            },
          },
        },
        '202': {
          description: 'High-risk or over-quota write queued for human owner approval',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ApprovalRequiredEnvelope' },
            },
          },
        },
        '409': {
          description: 'Idempotency conflict or unknown prior execution state',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorEnvelope' },
            },
          },
        },
      },
    },
  }

  for (const spec of allowed) {
    const oaPath = toOpenApiPath(spec.http.path)
    const method = spec.http.method.toLowerCase()
    const pathParams = extractPathParamNames(spec.http.path)
    const parameters: Record<string, unknown>[] = []

    for (const paramName of pathParams) {
      const propSchema = spec.inputSchema.properties[paramName] ?? { type: 'string' }
      parameters.push({
        name: paramName,
        in: 'path',
        required: true,
        schema: propSchema,
      })
    }

    if (spec.mode === 'write') {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description: 'Unique idempotency key for safe write retries (8-128 chars).',
        schema: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,128}$' },
      })
    }

    if (method === 'get' || method === 'delete') {
      const requiredSet = new Set(spec.inputSchema.required ?? [])
      for (const [key, propSchema] of Object.entries(spec.inputSchema.properties)) {
        if (pathParams.includes(key)) continue
        parameters.push({
          name: key,
          in: 'query',
          required: requiredSet.has(key),
          schema: propSchema,
        })
      }
    }

    const operationObject: Record<string, unknown> = {
      operationId: spec.mcpName,
      summary: spec.summary,
      description: spec.description,
      tags: [spec.group],
      'x-capability': spec.capability,
      'x-risk': spec.risk,
      'x-open-world': spec.openWorld,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(method !== 'get' && method !== 'delete'
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: spec.inputSchema,
                },
              },
            },
          }
        : {}),
      responses: {
        '200': {
          description: 'Operation succeeded',
          content: {
            'application/json': {
              schema: { type: 'object' },
            },
          },
        },
        ...(spec.mode === 'write'
          ? {
              '202': {
                description: 'Queued for human approval',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/ApprovalRequiredEnvelope' },
                  },
                },
              },
            }
          : {}),
      },
    }

    if (!paths[oaPath]) paths[oaPath] = {}
    paths[oaPath]![method] = operationObject
  }

  return {
    openapi: '3.1.0',
    info: {
      title: `${starter.name} Site Admin Control Plane`,
      version: starter.version,
      description:
        'Capability-pruned Site Admin API generated dynamically from the single-source AdminOperationRegistry.',
    },
    servers: [{ url: origin }],
    security: [{ BearerAdminKey: [] }],
    paths,
    components: {
      securitySchemes: {
        BearerAdminKey: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'a7s_adm_<base64url>',
          description: 'Hash-only Site Admin Agent key issued from /admin/agents.',
        },
      },
      schemas: {
        ExecutionEnvelope: {
          type: 'object',
          properties: {
            ok: { type: 'boolean', const: true },
            requestId: { type: 'string' },
            replayed: { type: 'boolean' },
            data: {},
          },
          required: ['ok', 'requestId'],
        },
        ApprovalRequiredEnvelope: {
          type: 'object',
          properties: {
            ok: { type: 'boolean', const: true },
            requestId: { type: 'string' },
            replayed: { type: 'boolean' },
            approval: {
              type: 'object',
              properties: {
                status: { type: 'string', const: 'approval_required' },
                approvalId: { type: 'string' },
                requestId: { type: 'string' },
                operationId: { type: 'string' },
                risk: { type: 'string', enum: ['medium', 'high'] },
                reason: { type: 'string' },
                expiresAt: { type: 'integer' },
                reviewUrl: { type: 'string' },
              },
              required: ['status', 'approvalId', 'requestId', 'operationId', 'risk', 'reason', 'expiresAt', 'reviewUrl'],
            },
          },
          required: ['ok', 'requestId', 'approval'],
        },
        ErrorEnvelope: {
          type: 'object',
          properties: {
            ok: { type: 'boolean', const: false },
            requestId: { type: 'string' },
            error: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['ok', 'error'],
        },
      },
    },
  }
}
