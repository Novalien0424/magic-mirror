import { Converter } from 'opencc-js/t2cn'
import lexicon from './command-lexicon.json' with { type: 'json' }

let script: ReturnType<typeof Converter> | undefined
let characters: Map<string, string> | undefined
const phrases: Readonly<Record<string, string>> = lexicon.phrases
const foldSyllable = (value: string): string => value.replace(/ing$/u, 'in').replace(/eng$/u, 'en')

/** Deterministic whole-utterance keys, shared by authorization and extraction exclusion.
 * Only the approved tones, script, in/ing and en/eng folds apply. Unknown text
 * stays literal; it never disappears or receives an approximate match.
 */
export function spokenCommandKey(value: string): string {
  characters ??= new Map(Object.entries(lexicon.groups).flatMap(([reading, group]) =>
    [...group].map(character => [character, reading] as const)))
  const text = (script ??= Converter({ from: 't', to: 'cn' }))(value.normalize('NFKC'))
    .replace(/[\p{P}]/gu, mark => /[「」『』“”‘’"'«»]/u.test(mark) ? mark : '')
    .replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1').trim()
  const keys: string[] = []
  for (let index = 0; index < text.length;) {
    const character = String.fromCodePoint(text.codePointAt(index)!)
    let reading = characters.get(character), length = character.length
    for (let size = Math.min(8, text.length - index); size >= 2; size--) {
      const phrase = text.slice(index, index + size)
      if (Object.hasOwn(phrases, phrase)) { reading = phrases[phrase]; length = size; break }
    }
    keys.push(...(reading ? reading.split(' ').map(syllable => `p:${foldSyllable(syllable)}`) : [`x:${character}`]))
    index += length
  }
  return keys.join('|')
}

/** The folded utterance is the phrase itself or continues it at a syllable boundary. */
export function opensWithSpokenPhrase(value: string, phrase: string): boolean {
  const prefix = spokenCommandKey(phrase)
  const key = spokenCommandKey(value)
  return prefix !== '' && (key === prefix || key.startsWith(`${prefix}|`))
}

const SEARCH_LEAD_LIMIT = 6
const NEGATIONS = new Set(['p:bu', 'p:bie', 'p:mei', 'p:wu', 'p:mo', 'p:ben'])
const QUOTES = /^x:[「」『』“”‘’"'«»]$/u
const SEARCH_FILLERS = new Set(['p:yi', 'p:xia', 'p:ba', 'p:a', 'p:ma', 'p:hao', 'p:ne', 'p:o', 'p:kan', 'p:la', 'p:ya', 'p:zhao'])
/** Natural ways to say "look it up online" (owner 2026-11-07: 幫我在雲上找, 幫我再網路上找 and the like). */
const YOUTUBE_PLACES = ['youtube上', 'youtube']
const ONLINE_PLACES = ['雲上', '雲端', '雲端上', '網路上', '網路', '網上', '線上', '上網']
/** Places that can also follow the verb (搜尋網路, 播放YouTube上的…) without sounding like everyday words. */
const VERB_FIRST_PLACES = ['網路', '網路上', '雲端']
const ONLINE_VERBS = ['找', '找找', '搜', '搜尋', '搜索', '查', '查查', '查詢', '尋找', '播放']
let onlineCores: string[][] | undefined
let youtubeCores: string[][] | undefined
let youtubeLeads: Set<string> | undefined
// Spaces from the recognizer (「在 YouTube 上找」) are not words.
const keysOf = (text: string): string[] => spokenCommandKey(text.toLowerCase()).split('|').filter(key => key && key !== 'x: ')

type SearchMatch = 'alone' | 'request' | undefined

function searchCores(places: string[], verbFirst: string[]): string[][] {
  return [...places.flatMap(place => ONLINE_VERBS.map(verb => keysOf(place + verb))),
    ...verbFirst.flatMap(place => ONLINE_VERBS.map(verb => keysOf(verb + place)))]
}

/** An explicit English action, with only natural request lead-ins allowed. */
function englishMediaRequest(value: string) {
  const text = value.normalize('NFKC').toLowerCase().replace(/’/gu, "'").trim()
  const match = /^(?:(?:raven|mirror)[,\s]+)?(?:please[,\s]+)?(?:(?:can|could|would|will) you\s+|help me\s+|i (?:want|would like) you to\s+)?(?:please\s+)?(?:(on youtube)[,\s]+(?:please\s+)?)?(play|watch|listen(?: to)?|search|find|look (?:up|for))\b(?:\s+|$)(.*)$/u.exec(text)
  return match ? { youtube: !!match[1], action: match[2]!, subject: match[3]! } : undefined
}

/** A quoted title or instruction stays content when checking the source and playback verbs. */
function unquotedContent(value: string, boundary = ' · '): string {
  return value.replace(/"[^"]*"|“[^”]*”|‘[^’]*’|«[^»]*»|「[^」]*」|『[^』]*』|(?<![a-z0-9])'[^']*'(?![a-z0-9])/gu, boundary).trim()
}

/** Explicit YouTube source with an opening request verb. The source may precede or follow the subject. */
function englishYoutubePhrase(value: string): SearchMatch {
  const request = englishMediaRequest(value)
  if (!request) return undefined
  const subject = unquotedContent(request.subject).replace(/[.?!\s]+$/u, '')
  if (/\b(?:not|never|no)\s+(?:on|from|using)\s+youtube\b/u.test(subject)) return undefined
  if (request.youtube) return request.subject ? 'request' : 'alone'
  if (/^(?:on\s+|from\s+|(?:a|the)\s+)?youtube(?:\s|$)/u.test(subject)) {
    return /^(?:on\s+|from\s+)?youtube$/u.test(subject) ? 'alone' : 'request'
  }
  if (/\b(?:on|from) youtube(?:$|[\s,.!?])/u.test(subject)) return 'request'
  return undefined
}

/** Explicit YouTube requests qualify for online lookup without a local search. */
export function matchYoutubePhrase(value: string): SearchMatch {
  return youtubeOpening(value, keysOf(value))
}

function youtubeOpening(value: string, keys: string[]): SearchMatch {
  const english = englishYoutubePhrase(value)
  if (english) return english
  youtubeCores ??= searchCores(YOUTUBE_PLACES, YOUTUBE_PLACES)
  youtubeLeads ??= new Set(['', '請', '請你', '幫我', '請幫我', '請你幫我', '可以', '可以幫我', '可不可以',
    '可不可以幫我', '能不能', '能不能幫我', '有沒有辦法', '我要', '我想', '我想要', '幫我再', '請再', '再幫我', '再']
    .flatMap(lead => ['', 'raven', '魔鏡'].flatMap(address => ['', '在', '用'].map(place => keysOf(address + lead + place).join('|')))))
  return matchOnlineOpening(keys, youtubeCores, lead => youtubeLeads!.has(lead.join('|')))
}

/**
 * Online search, deliberately relaxed (owner 2026-11-07). It unlocks when, within the first six
 * syllables (Latin words count once; a lead-in such as 幫我, 幫我再, 請 or 可不可以幫我), the
 * transcript says an online place with a search verb in either order (雲上找, 網路上找, 上網查,
 * 搜尋網路, YouTube上找…) or the avatar's configured phrase (its repeated last character
 * optional, or without its first syllable when three remain). A negation before it (不, 別, 沒,
 * 勿, 莫, 甭; A-not-A questions such as 可不可以 and 有沒有 excepted), a quotation mark, or a later
 * mention does not unlock. Returns 'alone' when only fillers follow (the next turn is covered
 * too), 'request' when a request follows, or undefined.
 */
export function matchSearchPhrase(value: string, phrase: string): 'alone' | 'request' | undefined {
  return matchMediaSource(value, phrase).searchPhrase
}

export function matchMediaSource(value: string, phrase: string): { youtube: SearchMatch; searchPhrase: SearchMatch } {
  const keys = keysOf(value)
  const youtube = youtubeOpening(value, keys)
  if (youtube) return { youtube, searchPhrase: youtube }
  onlineCores ??= searchCores(ONLINE_PLACES, VERB_FIRST_PLACES)
  const phraseKeys = keysOf(phrase)
  const repeated = phraseKeys.length > 1 && phraseKeys.at(-1) === phraseKeys.at(-2)
  const base = repeated ? phraseKeys.slice(0, -1) : phraseKeys
  const configured = !base.length ? [] : base.length - 1 >= 3 ? [base, base.slice(1)] : [base]
  return { youtube, searchPhrase: matchOnlineOpening(keys, [...configured, ...onlineCores]) }
}

function matchOnlineOpening(keys: string[], candidates: string[][], allowedLead?: (keys: string[]) => boolean): SearchMatch {
  const cores = candidates.filter(core => core.length > 1).sort((x, y) => y.length - x.length)
  // Latin words count once toward the lead-in limit.
  const tokens: string[][] = []
  for (const key of keys) {
    const latin = /^x:[\p{Script=Latin}\p{N}]$/u.test(key)
    if (latin && tokens.length && /^x:[\p{Script=Latin}\p{N}]$/u.test(tokens.at(-1)!.at(-1)!)) tokens.at(-1)!.push(key)
    else tokens.push([key])
  }
  for (let token = 0; token <= Math.min(SEARCH_LEAD_LIMIT, tokens.length - 1); token++) {
    const start = tokens.slice(0, token).reduce((sum, group) => sum + group.length, 0)
    const core = cores.find(candidate => candidate.every((key, index) => keys[start + index] === key))
    if (!core) continue
    const lead = keys.slice(0, start)
    if (lead.some(key => QUOTES.test(key))) return undefined
    if (lead.some((key, index) => NEGATIONS.has(key) && !(index > 0 && lead[index - 1] === lead[index + 1]))) return undefined
    if (allowedLead && !allowedLead(lead)) return undefined
    const rest = keys.slice(start + core.length)
    return rest.every(key => SEARCH_FILLERS.has(key)) ? 'alone' : 'request'
  }
  return undefined
}

/** Ways a visitor asks to hear or watch the result (撥放 folds to 播放). Single characters such as
 * 放, 聽, 唱 or 播 alone are not requests: 開放時間, 好不好聽, 演唱會, 播出 (audit 2026-11-08). */
const PLAY_PHRASES = ['播放', '播一下', '播一首', '播首', '播給', '幫我播', '放一下', '放一首', '放首', '放給', '幫我放',
  '來一首', '想聽', '要聽', '聽聽', '聽一下', '唱一首', '唱首', '唱給']
let playKeys: string[][] | undefined
/**
 * Whether the request asks to play what is found (the online-song fallback when the model only
 * answers). A negation in the two syllables before the phrase (不要播放, 先別放給我聽, 不想聽,
 * 要不要聽) does not ask; English counts whole words (play, listen) unless a negation precedes.
 */
export function matchPlayRequest(value: string): boolean {
  playKeys ??= PLAY_PHRASES.map(keysOf)
  // Leave a literal boundary so two halves cannot form a verb across a title.
  const keys = keysOf(unquotedContent(value.normalize('NFKC'), ' | '))
  for (let start = 0; start < keys.length; start++) {
    const phrase = playKeys.find(candidate => candidate.every((key, index) => keys[start + index] === key))
    if (phrase && !keys.slice(Math.max(0, start - 2), start).some(key => NEGATIONS.has(key))) return true
  }
  const request = englishMediaRequest(value)
  if (!request) return false
  if (/^(?:play|watch|listen(?: to)?)$/u.test(request.action)) return true
  return /\b(?:and|then)\s+(?:please\s+)?(?:play|watch|listen to)\s+(?:it|the (?:video|song|result)|one of (?:them|the results))\b/u.test(unquotedContent(request.subject))
}

export function isSpellAttempt(value: string): boolean {
  return opensWithSpokenPhrase(value, '施放咒語')
}
