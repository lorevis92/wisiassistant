// deno-lint-ignore-file no-explicit-any
/**
 * Platform feature flags (table wa_settings, migration 0011), switched only from the SQL Editor:
 *   inbox_enabled → Inbox, "passaggio a operatore", escalation (email + Inbox), operator replies
 *   leads_enabled → lead capture in the widget, storing the visitor's name / email / phone
 * Missing rows or a failed read mean OFF. Read with the service client, cached per isolate for 30 s.
 * The client's own settings (widget.human_handoff, widget.lead_capture) are kept in the database untouched: with a
 * flag off they are simply ignored, so turning the flag on brings each client back as it was configured.
 */
export type Features = { inbox: boolean; leads: boolean }

const TTL_MS = 30_000
let cached: { at: number; value: Features } | null = null

export async function getFeatures(sb: any): Promise<Features> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value
  let value: Features = { inbox: false, leads: false }
  try {
    const { data, error } = await sb.from('wa_settings').select('key,value').in('key', ['inbox_enabled', 'leads_enabled'])
    if (!error) {
      const on = (k: string) => (data || []).some((r: any) => r.key === k && (r.value === true || r.value === 'true'))
      value = { inbox: on('inbox_enabled'), leads: on('leads_enabled') }
    }
  } catch (e) {
    console.warn('feature flags unavailable, everything off:', (e as Error).message)
  }
  cached = { at: Date.now(), value }
  return value
}

/** The client as the bot must see it: hidden functions switched off in its widget settings (in memory only). */
export function withFeatures(client: any, f: Features) {
  const widget = client?.widget && typeof client.widget === 'object' && !Array.isArray(client.widget) ? { ...client.widget } : {}
  if (!f.inbox) widget.human_handoff = false
  if (!f.leads) { widget.lead_capture = 'off'; delete widget.lead_fields }
  return { ...client, widget, features: f }
}
