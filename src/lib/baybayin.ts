/**
 * Baybayin helpers for the Customs & Cultures pages.
 *
 * Glyphs are built from Unicode code points (Tagalog block, U+1700–U+171F,
 * plus the shared Philippine punctuation U+1735–U+1736) so the source stays
 * readable and every letter can be checked against the Unicode chart.
 */

export const CONSONANTS = {
  k: 0x1703,
  g: 0x1704,
  ng: 0x1705,
  t: 0x1706,
  d: 0x1707,
  n: 0x1708,
  p: 0x1709,
  b: 0x170a,
  m: 0x170b,
  y: 0x170c,
  r: 0x170d,
  l: 0x170e,
  w: 0x170f,
  s: 0x1710,
  h: 0x1711,
} as const;

export const VOWELS = { a: 0x1700, e: 0x1701, i: 0x1701, o: 0x1702, u: 0x1702 } as const;

export const MARK_I = 0x1712; // kudlit above: e / i
export const MARK_U = 0x1713; // kudlit below: o / u
export const VIRAMA = 0x1714; // krus-kudlit: no vowel
export const PAMUDPOD = 0x1715; // pamudpod: no vowel (alternative)
export const ARCHAIC_RA = 0x171f;
export const SINGLE_BAR = 0x1735;
export const DOUBLE_BAR = 0x1736;

export const ch = (cp: number) => String.fromCodePoint(cp);
export const hex = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

type Consonant = keyof typeof CONSONANTS;
type Vowel = keyof typeof VOWELS;

function tokens(word: string): string[] {
  const w = word.toLowerCase().replace(/'/g, '').replace(/j/g, 'dy');
  const out: string[] = [];
  for (let i = 0; i < w.length; ) {
    if (w.startsWith('ng', i)) {
      out.push('ng');
      i += 2;
    } else {
      out.push(w[i]);
      i += 1;
    }
  }
  return out;
}

/**
 * Write one word (Filipino spelling) in baybayin.
 * style 'modern' writes bare consonants with the krus-kudlit;
 * style 'old' leaves them out and writes r with the da letter, as before 1620.
 */
export function toBaybayin(word: string, style: 'modern' | 'old' = 'modern'): string {
  const t = tokens(word);
  let s = '';
  for (let i = 0; i < t.length; ) {
    const x = t[i];
    if (x in VOWELS) {
      s += ch(VOWELS[x as Vowel]);
      i += 1;
      continue;
    }
    if (!(x in CONSONANTS)) throw new Error(`No baybayin letter for "${x}" in "${word}"`);
    const base = (x === 'r' && style === 'old' ? 'd' : x) as Consonant;
    const next = t[i + 1];
    if (next !== undefined && next in VOWELS) {
      s += ch(CONSONANTS[base]);
      if (next === 'e' || next === 'i') s += ch(MARK_I);
      else if (next === 'o' || next === 'u') s += ch(MARK_U);
      i += 2;
    } else {
      if (style === 'modern') s += ch(CONSONANTS[base]) + ch(VIRAMA);
      i += 1;
    }
  }
  return s;
}

/** Write a phrase word by word, keeping spaces between words. */
export const writePhrase = (phrase: string, style: 'modern' | 'old' = 'modern') =>
  phrase
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => toBaybayin(w.replace(/[,.;:!?]/g, ''), style))
    .join(' ');

export type ReadingPart = { text: string; silent: boolean };

/**
 * Split a phrase for display beside old-style baybayin: letters the old way
 * leaves unwritten (a consonant with no vowel after it) are marked silent,
 * so the reader can see what they would fill in from memory.
 */
export function oldReading(phrase: string): ReadingPart[] {
  const parts: ReadingPart[] = [];
  const push = (text: string, silent: boolean) => {
    const last = parts[parts.length - 1];
    if (last && last.silent === silent) last.text += text;
    else parts.push({ text, silent });
  };
  const isVowel = (c: string) => 'aeiou'.includes(c.toLowerCase());
  const isLetter = (c: string) => /[a-z]/i.test(c);
  for (let i = 0; i < phrase.length; ) {
    const c = phrase[i];
    if (!isLetter(c)) {
      push(c, false);
      i += 1;
      continue;
    }
    if (isVowel(c)) {
      push(c, false);
      i += 1;
      continue;
    }
    const len = phrase.slice(i, i + 2).toLowerCase() === 'ng' ? 2 : 1;
    const unit = phrase.slice(i, i + len);
    let j = i + len;
    while (phrase[j] === "'") j += 1;
    const next = phrase[j];
    push(unit, !(next !== undefined && isVowel(next)));
    i += len;
  }
  return parts;
}
