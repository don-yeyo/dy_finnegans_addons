import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'fs'

const { version } = JSON.parse(readFileSync('./package.json', 'utf-8'))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const port = parseInt(env.VITE_PORT) || 5173

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'favicon.svg', 'logo.png', 'icons/*.png'],
        manifest: {
          name: env.VITE_PWA_NAME || 'Don Yeyo Tools',
          short_name: env.VITE_PWA_SHORT_NAME || 'Tools',
          description: env.VITE_PWA_DESCRIPTION || 'Herramientas operativas y regeneración de COT para Don Yeyo S.A.',
          theme_color: '#0d2c5c',
          background_color: '#f4f6f9',
          display: 'standalone',
          orientation: 'portrait',
          scope: '/',
          start_url: '/',
          lang: 'es',
          icons: [
            {
              src: '/icons/icon-192x192.png',
              sizes: '192x192',
              type: 'image/png'
            },
            {
              src: '/icons/icon-512x512.png',
              sizes: '512x512',
              type: 'image/png'
            },
            {
              src: '/icons/icon-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable'
            }
          ]
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          navigateFallbackDenylist: [/^\/api\//, /^\/\.netlify\//],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/'),
              handler: 'NetworkOnly'
            }
          ]
        }
      })
    ],
    define: {
      __APP_VERSION__: JSON.stringify(version),
    },
    server: {
      port,
    },
  }
})
