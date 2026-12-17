import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './styles.css'
import { getApi } from './api'
import { setApi } from './lib/data'
import { App } from './App'

const qc = new QueryClient({
  defaultOptions: { queries: { staleTime: 1500, refetchOnWindowFocus: true, retry: 2, retryDelay: (n) => Math.min(8000, 1000 * 2 ** n) } },
})

getApi().then((a) => {
  setApi(a)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  )
})
