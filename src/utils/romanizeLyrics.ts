import { Capacitor, CapacitorHttp } from '@capacitor/core';

export type RomanizeDisplayMode = 'romanized' | 'dual' | 'original';

export const ROMANIZE_MODE_KEY = 'auralis_romanize_lyrics';
export const ROMANIZE_CACHE_KEY = 'auralis_romanize_cache_v1';
export const ROMANIZE_MODE_EVENT = 'auralis:romanize-mode-changed';
const MAX_CACHE_ENTRIES = 150;
const CHUNK_CHAR_LIMIT = 1400;
const REQUEST_TIMEOUT_MS = 6000;

export function getRomanizeDisplayMode(): RomanizeDisplayMode {
  try {
    const val = localStorage.getItem(ROMANIZE_MODE_KEY);
    if (val === 'romanized' || val === 'dual' || val === 'original') return val;
  } catch {
    // ignore
  }
  return 'original';
}

export function setRomanizeDisplayMode(mode: RomanizeDisplayMode): void {
  try {
    localStorage.setItem(ROMANIZE_MODE_KEY, mode);
  } catch {
    // ignore
  }
  try {
    window.dispatchEvent(new CustomEvent(ROMANIZE_MODE_EVENT, { detail: mode }));
  } catch {
    // ignore
  }
}

export function cycleRomanizeDisplayMode(current: RomanizeDisplayMode): RomanizeDisplayMode {
  if (current === 'original') return 'romanized';
  if (current === 'romanized') return 'dual';
  return 'original';
}

const URDU_ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const DEVANAGARI_RE = /[\u0900-\u097F]/;
const GURMUKHI_RE = /[\u0A00-\u0A7F]/;
const NON_LATIN_RE =
  /[\u0400-\u04FF\u0600-\u06FF\u0750-\u077F\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\uFB50-\uFDFF\uFE70-\uFEFF]/;

const GLOBAL_COUNTS: Array<[RegExp, string]> = [
  [/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g, 'ur'],
  [/[\u0900-\u097F]/g, 'hi'],
  [/[\u0A00-\u0A7F]/g, 'pa'],
  [/[\u0980-\u09FF]/g, 'bn'],
  [/[\u0B80-\u0BFF]/g, 'ta'],
  [/[\u0C00-\u0C7F]/g, 'te'],
  [/[\u0A80-\u0AFF]/g, 'gu'],
  [/[\u0C80-\u0CFF]/g, 'kn'],
  [/[\u0D00-\u0D7F]/g, 'ml'],
];

export function hasNonLatinScript(text: string): boolean {
  return Boolean(text && NON_LATIN_RE.test(text));
}

export function detectDominantScriptLang(lines: string[]): string {
  const joined = lines.join(' ');
  let bestLang = 'auto';
  let bestCount = 0;
  for (const [re, lang] of GLOBAL_COUNTS) {
    const matches = joined.match(re);
    const count = matches ? matches.length : 0;
    if (count > bestCount) {
      bestCount = count;
      bestLang = lang;
    }
  }
  return bestLang;
}

function hashText(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

interface CacheEntry {
  lines: string[];
  engine: 'google' | 'offline';
  ts: number;
}

type CacheMap = Record<string, CacheEntry>;

function readCache(): CacheMap {
  try {
    const raw = localStorage.getItem(ROMANIZE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as CacheMap) : {};
  } catch {
    return {};
  }
}

function writeCache(map: CacheMap): void {
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_CACHE_ENTRIES) {
      entries.sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
      const trimmed: CacheMap = {};
      for (const [k, v] of entries.slice(0, MAX_CACHE_ENTRIES)) {
        trimmed[k] = v;
      }
      localStorage.setItem(ROMANIZE_CACHE_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(ROMANIZE_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function getCachedRomanization(trackId: string, lines: string[]): string[] | null {
  const key = `${trackId}::${hashText(lines.join('\n'))}`;
  const map = readCache();
  const entry = map[key];
  if (!entry || !Array.isArray(entry.lines) || entry.lines.length !== lines.length) return null;
  entry.ts = Date.now();
  writeCache(map);
  return entry.lines;
}

// ---------------------------------------------------------------------------
// Offline phonetic transliterator (Devanagari, Gurmukhi, Urdu/Perso-Arabic)
// ---------------------------------------------------------------------------

const DEVA_VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri',
  ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'e',
};

const DEVA_MATRAS: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};

const DEVA_CONS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'ng',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h',
  ळ: 'l', क़: 'q', ख़: 'kh', ग़: 'gh', ज़: 'z', ड़: 'r', ढ़: 'rh', फ़: 'f',
};

const DEVA_NUKTA: Record<string, string> = {
  क: 'q', ख: 'kh', ग: 'gh', ज: 'z', ड: 'r', ढ: 'rh', फ: 'f',
};

const GURMUKHI_VOWELS: Record<string, string> = {
  ਅ: 'a', ਆ: 'aa', ਇ: 'i', ਈ: 'ee', ਉ: 'u', ਊ: 'oo', ਏ: 'e', ਐ: 'ai', ਓ: 'o', ਔ: 'au',
};

const GURMUKHI_MATRAS: Record<string, string> = {
  'ਾ': 'a', 'ਿ': 'i', 'ੀ': 'ee', 'ੁ': 'u', 'ੂ': 'oo', 'ੇ': 'e', 'ੈ': 'ai', 'ੋ': 'o', 'ੌ': 'au',
};

const GURMUKHI_CONS: Record<string, string> = {
  ਕ: 'k', ਖ: 'kh', ਗ: 'g', ਘ: 'gh', ਙ: 'ng',
  ਚ: 'ch', ਛ: 'chh', ਜ: 'j', ਝ: 'jh', ਞ: 'ny',
  ਟ: 't', ਠ: 'th', ਡ: 'd', ਢ: 'dh', ਣ: 'n',
  ਤ: 't', ਥ: 'th', ਦ: 'd', ਧ: 'dh', ਨ: 'n',
  ਪ: 'p', ਫ: 'ph', ਬ: 'b', ਭ: 'bh', ਮ: 'm',
  ਯ: 'y', ਰ: 'r', ਲ: 'l', ਵ: 'v', ੜ: 'r', ਸ: 's', ਹ: 'h',
  ਸ਼: 'sh', ਖ਼: 'kh', ਗ਼: 'gh', ਜ਼: 'z', ਫ਼: 'f', ਲ਼: 'l',
};

function romanizeIndicWord(
  word: string,
  vowels: Record<string, string>,
  matras: Record<string, string>,
  cons: Record<string, string>,
  virama: string,
  nasalMarks: string[],
  nuktaChar: string,
  nuktaMap?: Record<string, string>,
): string {
  const chars = Array.from(word);
  let out = '';
  const isConsonant = (c?: string) => Boolean(c && cons[c]);

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];

    if (vowels[ch]) {
      out += vowels[ch];
      continue;
    }

    if (cons[ch]) {
      let base = cons[ch];
      let j = i + 1;
      if (chars[j] === nuktaChar && nuktaMap && nuktaMap[ch]) {
        base = nuktaMap[ch];
        j += 1;
        i = j - 1;
      }
      const after = chars[j];
      if (after === virama) {
        out += base;
        i = j;
      } else if (after && matras[after]) {
        out += base + matras[after];
        i = j;
      } else if (!after || !/[a-z\u0900-\u0a7f]/i.test(after)) {
        // Word-final inherent schwa deletion (e.g. तुम -> tum, दिल -> dil)
        out += base;
      } else if (
        // Medial schwa deletion heuristic before final consonant-end (CVC -> drop middle a)
        isConsonant(after) &&
        !chars[j + 1] &&
        i > 0 &&
        out.length >= 2 &&
        /[aeiou]$/i.test(out)
      ) {
        out += base;
      } else {
        out += `${base}a`;
      }
      continue;
    }

    if (matras[ch]) {
      out += matras[ch];
      continue;
    }

    if (nasalMarks.includes(ch)) {
      const prev = out[out.length - 1] || '';
      out += ch === 'ँ' && i === chars.length - 1 ? 'n' : prev === 'a' && i === chars.length - 1 ? 'n' : 'n';
      continue;
    }

    if (ch === '्' || ch === '੍' || ch === 'ੱ' || ch === '़' || ch === '਼') {
      continue;
    }

    if (ch === '।' || ch === '॥') {
      continue;
    }

    out += ch;
  }
  return out;
}

const URDU_LEXICON: Record<string, string> = {
  دل: 'dil', عشق: 'ishq', محبت: 'mohabbat', پیار: 'pyaar', چاہت: 'chahat',
  تم: 'tum', تمہیں: 'tumhein', تمہارا: 'tumhara', تمہاری: 'tumhari', تمہارے: 'tumhare',
  تیرا: 'tera', تیری: 'teri', تیرے: 'tere', تجھ: 'tujh', تجھے: 'tujhe', تو: 'tu',
  میں: 'main', میرا: 'mera', میری: 'meri', میرے: 'mere', مجھ: 'mujh', مجھے: 'mujhe',
  ہم: 'hum', ہمیں: 'humein', ہمارا: 'humara', ہماری: 'humari', ہمارے: 'humare',
  وہ: 'woh', وہی: 'wahi', یہ: 'yeh', یہی: 'yahi', جو: 'jo', جس: 'jis', اس: 'us', اسی: 'isi',
  ہے: 'hai', ہیں: 'hain', ہوں: 'hoon', ہو: 'ho', تھا: 'tha', تھی: 'thi', تھے: 'the',
  نہیں: 'nahin', نہ: 'na', کیوں: 'kyun', کیا: 'kya', کون: 'kaun', کیسے: 'kaise', کیسا: 'kaisa',
  کبھی: 'kabhi', کہیں: 'kahin', کہاں: 'kahaan', یہاں: 'yahaan', وہاں: 'wahaan', جہاں: 'jahaan',
  خدا: 'khuda', رب: 'rab', دعا: 'dua', صدا: 'sada', وفا: 'wafa', جفا: 'jafa',
  زندگی: 'zindagi', آنکھیں: 'aankhein', آنکھوں: 'aankhon', آنسو: 'aansoo',
  ساتھ: 'saath', پاس: 'paas', دور: 'door', نور: 'noor', سرور: 'suroor',
  خواب: 'khwaab', رات: 'raat', دن: 'din', شام: 'shaam', صبح: 'subah', کل: 'kal', آج: 'aaj',
  یاد: 'yaad', بنا: 'bina', صرف: 'sirf', درد: 'dard', غم: 'gham', خوشی: 'khushi',
  جان: 'jaan', سانس: 'saans', روح: 'rooh', دلبر: 'dilbar', ہمسفر: 'humsafar',
  چاند: 'chaand', تارے: 'taare', پھول: 'phool', بارش: 'baarish', ہوا: 'hawa',
  آسمان: 'aasmaan', زمین: 'zameen', دنیا: 'duniya', موسم: 'mausam', رنگ: 'rang', سنگ: 'sang',
  کوئی: 'koi', سب: 'sab', کچھ: 'kuch', اب: 'ab', جب: 'jab', تب: 'tab', پھر: 'phir', بھی: 'bhi',
  اور: 'aur', پر: 'par', مگر: 'magar', یا: 'ya', کہ: 'ke', کو: 'ko', سے: 'se',
  کا: 'ka', کی: 'ki', کے: 'ke', نے: 'ne', پہ: 'pe', ہی: 'hi',
  گا: 'ga', گی: 'gi', گے: 'ge', رہا: 'raha', رہی: 'rahi', رہے: 'rahe',
  گیا: 'gaya', گئی: 'gayi', گئے: 'gaye', آیا: 'aaya', آئی: 'aayi', آئے: 'aaye',
  اک: 'ik', ایک: 'ek', دو: 'do', ذرا: 'zara', تھوڑا: 'thoda', بہت: 'bahut', ہمیشہ: 'hamesha',
  سن: 'sun', دیکھ: 'dekh', مان: 'maan', جا: 'ja', آ: 'aa', کہہ: 'keh', رہ: 'reh', چل: 'chal',
  مل: 'mil', کھو: 'kho', بھول: 'bhool', چاہے: 'chahe', لگتا: 'lagta', سکتا: 'sakta',
  نام: 'naam', کام: 'kaam', نظر: 'nazar', سفر: 'safar', خبر: 'khabar', اگر: 'agar',
  سچ: 'sach', جھوٹ: 'jhoot', ہنسی: 'hansi', خاموش: 'khamosh', اداس: 'udaas', پیاس: 'pyaas',
  احساس: 'ehsaas', گیت: 'geet', ساز: 'saaz', راز: 'raaz', آواز: 'awaaz',
  دیوانہ: 'deewana', پروانہ: 'parwana', افسانہ: 'afsana', زمانہ: 'zamana', بہانہ: 'bahana',
  سہارا: 'sahara', کنارا: 'kinara', پیارا: 'pyaara', سارا: 'saara', ستارہ: 'sitara', اشارہ: 'ishara',
  دوبارہ: 'dobara', عالم: 'aalam', تیر: 'teer', بے: 'be', ہنسنا: 'hansna', رونا: 'rona',
  مرنا: 'marna', جینا: 'jeena', تیج: 'tez', تیز: 'tez', میٹھا: 'meetha', تنہا: 'tanha',
};

const URDU_LETTERS: Record<string, string> = {
  ا: 'a', آ: 'aa', أ: 'a', إ: 'i', ء: '',
  ب: 'b', پ: 'p', ت: 't', ٹ: 't', ث: 's',
  ج: 'j', چ: 'ch', ح: 'h', خ: 'kh',
  د: 'd', ڈ: 'd', ذ: 'z', ر: 'r', ڑ: 'r', ز: 'z', ژ: 'zh',
  س: 's', ش: 'sh', ص: 's', ض: 'z', ط: 't', ظ: 'z',
  ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ک: 'k', ك: 'k', گ: 'g',
  ل: 'l', م: 'm', ن: 'n', ں: 'n', و: 'o', ہ: 'h', ه: 'h', ھ: 'h',
  ۃ: 't', ۂ: 'e', ی: 'i', ي: 'i', ے: 'e', ئ: 'i',
  '\u064E': 'a', '\u0650': 'i', '\u064F': 'u', '\u0652': '', '\u0651': '',
};

function romanizeUrduWord(raw: string): string {
  const clean = raw.replace(/[\u064B-\u065F\u0670]/g, '').trim();
  if (URDU_LEXICON[clean]) return URDU_LEXICON[clean];
  if (URDU_LEXICON[raw]) return URDU_LEXICON[raw];

  const chars = Array.from(raw);
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (i === 0 && ch === 'و') {
      out += 'w';
    } else if (i === 0 && ch === 'ی') {
      out += 'y';
    } else if (i === 0 && ch === 'ا') {
      out += 'a';
    } else if (URDU_LETTERS[ch] !== undefined) {
      out += URDU_LETTERS[ch];
    } else {
      out += ch;
    }
  }
  return out;
}

export function romanizeLineOffline(line: string): string {
  if (!hasNonLatinScript(line)) return line;

  return line
    .split(/(\s+)/)
    .map((tok) => {
      if (!tok || /^\s+$/.test(tok) || !hasNonLatinScript(tok)) return tok;
      if (DEVANAGARI_RE.test(tok)) {
        return romanizeIndicWord(tok, DEVA_VOWELS, DEVA_MATRAS, DEVA_CONS, '्', ['ं', 'ँ'], '़', DEVA_NUKTA);
      }
      if (GURMUKHI_RE.test(tok)) {
        return romanizeIndicWord(tok, GURMUKHI_VOWELS, GURMUKHI_MATRAS, GURMUKHI_CONS, '੍', ['ਂ', 'ੰ'], '਼');
      }
      if (URDU_ARABIC_RE.test(tok)) {
        // Strip surrounding punctuation so lexicon matches cleanly
        const match = tok.match(/^([^\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]*)(.*?)([^\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]*)$/);
        if (match) {
          return `${match[1]}${romanizeUrduWord(match[2])}${match[3]}`;
        }
        return romanizeUrduWord(tok);
      }
      return tok;
    })
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Primary online transliteration engine (`dt=rm` ONLY — NEVER `dt=t`!)
// ---------------------------------------------------------------------------

async function fetchGoogleDtRm(text: string, sl: string): Promise<string | null> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
    sl,
  )}&tl=en&dt=rm&q=${encodeURIComponent(text)}`;

  let rawData: unknown = null;

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      connectTimeout: REQUEST_TIMEOUT_MS,
      readTimeout: REQUEST_TIMEOUT_MS,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36',
      },
    });
    if (res.status < 200 || res.status >= 300) return null;
    rawData = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  } else {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      rawData = await res.json();
    } finally {
      window.clearTimeout(timer);
    }
  }

  // Strictly extract ONLY src_translit at index [3] of data[0] entries (NEVER entry[0] translation!)
  if (!Array.isArray(rawData) || !Array.isArray(rawData[0])) return null;
  const parts: string[] = [];
  for (const seg of rawData[0]) {
    if (Array.isArray(seg) && typeof seg[3] === 'string' && seg[3].length > 0) {
      parts.push(seg[3]);
    }
  }
  const joined = parts.join('');
  return joined.trim() ? joined : null;
}

async function romanizeChunkStrict(
  chunkLines: string[],
  sl: string,
  depth = 0,
): Promise<{ lines: string[]; usedGoogle: boolean }> {
  if (chunkLines.length === 0) return { lines: [], usedGoogle: true };

  try {
    const translit = await fetchGoogleDtRm(chunkLines.join('\n'), sl);
    if (translit !== null) {
      const split = translit.replace(/\r\n/g, '\n').split('\n');
      if (split.length === chunkLines.length) {
        return {
          lines: split.map((s, i) => {
            const cleaned = s.replace(/\s{2,}/g, ' ').trim();
            return cleaned || romanizeLineOffline(chunkLines[i]);
          }),
          usedGoogle: true,
        };
      }
      // Line-count drift: split chunk in half to preserve exact LRC timestamps
      if (chunkLines.length > 1 && depth < 2) {
        const mid = Math.ceil(chunkLines.length / 2);
        const [left, right] = await Promise.all([
          romanizeChunkStrict(chunkLines.slice(0, mid), sl, depth + 1),
          romanizeChunkStrict(chunkLines.slice(mid), sl, depth + 1),
        ]);
        return {
          lines: [...left.lines, ...right.lines],
          usedGoogle: left.usedGoogle || right.usedGoogle,
        };
      }
    }
  } catch {
    // Fall through to offline phonetic engine
  }

  return {
    lines: chunkLines.map((l) => romanizeLineOffline(l)),
    usedGoogle: false,
  };
}

/**
 * Romanizes an array of lyric lines while keeping exact 1:1 line count (LRC timestamps stay locked).
 * Pure Latin/English lines are left untouched. Uses Google `dt=rm` (`src_translit` index [3] ONLY),
 * with LRU cache (max 150 songs) and instant zero-dependency offline phonetic fallback.
 */
export async function romanizeLyricsLines(
  trackId: string,
  lines: string[],
): Promise<{ lines: string[]; engine: 'cache' | 'google' | 'offline' }> {
  if (lines.length === 0) return { lines: [], engine: 'cache' };
  if (!lines.some((l) => hasNonLatinScript(l))) {
    return { lines, engine: 'cache' };
  }

  const cacheKey = `${trackId}::${hashText(lines.join('\n'))}`;
  const cacheMap = readCache();
  const cached = cacheMap[cacheKey];
  if (cached && Array.isArray(cached.lines) && cached.lines.length === lines.length) {
    cached.ts = Date.now();
    writeCache(cacheMap);
    return { lines: cached.lines, engine: 'cache' };
  }

  const sl = detectDominantScriptLang(lines);
  const resultLines = [...lines];

  // Collect only indices that actually contain non-Latin text
  const pendingIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (hasNonLatinScript(lines[i])) pendingIndices.push(i);
  }

  // Group into ~1,400-char batches
  const chunks: { indices: number[]; texts: string[] }[] = [];
  let curIndices: number[] = [];
  let curTexts: string[] = [];
  let curLen = 0;

  for (const idx of pendingIndices) {
    const txt = lines[idx].replace(/\n/g, ' ').trim();
    const added = txt.length + 1;
    if (curTexts.length > 0 && curLen + added > CHUNK_CHAR_LIMIT) {
      chunks.push({ indices: curIndices, texts: curTexts });
      curIndices = [];
      curTexts = [];
      curLen = 0;
    }
    curIndices.push(idx);
    curTexts.push(txt);
    curLen += added;
  }
  if (curTexts.length > 0) {
    chunks.push({ indices: curIndices, texts: curTexts });
  }

  let anyGoogle = false;
  for (const chunk of chunks) {
    const { lines: out, usedGoogle } = await romanizeChunkStrict(chunk.texts, sl);
    if (usedGoogle) anyGoogle = true;
    for (let j = 0; j < chunk.indices.length; j += 1) {
      resultLines[chunk.indices[j]] = out[j] || lines[chunk.indices[j]];
    }
  }

  // Cache only if Google succeeded (or cache offline result so repeat offline loads are instant)
  cacheMap[cacheKey] = {
    lines: resultLines,
    engine: anyGoogle ? 'google' : 'offline',
    ts: Date.now(),
  };
  writeCache(cacheMap);

  return {
    lines: resultLines,
    engine: anyGoogle ? 'google' : 'offline',
  };
}
