import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const target = process.env.WORKBENCH_API_TARGET || 'http://127.0.0.1:8010'

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': { target, changeOrigin: true },
      '/ws/': { target, ws: true, changeOrigin: true },
    },
  },
})
