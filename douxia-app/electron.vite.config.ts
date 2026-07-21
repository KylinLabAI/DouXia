import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        external: ['better-sqlite3']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          'doubao-capture': resolve(__dirname, 'src/preload/doubao-capture.ts'),
          'yuanbao-capture': resolve(__dirname, 'src/preload/yuanbao-capture.ts'),
          'deepseek-capture': resolve(__dirname, 'src/preload/deepseek-capture.ts'),
          'gpt-capture': resolve(__dirname, 'src/preload/gpt-capture.ts')
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src')
      }
    },
    server: {
      port: 5273,
      strictPort: true
    },
    plugins: [vue()]
  }
})
