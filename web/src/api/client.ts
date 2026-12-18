import { ApiError, type Api, type EventsQuery } from './types'

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: 'same-origin', ...init })
  let body: unknown = null
  try {
    body = await r.json()
  } catch {
    body = {}
  }
  if (!r.ok) throw new ApiError(r.status, (body ?? {}) as Record<string, unknown>)
  return body as T
}

const qs = (o: Record<string, unknown>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}=${encodeURIComponent(Array.isArray(v) ? v.join(',') : String(v))}`)
    .join('&')

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Vibe-Admin': '1' },
  body: JSON.stringify(body),
})

export const realApi: Api = {
  mock: false,
  state: () => req('/api/public/state'),
  telemetry: (since, until, points) => req(`/api/public/telemetry?${qs({ since, until, points })}`),
  photos: async () => (await req<{ photos: never[] }>('/api/public/photos?limit=6000')).photos,
  photoUrl: (name) => `/api/public/photos/${name}`,
  plans: async () => (await req<{ plans: never[] }>('/api/public/plans?limit=100')).plans,
  command: (id) => req(`/api/public/commands/${id}`),
  events: (q: EventsQuery) => req(`/api/public/events?${qs(q as Record<string, unknown>)}`),
  timeline: () => req('/api/public/timeline'),
  session: () => req('/api/admin/session'),
  login: (password) => req('/api/admin/login', json({ password })),
  logout: async () => {
    await req('/api/admin/logout', json({}))
  },
  adminCommand: (cmd) => req('/api/admin/command', json(cmd)),
}
