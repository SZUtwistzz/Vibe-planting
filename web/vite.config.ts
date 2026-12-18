import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// 产物输出到 relay/web/dist，由 relay 用标准库直接提供（路径前缀 /dash/）。
// 本地开发：npm run dev 默认用模拟数据；设 VITE_RELAY=http://127.0.0.1:8000 则把 /api 代理到本地 relay。
declare const process: { env: Record<string, string | undefined> }
const relay = process.env.VITE_RELAY

export default defineConfig({
  base: '/dash/',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: '../relay/web/dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // 首屏也要用的小依赖先归到 react 包，免得被 3D 包"顺走"导致首屏去下载 3D 包
            if (/zustand|use-sync-external-store/.test(id)) return 'react'
            if (/three|@react-three|postprocessing|camera-controls|maath|troika|meshline|stats-gl|three-stdlib/.test(id)) return 'twin-vendor'
            if (/uplot/.test(id)) return 'uplot'
            if (/react-dom|scheduler|\/react\//.test(id)) return 'react'
          }
        },
      },
    },
  },
  server: relay ? { proxy: { '/api': relay } } : undefined,
})
