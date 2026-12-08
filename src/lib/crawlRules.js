/**
 * Automatic exclusions applied by the crawler while mapping, crawling and re-crawling (crawler/main.py → AUTO_RULES,
 * same ids). Here only what the dashboard shows; the matching itself happens in the crawler. Each rule can be switched
 * off per client (wa_clients.auto_exclude_off, migration 0017).
 */
export const AUTO_RULES = [
  {
    id: 'shop_account',
    label: 'Carrello, checkout, account e accesso',
    desc: 'Pagine personali o di acquisto, senza contenuto utile per l’assistente.',
    examples: ['/cart', '/carrello', '/checkout', '/my-account', '/wishlist', '/login', '/registrati', '?add-to-cart='],
  },
  {
    id: 'theme_demo',
    label: 'Pagine di esempio del tema',
    desc: 'Pagine dimostrative installate con il tema WordPress e mai tolte.',
    examples: ['/layouts', '/typography', '/left-sidebar', '/right-sidebar', '/no-sidebar…', '/full-width', '/sample-page', '/shortcodes', '/elements', '/…-element', '/demos', '/counter'],
  },
  {
    id: 'archives',
    label: 'Archivi e paginazione',
    desc: 'Elenchi automatici che ripetono i contenuti delle pagine vere.',
    examples: ['/2024/05', '/category/…', '/categoria/…', '/author/…', '/tag/…', '/page/2', '/comment-page-2', '?paged=2'],
  },
  {
    id: 'payment_outcome',
    label: 'Esiti di pagamento, ordine e donazione',
    desc: 'Pagine di conferma o di errore mostrate dopo un pagamento.',
    examples: ['/thank-you', '/grazie', '/order-received', '/donation-confirmation', '/donation-failed', '/donation-history', '/payment-failed', '/esito-…'],
  },
  {
    id: 'helpdesk',
    label: 'Ticket e help desk interni',
    desc: 'Aree di assistenza riservate ai clienti del sito.',
    examples: ['/single-ticket-view', '/existing-tickets', '/my-tickets', '/submit-ticket', '/…help-desk…', '/…-ticket-2'],
  },
  {
    id: 'technical',
    label: 'Pagine tecniche',
    desc: 'Amministrazione, feed, ricerca interna, anteprime, newsletter e mappe del sito (contengono solo link).',
    examples: ['/wp-admin', '/wp-login.php', '/feed', '?s=', '?preview=', '/sitemap.html', '/mappa-del-sito', '?action='],
  },
  {
    id: 'files',
    label: 'File che non sono pagine',
    desc: 'Documenti Word, Excel e PowerPoint, archivi, immagini, audio e video: non si leggono come pagine. I PDF restano come prima.',
    examples: ['.rtf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.zip', '.jpg', '.png', '.mp4'],
  },
]

export const AUTO_RULE_LABEL = Object.fromEntries(AUTO_RULES.map((r) => [r.id, r.label]))
