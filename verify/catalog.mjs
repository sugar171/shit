/**
 * Read the model catalog a profile patch declares.
 *
 * This module exists so both the verification harness and any future tooling
 * read the deployment's own catalog the same way. It understands the two
 * shapes the patch uses: list entries beginning with a key (`- creditMultiplier:`)
 * and mapping entries beginning with `- id:`, plus a `models:` array whose
 * entries start with `- ` and carry an `id:` inside.
 *
 * @module dsh-prompt-model-router-verify/catalog
 */

/**
 * Read every declared model from one patch document.
 *
 * A model entry is recognised by carrying an `id:` field; its image support,
 * reasoning levels, and context window are read from the same entry, so no
 * assumption is made about field order.
 *
 * @param {string} text - the patch document.
 * @returns {{provider: string, model: string, name: string, images: boolean, efforts: string[], contextWindow: number}[]} the declared models.
 */
export function readCatalog(text) {
  const lines = text.split(/\r?\n/)
  const models = []

  /** @type {string} */
  let provider = ''
  /** @type {{id?: string, name?: string, images?: boolean, efforts: string[], contextWindow?: number, indent?: number} | undefined} */
  let entry

  /** Commit the entry under construction. */
  const flush = () => {
    if (entry?.id !== undefined && entry.id.length > 0) {
      models.push({
        provider,
        model: entry.id,
        name: entry.name ?? entry.id,
        images: entry.images === true,
        efforts: entry.efforts,
        contextWindow: entry.contextWindow ?? 0,
      })
    }
    entry = undefined
  }

  for (const line of lines) {
    if (line.trim().length === 0) continue
    const indent = line.length - line.trimStart().length
    const body = line.trim()

    // A provider key sits at six spaces and ends with a colon.
    const providerMatch = /^ {6}([a-z][\w-]*):\s*$/.exec(line)
    if (providerMatch !== null) {
      flush()
      provider = providerMatch[1]
      continue
    }

    // A new list item starts an entry. `- creditMultiplier: 0.29` and `- id: x`
    // are both list items, so both open a fresh entry.
    if (/^\s*- /.test(line)) {
      // A nested list item (`- high` under supportedEfforts) is a value, not an
      // entry; it is handled below by its own pattern.
      const isEffortValue = /^\s{16,}- (low|medium|high|max)\s*$/.test(line)
      if (isEffortValue) {
        entry?.efforts.push(body.slice(2).trim())
        continue
      }
      flush()
      entry = { efforts: [], indent }
      const inline = /^- (\w+):\s*(.*)$/.exec(body)
      if (inline !== null) applyField(entry, inline[1], inline[2])
      continue
    }

    if (entry === undefined) continue
    const field = /^(\w+):\s*(.*)$/.exec(body)
    if (field !== null) applyField(entry, field[1], field[2])
  }
  flush()
  return models
}

/**
 * Apply one parsed field to the entry under construction.
 * @param {object} entry - the entry being built.
 * @param {string} key - the field name.
 * @param {string} raw - the field value, still quoted or empty.
 */
function applyField(entry, key, raw) {
  const value = raw.replace(/^["']|["']$/g, '').trim()
  if (key === 'id' && value.length > 0) { entry.id = value; return }
  if (key === 'name' && value.length > 0) { entry.name = value; return }
  if (key === 'supportsImages') { entry.images = value === 'true'; return }
  if (key === 'contextWindow') { entry.contextWindow = Number(value) || 0 }
}
