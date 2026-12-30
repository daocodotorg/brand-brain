import { defineConfig } from 'vite'
import { policyPath } from './src/policyPaths'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({
  build: { license: { fileName: 'third-party-licenses.txt' } },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'public-policies',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url && (req.method === 'GET' || req.method === 'HEAD')) {
            const path = req.url.split('?')[0]
            req.url = policyPath(path) + req.url.slice(path.length)
          }
          next()
        })
      },
    },
  ],
  server: { proxy: { '/api': 'http://localhost:3000' } },
})
