import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { PLANS } from './src/lib/plans.js'

/**
 * Structured data for search engines (schema.org SoftwareApplication) in index.html: the description is the page's
 * meta description and the offers come from src/lib/plans.js, so neither is written twice.
 */
function structuredData() {
  return {
    name: 'sardesk-structured-data',
    transformIndexHtml(html) {
      const description = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || ''
      const data = {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'Sardesk',
        url: 'https://sardesk.app/',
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
      return html.replace(/<!-- sardesk:ld-json[^>]*-->/, tag)
    },
  }
}

export default defineConfig({
  plugins: [react(), structuredData()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
