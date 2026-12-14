export interface Searchable {
  label: string
  keywords?: Array<string>
  disabled?: boolean
}

function subsequence(text: string, query: string) {
  let at = -1
  for (const char of query) {
    at = text.indexOf(char, at + 1)
    if (at === -1) return false
  }
  return true
}

const MISS = 4

function keywordHit(option: Searchable, query: string) {
  let best = MISS
  for (const keyword of option.keywords ?? []) {
    const text = keyword.toLowerCase()
    if (text === query) return 0
    if (!text.includes(query)) continue
    const parts = text.split(/[^\p{L}\p{N}]+/u)
    best = Math.min(
      best,
      parts.includes(query) ? 1 : parts.some((part) => part.startsWith(query)) ? 2 : 3,
    )
  }
  return best
}

function everyWord(option: Searchable, query: string) {
  const each = query.split(/\s+/)
  const name = option.label.toLowerCase()
  return (
    each.length > 1 && each.every((word) => name.includes(word) || keywordHit(option, word) < MISS)
  )
}

export function matches(option: Searchable, query: string) {
  if (option.disabled) return false
  if (subsequence(option.label.toLowerCase(), query)) return true
  return keywordHit(option, query) < MISS || everyWord(option, query)
}

export function rank(option: Searchable, query: string) {
  const name = option.label.toLowerCase()
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  if (name.includes(query)) return 2
  const hit = keywordHit(option, query)
  if (hit < MISS) return 3 + hit
  return everyWord(option, query) ? 7 : 8
}

const singular = (query: string) =>
  query
    .split(/\s+/)
    .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word))
    .join(' ')

export function search<T extends Searchable>(options: Array<T>, query: string): Array<T> {
  const needle = query.trim().toLowerCase()
  if (!needle) return options

  const answer = (asked: string) =>
    options
      .filter((option) => matches(option, asked))
      .toSorted((a, b) => rank(a, asked) - rank(b, asked))
  const found = answer(needle)

  return found.length > 0 || singular(needle) === needle ? found : answer(singular(needle))
}
