/** Wake phrase matching with toneless pinyin (homophones match). */
import { pinyin } from 'pinyin-pro'

export interface WakeMatch {
  readonly phrase: string
  readonly remainder: string
  readonly distance: number
}

const KEEP_CHAR = /[\p{Script=Han}A-Za-z0-9]/u
const CONTENT_CHAR = /[\p{Script=Han}A-Za-z0-9]/u
const LEADING_FILLER = /^(?:啊|呀|吖|哎|诶|呃|嗯)[\s,，、]*/u

function normalizeWithMap(text: string): { norm: string; origins: number[] } {
  let norm = ''
  const origins: number[] = []
  let offset = 0
  for (const ch of text) {
    const end = offset + ch.length
    for (const c of ch.normalize('NFKC').toLowerCase()) {
      if (KEEP_CHAR.test(c)) { norm += c; origins.push(end) }
    }
    offset = end
  }
  return { norm, origins }
}

export function normalizeText(text: string): string {
  return normalizeWithMap(text).norm
}

function pinyinKey(text: string): string {
  return pinyin(text, { toneType: 'none', type: 'array' }).join('').toLowerCase()
}

function editDistance(a: string, b: string): number {
  if (a.length < b.length) { const t = a; a = b; b = t }
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current.push(Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)))
    }
    previous = current
  }
  return previous[b.length]
}

function cleanAfterWake(transcript: string, originEnd: number): string {
  let tail = transcript.slice(originEnd)
  const first = tail.search(CONTENT_CHAR)
  if (first < 0) return ''
  tail = tail.slice(first).replace(LEADING_FILLER, '')
  return tail.trim()
}

export function matchWake(transcript: string, phrases: readonly string[], maxLeadingChars = 1): WakeMatch | null {
  const { norm, origins } = normalizeWithMap(transcript)
  for (const phrase of phrases) {
    const target = normalizeText(phrase)
    if (!target || norm.length < target.length) continue
    const targetKey = pinyinKey(target)
    const allowed = targetKey.length >= 8 ? 1 : 0
    const limit = Math.min(maxLeadingChars, norm.length - target.length)
    for (let start = 0; start <= limit; start++) {
      const candidate = norm.slice(start, start + target.length)
      const distance = editDistance(pinyinKey(candidate), targetKey)
      if (distance > allowed) continue
      return { phrase, remainder: cleanAfterWake(transcript, origins[start + target.length - 1]), distance }
    }
  }
  return null
}

/** Also collapse repeated wake phrases such as 大肥鱼大肥鱼。 */
export function matchWakePrefix(transcript: string, phrases: readonly string[], maxLeadingChars = 1): WakeMatch | null {
  const first = matchWake(transcript, phrases, maxLeadingChars)
  if (first === null) return null
  let remainder = first.remainder
  while (remainder.length > 0) {
    const again = matchWake(remainder, phrases, 0)
    if (again === null) break
    remainder = again.remainder
  }
  return { ...first, remainder }
}