import { withoutCodeReferences } from './grounding'
import { draftLanguage } from './state'

const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
/** Letters that mark a draft as not English wherever they sit in its prose: Chinese, Japanese, Korean, Southeast Asian. */
const ASIAN_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const NON_LATIN_LETTER = /[^\P{L}\p{Script=Latin}]/u
const ENGLISH_WORDS = new Set('and because could from how into please should that the these this translate what which why with without would you your'.split(' '))
const QUOTED_TEXT = /```[\s\S]*?```|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|(?<!\p{L})'[^'\n]*'|‘[^’\n]*’/gu
const CORNER_QUOTES = /「[^」\n]*」|『[^』\n]*』/gu
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const LANGUAGE_HINTS = [
  { locale: 'ja', name: 'Japanese (日本語)', script: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, required: KANA },
  { locale: 'ko', name: 'Korean (한국어)', script: /\p{Script=Hangul}/u },
  { locale: 'th', name: 'Thai (ไทย)', script: /\p{Script=Thai}/u },
  { locale: 'lo', name: 'Lao (ລາວ)', script: /\p{Script=Lao}/u },
  { locale: 'km', name: 'Khmer (ខ្មែរ)', script: /\p{Script=Khmer}/u },
]

type Segment = { segment: string; isWordLike?: boolean }

let wordSegmenter: Intl.Segmenter | null | undefined

export function hasUnspacedScript(text: string): boolean {
  return UNSPACED_SCRIPT.test(text)
}

/** Words and the text between them, as Intl.Segmenter finds them. */
export function segmentWords(text: string): Iterable<Segment> {
  if (wordSegmenter === undefined) {
    wordSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
  }
  return wordSegmenter ? wordSegmenter.segment(text) : roughSegments(text)
}

/** Without Intl.Segmenter: each letter of an unspaced script is a word, other words run to the next space or mark. */
export function roughSegments(text: string): Segment[] {
  const parts = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])[\p{L}\p{N}\p{M}_])+|[^\p{L}\p{N}\p{M}_]+/gu) ?? []
  return parts.map((segment) => ({ segment, isWordLike: /[\p{L}\p{N}]/u.test(segment) }))
}

/** Counts words for the live card, preserving the existing threshold for spaced drafts. */
export function draftWordCount(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  if (!hasUnspacedScript(trimmed)) return trimmed.split(/\s+/).length
  let count = 0
  for (const part of segmentWords(trimmed)) {
    if (part.isWordLike) count++
  }
  return count
}

/** The draft's own prose: code, paths, names and quoted text taken out, and what is left outside corner quotes. */
function proseOf(text: string): { prose: string; outsideQuotes: string } {
  const prose = withoutCodeReferences(text.replace(QUOTED_TEXT, ' '))
  return { prose, outsideQuotes: prose.replace(CORNER_QUOTES, ' ') }
}

/**
 * Whether the draft is written in Latin letters: its prose has no Chinese, Japanese, Korean or Southeast Asian
 * letters, and most of its words are Latin (a Greek letter in a formula leaves an English draft English).
 */
export function readsLatin(text: string): boolean {
  const { outsideQuotes } = proseOf(text)
  if (!NON_LATIN_LETTER.test(outsideQuotes)) return true
  if (ASIAN_LETTER.test(outsideQuotes)) return false
  const words = Array.from(segmentWords(outsideQuotes)).filter(({ isWordLike, segment }) => isWordLike && /\p{L}/u.test(segment))
  return words.filter(({ segment }) => !NON_LATIN_LETTER.test(segment)).length * 2 > words.length
}

/** Name a language from clear cues in the draft prose. Han alone is ambiguous. */
export function draftLanguageHint(text: string): { locale: string; name: string } | undefined {
  const { prose, outsideQuotes } = proseOf(text)
  const outsideWords = outsideQuotes.match(/\p{L}+/gu) ?? []
  if (outsideWords.length && outsideWords.every((word) => /^\p{Script=Latin}+$/u.test(word))) {
    if (outsideWords.some((word) => ENGLISH_WORDS.has(word.toLowerCase())) && draftLanguage(outsideQuotes) === 'en') {
      return { locale: 'en', name: 'English' }
    }
    return
  }
  // Japanese corner quotes often emphasize terms in Japanese prose, and also mark quoted payloads in other languages.
  const surrounding = KANA.test(outsideQuotes) || !outsideWords.length ? prose : outsideQuotes
  const words = Array.from(segmentWords(surrounding))
    .filter(({ isWordLike, segment }) => isWordLike && /\p{L}/u.test(segment))
  const hint = LANGUAGE_HINTS.find(({ script, required }) =>
    (!required || required.test(surrounding)) && words.filter(({ segment }) => script.test(segment)).length > words.length / 2)
  return hint && { locale: hint.locale, name: hint.name }
}
