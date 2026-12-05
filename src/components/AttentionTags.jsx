import { Link } from 'react-router-dom'
import { ATTENTION, attentionLabel } from '../lib/attention'

/**
 * One client's "Da vedere" items in a few words each ("2 report in bozza · 1 suggerimento"), every item a link to the
 * place where it is handled. Urgent items have a coloured dot and say "Urgente" to screen readers; the full sentence
 * is the tooltip. Used on the home cards and in the Clienti table.
 */
export default function AttentionTags({ items, onGo }) {
  return (
    <span className="att-tags">
      {items.map((x) => {
        const k = ATTENTION[x.kind]
        return (
          <Link key={x.kind} to={k.to(x.client_id)} onClick={onGo} className={`att-tag ${k.tone}`} title={attentionLabel(x)}>
            {k.urgent && <span className="sr-only">Urgente: </span>}{k.short(x.n)}
          </Link>
        )
      })}
    </span>
  )
}
