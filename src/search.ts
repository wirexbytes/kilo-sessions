// How a search box's text becomes terms, shared by the worker (matching) and the panel (marking).

const MAX_TERMS = 8

/** Words, all of which must match; "quoted text" is one term. */
export function parseTerms(search: string): string[] {
  const terms: string[] = []
  for (const match of search.matchAll(/"([^"]+)"|[^\s"]+/g)) {
    const term = (match[1] ?? match[0]).trim()
    if (term && !terms.some((known) => known.toLowerCase() === term.toLowerCase())) {
      terms.push(term)
    }
  }
  return terms.slice(0, MAX_TERMS)
}

/** Finds any of the terms, ignoring case. The longest is tried first, so it is marked whole. */
export function termsPattern(terms: readonly string[]): RegExp {
  const longestFirst = [...terms].sort((a, b) => b.length - a.length)
  return new RegExp(longestFirst.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')
}

export function matchesAll(text: string, terms: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return terms.every((term) => lower.includes(term.toLowerCase()))
}
