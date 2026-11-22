import { ApiError, apiBase, parseErrorMessage, handleUnauthorized, request } from './http'
export { ApiError } from './http'

export type BackendProtocol = 'openai' | 'anthropic' | 'both'
export type BackendStatus = 'normal' | 'abnormal' | 'disabled'

export interface BackendApiKey {
  id: string
  key: string
  name: string
  group: string
  models: string[]
  model_mapping: Record<string, string>
  used_quota: number
}

export interface SocksProxyResponse {
  id: number
  name: string
  protocol: 'socks5' | 'transparent'
  address: string
  username: string
  password?: string
  enabled: boolean
}

export interface SocksProxyListItem extends SocksProxyResponse {
  bound_backend_count: number
  request_count?: number
  traffic_bytes?: number
  avg_latency_ms?: number
  last_used_at?: string
}

export interface SocksProxyWrite {
  name: string
  protocol: 'socks5' | 'transparent'
  address: string
  username: string
  password: string
  enabled: boolean
}

export interface BackendResponse {
  id: number
  name: string
  protocol: string
  base_url: string
  api_keys: BackendApiKey[]
  console_url: string
  tags: string[]
  console_refresh_token: string
  console_checkin_workflow_id: string
  manual_checkin: boolean
  frozen: boolean
  console_headers: Record<string, string>
  console_account: string
  console_models: string
  notes: string
  proxy_id: number
  status: BackendStatus
  weight: number
  created_at: string
  updated_at: string
  avg_latency_ms: number
}

export interface BackendWritePayload {
  name?: string
  protocol?: BackendProtocol
  base_url?: string
  api_keys?: BackendApiKey[]
  console_url?: string
  tags?: string[]
  console_refresh_token?: string
  user_id?: string
  console_checkin_workflow_id?: string
  manual_checkin?: boolean
  frozen?: boolean
  console_headers?: Record<string, string>
  notes?: string
  proxy_id?: number
  status?: 'normal' | 'disabled'
  weight?: number
}

interface PagedResponse<T> {
  items: T[]
  total: number
  page: number
  limit: number
}

export interface BackendConsoleRequestLog {
  time: string
  method?: string
  path: string
  status_code: number
  body: string
}

export interface BackendWorkflowDebugLog {
  time: string
  level: 'debug' | 'info' | 'warn' | 'error' | string
  step_id?: string
  phase: string
  message: string
  duration_ms?: number
  details?: Record<string, unknown>
}

export interface BackendSyncResponse {
  backend: BackendResponse
  checkin?: Record<string, unknown> | null
  account?: Record<string, unknown>
  pricing?: Record<string, unknown>
  requests: BackendConsoleRequestLog[]
  debug_logs?: BackendWorkflowDebugLog[]
}

export type ToolProbeEndpoint = 'chat' | 'responses' | 'messages'
export type ToolProbeChoice = 'auto' | 'forced'

export interface BackendToolProbeResult {
  status: 'supported' | 'unsupported' | 'inconclusive'
  message: string
  model: string
  upstream_model: string
  key_index: number
  endpoint: ToolProbeEndpoint
  tool_choice: ToolProbeChoice
  http_status: number
  duration_ms: number
  checked_at: string
  tool_name?: string
  arguments?: Record<string, unknown>
  response_body?: string
}

export function probeBackendToolCalling(
  id: number,
  payload: { model: string; key_index: number; endpoint: ToolProbeEndpoint; tool_choice: ToolProbeChoice },
  signal?: AbortSignal
) {
  return request<BackendToolProbeResult>(`/admin/api/backends/${id}/tool-probe`, {
    method: 'POST',
    body: JSON.stringify(payload),
    signal
  })
}

export type BackendConsoleStreamEvent =
  | { type: 'request'; request: BackendConsoleRequestLog }
  | { type: 'workflow_log'; log: BackendWorkflowDebugLog }
  | { type: 'complete'; response: BackendSyncResponse }
  | { type: 'error'; status?: number; message?: string; requests?: BackendConsoleRequestLog[] }


export function listBackends(frozen: boolean | 'all' = false) {
  return request<PagedResponse<BackendResponse>>(`/admin/api/backends?page=1&limit=10000&frozen=${frozen}`)
}

export function listSocksProxies() {
  return request<PagedResponse<SocksProxyListItem>>('/admin/api/proxies?page=1&limit=10000')
}

export function createSocksProxy(payload: SocksProxyWrite) {
  return request<SocksProxyResponse>('/admin/api/proxies', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export function updateSocksProxy(id: number, payload: SocksProxyWrite) {
  return request<SocksProxyResponse>(`/admin/api/proxies/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  })
}

export function deleteSocksProxy(id: number) {
  return request<{ deleted: number }>(`/admin/api/proxies/${id}`, { method: 'DELETE' })
}

export function createBackend(payload: BackendWritePayload) {
  return request<BackendResponse>('/admin/api/backends', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export function updateBackend(id: number, payload: BackendWritePayload) {
  return request<BackendResponse>(`/admin/api/backends/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  })
}

export function deleteBackend(id: number) {
  return request<{ deleted: number }>(`/admin/api/backends/${id}`, { method: 'DELETE' })
}

export function syncBackendCookies(id: number, audit = true) {
  const query = audit ? '' : '?audit=0'
  return request<{ backend: BackendResponse; cookie_count: number; authorization_updated: boolean }>(`/admin/api/backends/${id}/console/cookie/sync${query}`, { method: 'POST' })
}

export async function syncBackendStream(
  id: number,
  onRequest: (request: BackendConsoleRequestLog) => void,
  options: {
    audit?: boolean
    onWorkflowLog?: (log: BackendWorkflowDebugLog) => void
  } = {}
): Promise<BackendSyncResponse> {
  const audit = options.audit !== false
  const params = new URLSearchParams({ stream: '1' })
  if (!audit) params.set('audit', '0')

  const response = await fetch(`${apiBase}/admin/api/backends/${id}/console/sync?${params}`, {
    method: 'POST',
    headers: { Accept: 'application/x-ndjson' },
    credentials: 'include'
  })

  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(`/admin/api/backends/${id}/console/sync`)
    const text = await response.text().catch(() => '')
    const message = await parseErrorMessage(response, text)
    throw new ApiError(message, response.status)
  }

  const reader = response.body?.getReader()
  if (!reader) throw new ApiError('Stream not available', 0)

  const decoder = new TextDecoder()
  let buffer = ''
  let finalResponse: BackendSyncResponse | null = null

  while (true) {
    const { done, value } = await reader.read()
    if (value) buffer += decoder.decode(value, { stream: true })

    const lines = buffer.split('\n')
    buffer = lines.pop() || ''

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const event: BackendConsoleStreamEvent = JSON.parse(trimmed)
        if (event.type === 'request') {
          onRequest(event.request)
        } else if (event.type === 'workflow_log') {
          options.onWorkflowLog?.(event.log)
        } else if (event.type === 'complete') {
          finalResponse = event.response
        } else if (event.type === 'error') {
          const err = new ApiError(event.message || 'Console sync failed', event.status || 0)
          ;(err as any).requests = event.requests
          throw err
        }
      } catch (e) {
        if (e instanceof ApiError) throw e
      }
    }

    if (done) break
  }

  if (buffer.trim()) {
    try {
      const event: BackendConsoleStreamEvent = JSON.parse(buffer.trim())
      if (event.type === 'request') onRequest(event.request)
      else if (event.type === 'workflow_log') options.onWorkflowLog?.(event.log)
      else if (event.type === 'complete') finalResponse = event.response
      else if (event.type === 'error') {
        const err = new ApiError(event.message || 'Console sync failed', event.status || 0)
        ;(err as any).requests = event.requests
        throw err
      }
    } catch (e) {
      if (e instanceof ApiError) throw e
    }
  }

  if (!finalResponse) throw new ApiError('Stream ended without response', 0)
  return finalResponse
}

export function recordBackendSyncSummary(total: number, successCount: number, failureCount: number) {
  return request<{ total: number; success_count: number; failure_count: number }>('/admin/api/backends/console/sync-summary', {
    method: 'POST',
    body: JSON.stringify({ total, success_count: successCount, failure_count: failureCount })
  })
}
