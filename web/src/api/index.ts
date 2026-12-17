import { realApi } from './client'
import type { Api } from './types'

// 模拟数据：本地开发默认开（除非设了 VITE_RELAY 代理到真实 relay），线上加 ?mock=1
const params = new URLSearchParams(location.search)
export const USE_MOCK =
  params.get('mock') === '1' || (import.meta.env.DEV && !import.meta.env.VITE_RELAY && params.get('mock') !== '0')

let apiPromise: Promise<Api> | null = null
export function getApi(): Promise<Api> {
  // 模拟数据模块单独分包，真实页面不会下载它
  apiPromise ??= USE_MOCK ? import('./mock').then((m) => m.mockApi) : Promise.resolve(realApi)
  return apiPromise
}
