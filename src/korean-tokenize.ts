// Pure Korean BM25 recall enhancer for Seek's additive derived-token stream.
// Isolated from src/tokenize.ts so upstream rebases stay minimal.
//
// Operates ONLY on pure Hangul tokens (zero effect on English, Chinese Han,
// Japanese Kana, numbers, or mixed identifiers) and ONLY when seekTokenize's
// `derived` option is true (canonical `derived: false` callers are unchanged).

export const KOREAN_TOKENIZER_REV = 1;

const PURE_HANGUL_3_PLUS = /^[가-힣]{3,}$/;
const PURE_HANGUL_2_PLUS = /^[가-힣]{2,}$/;

// Longest-first Korean particles and common polite endings.
const KOREAN_SUFFIXES: readonly string[] = [
    // 3-char suffixes
    '에서는', '에서도', '에서만',
    '으로는', '으로도', '으로만',
    '에게는', '에게도', '에게서',
    '로부터', '까지는', '까지도',
    '부터는', '부터도', '이라는',
    '이라고', '하면서', '합니다',
    '됩니다', '입니다',
    // 2-char suffixes
    '에서', '으로', '에게', '한테', '부터', '까지',
    '보다', '처럼', '만큼', '마저', '조차', '밖에',
    '이나', '이며', '이고', '이라',
    '하고', '하는', '되는', '했다', '된다', '이다', '한다', '였다',
    '들의', '들은', '들을', '들이', '들도', '들에',
    // 1-char suffixes
    '은', '는', '이', '가', '을', '를', '의', '에', '와', '과', '도', '만', '로', '들',
];

/**
 * Strip one trailing Korean particle/ending when the remaining stem is at
 * least 2 Hangul syllables. Returns null when no safe strip applies.
 */
export function stripKoreanParticle(token: string): string | null {
    if (!PURE_HANGUL_3_PLUS.test(token)) return null;
    for (const suffix of KOREAN_SUFFIXES) {
        if (token.endsWith(suffix) && token.length - suffix.length >= 2) {
            return token.slice(0, token.length - suffix.length);
        }
    }
    return null;
}

/**
 * Additive derived tokens for a single pure-Hangul segment:
 * 1) particle-stripped stem (when different from the canonical piece)
 * 2) Hangul 2-grams (`bg:..`) computed over the stem (or piece if unstripped)
 *    so particles never pollute bigrams and 2-char nouns match compound words.
 */
export function koreanDerivedTokens(piece: string): string[] {
    if (!PURE_HANGUL_2_PLUS.test(piece)) return [];
    const out: string[] = [];
    const seen = new Set<string>([piece]);
    const push = (tok: string) => {
        if (!seen.has(tok)) {
            seen.add(tok);
            out.push(tok);
        }
    };

    const stem = stripKoreanParticle(piece);
    if (stem) push(stem);

    const base = stem ?? piece;
    for (let i = 0; i <= base.length - 2; i++) {
        push(`bg:${base.slice(i, i + 2)}`);
    }
    return out;
}
