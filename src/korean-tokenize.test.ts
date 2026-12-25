import { describe, expect, it } from 'vitest';
import { MultiFieldBM25 } from './bm25';
import type { ChunkMeta } from './chunker';
import { koreanDerivedTokens, stripKoreanParticle } from './korean-tokenize';
import { seekTokenize } from './tokenize';

function makeChunk(id: string, title: string): ChunkMeta {
    return {
        chunk_id: id,
        title,
        note_path: `${id}.md`,
        heading_path: [],
        metadata: {
            tags: [],
            aliases: [],
            created: null,
            modified: null,
            properties: {},
        },
        start_line: 1,
        end_line: 2,
    };
}

describe('Korean BM25 derived tokenizer (patch 0006)', () => {
    it('strips common trailing Korean particles while keeping >= 2-syllable stems', () => {
        expect(stripKoreanParticle('충전소에서')).toBe('충전소');
        expect(stripKoreanParticle('주차관리를')).toBe('주차관리');
        expect(stripKoreanParticle('배상책임의')).toBe('배상책임');
        expect(stripKoreanParticle('규정으로는')).toBe('규정');
        expect(stripKoreanParticle('수도')).toBeNull();
        expect(stripKoreanParticle('검색')).toBeNull();
        expect(stripKoreanParticle('GPU')).toBeNull();
        expect(stripKoreanParticle('v2.0')).toBeNull();
    });

    it('emits stem and stem bigrams without polluting canonical derived:false or non-Korean text', () => {
        const canonical = seekTokenize('충전소에서 불법주차관리를', { derived: false });
        expect(canonical).toEqual(['충전소에서', '불법주차관리를']);
        expect(canonical.some((t) => t.startsWith('bg:'))).toBe(false);

        const derived = seekTokenize('충전소에서 불법주차관리를');
        expect(derived).toContain('충전소에서');
        expect(derived).toContain('충전소');
        expect(derived).toContain('불법주차관리를');
        expect(derived).toContain('불법주차관리');
        expect(derived).toContain('bg:충전');
        expect(derived).toContain('bg:전소');
        expect(derived).toContain('bg:불법');
        expect(derived).toContain('bg:주차');
        expect(derived).toContain('bg:관리');
        // Particles must never leak into bigrams.
        expect(derived).not.toContain('bg:에서');
        expect(derived).not.toContain('bg:소를');
        expect(derived).not.toContain('bg:리를');

        // 2-char Hangul query gets its own bigram for compound matching.
        expect(koreanDerivedTokens('주차')).toEqual(['bg:주차']);

        // Non-Korean scripts stay completely unchanged.
        expect(seekTokenize('GPT-4')).toEqual(['GPT', '4', 'GPT4']);
        expect(seekTokenize('theVerge')).toEqual(['theVerge', 'the', 'Verge']);
        expect(seekTokenize('我喜欢').some((t) => t.startsWith('bg:'))).toBe(false);
        expect(seekTokenize('東京のラーメン').some((t) => t.startsWith('bg:'))).toBe(false);
    });

    it('matches particle-inflected and compound Korean nouns in MultiFieldBM25', () => {
        const metas = [
            makeChunk('ev', '전기차 안내'),
            makeChunk('spaced', '주차 안내'),
            makeChunk('other', '승강기 점검'),
        ];
        const bodies = new Map<string, string>([
            ['ev', '전기차 충전소에서 불법주차관리를 강화합니다'],
            ['spaced', '전기차 주차 관리 규정 정리 문서입니다'],
            ['other', '101동 승강기 정기점검 일정 안내입니다'],
        ]);
        const bm25 = new MultiFieldBM25().fit(metas, bodies);

        const q1 = bm25.getScores('충전소');
        expect(q1[0]).toBeGreaterThan(0);
        expect(q1[0]).toBeGreaterThan(q1[2]);

        const q2 = bm25.getScores('주차 관리');
        expect(q2[0]).toBeGreaterThan(0);
        expect(q2[1]).toBeGreaterThan(0);
        expect(q2[2]).toBe(0);

        const q3 = bm25.getScores('불법주차');
        expect(q3[0]).toBeGreaterThan(0);
        expect(q3[2]).toBe(0);

        const q4 = bm25.getScores('주차관리');
        expect(q4[0]).toBeGreaterThan(0);
        expect(q4[1]).toBeGreaterThan(0);
        expect(q4[2]).toBe(0);
    });
});
