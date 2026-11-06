import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
export default defineConfig(({ command }) => {
  if (process.env.HANDMADE_DEMO_ENABLED !== 'true' || command !== 'build') throw Error('DEMO mặc định OFF. Chỉ build entry demo bằng cờ rõ ràng.')
  return {
    envDir: false,
    plugins: [react()],
    cacheDir: '.vite-handmade-demo',
    define: { __HANDMADE_DEMO__: 'true' },
    build: { outDir: '.handmade-demo-dist', emptyOutDir: false, sourcemap: false,
      rollupOptions: { input: fileURLToPath(new URL('./handmade-demo.html', import.meta.url)) } },
  }
})
