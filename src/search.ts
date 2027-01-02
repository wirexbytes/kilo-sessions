const MAX_TERMS = 8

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

export function termsPattern(terms: readonly string[]): RegExp {
  const longestFirst = [...terms].sort((a, b) => b.length - a.length)
  return new RegExp(longestFirst.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')
}

export function matchesAll(text: string, terms: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return terms.every((term) => lower.includes(term.toLowerCase()))
}
