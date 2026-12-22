import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { PLANS } from './src/lib/plans.js'

/**
 * Public address of the site for the tags that need an absolute URL (canonical, Open Graph, structured data):
 * VITE_PUBLIC_APP_URL, otherwise the production domain Vercel gives the build (VERCEL_PROJECT_PRODUCTION_URL),
 * otherwise the brand domain. Changing domain is a matter of variables, not of code.
 */
function siteUrl(mode) {
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), '') }
  const v = env.VITE_PUBLIC_APP_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : 'https://wisiagent.com')
  return String(v).trim().replace(/\/+$/, '')
}

/**
 * Structured data for search engines (schema.org SoftwareApplication) in index.html: the description is the page's
 * meta description and the offers come from src/lib/plans.js, so neither is written twice.
 */
function structuredData(site) {
  return {
    name: 'app-structured-data',
    transformIndexHtml(html) {
      html = html.replaceAll('__SITE_URL__', site)
      const description = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || ''
      const data = {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'WiSiAgent',
        url: `${site}/`,
        description,
        applicationCategory: 'BusinessApplication',
        applicationSubCategory: 'Piattaforma per costruire assistenti AI personalizzati',
        operatingSystem: 'Web',
        inLanguage: 'it',
        offers: {
          '@type': 'AggregateOffer',
          priceCurrency: 'EUR',
          lowPrice: Math.min(...PLANS.map((p) => p.price)),
          highPrice: Math.max(...PLANS.map((p) => p.price)),
          offerCount: PLANS.length,
          offers: PLANS.map((p) => ({ '@type': 'Offer', name: p.name, price: p.price, priceCurrency: 'EUR' })),
        },
      }
      const tag = `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\u003c')}</script>`
      return html.replace(/<!-- app:ld-json[^>]*-->/, tag)
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), structuredData(siteUrl(mode))],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
}))
