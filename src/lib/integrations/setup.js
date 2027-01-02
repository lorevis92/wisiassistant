import { useState } from 'react'
import { supabase } from '../supabase'

/**
 * Where a guided connection has got to: wa_clients.integration_setup (migration 0042), one entry per integration
 *   { step: '<id of the current step>', n: 3, total: 5, done: false, at: '<iso>' }
 * done: true once the last step (the real test) succeeded. Without the column (migration not run yet) the same entry is
 * kept in this browser only. Nothing else reads it: whether an integration works is still decided by its own data, so
 * connections made before the guided path keep working as they are.
 */

const lsKey = (clientId) => `sd-setup:${clientId}`
const fromLs = (clientId) => { try { return JSON.parse(localStorage.getItem(lsKey(clientId)) || '{}') } catch { return {} } }
const toLs = (clientId, all) => { try { localStorage.setItem(lsKey(clientId), JSON.stringify(all)) } catch { /* private mode */ } }

/** Every entry of an assistant (database first, then this browser). */
export function setupOf(client) {
  const db = client?.integration_setup
  return db && typeof db === 'object' ? { ...fromLs(client.id), ...db } : fromLs(client?.id)
}

/** An entry still in progress, for the catalog: "Da completare: passo 3 di 5". */
export const inProgress = (entry) => !!entry && !entry.done && Number(entry.total) > 0

export function useSetup(client, key, onSaved) {
  const [entry, setEntry] = useState(() => setupOf(client)[key] || null)
  const save = async (next) => {
    setEntry(next)
    const ls = fromLs(client.id)
    if (next) ls[key] = next; else delete ls[key]
    toLs(client.id, ls)
    if (!('integration_setup' in (client || {}))) return // column not there yet: this browser only
    // read, change one key, write: the other integrations' entries stay as they are
    const { data } = await supabase.from('wa_clients').select('integration_setup').eq('id', client.id).maybeSingle()
    const all = { ...(data?.integration_setup || {}) }
    if (next) all[key] = next; else delete all[key]
    const { error } = await supabase.from('wa_clients').update({ integration_setup: all }).eq('id', client.id)
    if (!error) onSaved?.()
  }
  return [entry, save]
}
