import { describe, expect, it } from 'vitest';
import { MultiFieldBM25, PREFIX_LAST_TOKEN } from './bm25';
import type { ChunkMeta } from './chunker';
import { titleMatchBoost } from './fusion';
import { excludedNotePaths, parseQuery } from './query-parser';
import { normalizeKoreanParticle, seekTokenize } from './tokenize';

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

describe('Korean 1-to-1 conservative particle normalization (patch 0007)', () => {
    it('strips unambiguous Korean particles while preserving real nouns and non-Hangul tokens', () => {
        expect(normalizeKoreanParticle('충전소에서')).toBe('충전소');
        expect(normalizeKoreanParticle('주차관리를')).toBe('주차관리');
        expect(normalizeKoreanParticle('입주민들은')).toBe('입주민');
        expect(normalizeKoreanParticle('결과보고서를')).toBe('결과보고서');
        expect(normalizeKoreanParticle('규정으로는')).toBe('규정');

        // Ambiguous 1-syllable endings must NOT be stripped from real nouns.
        expect(normalizeKoreanParticle('입주자대표회의')).toBe('입주자대표회의');
        expect(normalizeKoreanParticle('고속도로')).toBe('고속도로');
        expect(normalizeKoreanParticle('정형외과')).toBe('정형외과');
        expect(normalizeKoreanParticle('어린이')).toBe('어린이');
        expect(normalizeKoreanParticle('경기도')).toBe('경기도');

        // 2-syllable Hangul and non-Hangul tokens stay untouched.
        expect(normalizeKoreanParticle('수도')).toBe('수도');
        expect(normalizeKoreanParticle('검색')).toBe('검색');
        expect(normalizeKoreanParticle('GPU')).toBe('GPU');
        expect(normalizeKoreanParticle('v2.0')).toBe('v2.0');
    });

    it('keeps seekTokenize strictly 1-to-1 with zero bg: tokens', () => {
        expect(seekTokenize('충전소에서 불법주차관리를')).toEqual([
            '충전소에서',
            '불법주차관리를',
        ]);
        expect(seekTokenize('LG 불법주차관리를')).toEqual(['LG', '불법주차관리를']);
        expect(seekTokenize('GPT-4')).toEqual(['GPT', '4', 'GPT4']);
        expect(seekTokenize('theVerge')).toEqual(['theVerge', 'the', 'Verge']);
    });

    it('matches particle-inflected Korean queries and preserves PREFIX_LAST_TOKEN', () => {
        const metas = [
            makeChunk('ev', '전기차 안내'),
            makeChunk('report', '보험 기록'),
            makeChunk('lg', 'LG U+ 안내'),
            makeChunk('other', '승강기 점검'),
        ];
        const bodies = new Map<string, string>([
            ['ev', '전기차 충전소에서 불법주차관리를 강화합니다'],
            ['report', '배상책임 최종 결과보고서를 수령하였습니다'],
            ['lg', 'LG 회선 유지보수 계약 문서입니다'],
            ['other', '101동 승강기 정기점검 일정 안내입니다'],
        ]);
        const bm25 = new MultiFieldBM25().fit(metas, bodies);

        const q1 = bm25.getScores('충전소');
        expect(q1[0]).toBeGreaterThan(0);
        expect(q1[3]).toBe(0);

        const q2 = bm25.getScores('결과보고서');
        expect(q2[1]).toBeGreaterThan(0);
        expect(q2[3]).toBe(0);

        // Balanced coverage on multi-term query ("LG 불법주차관리").
        const { scores: multiScores, coverage: multiCov } = bm25.getScoresWithCoverage(
            'LG 불법주차관리',
            { prefix: PREFIX_LAST_TOKEN },
        );
        expect(multiScores[0]).toBeGreaterThan(0);
        expect(multiScores[2]).toBeGreaterThan(0);
        // Neither partial doc claims > 0.5 coverage when only 1 of 2 terms matched.
        expect(multiCov[0]).toBeCloseTo(0.5, 5);
        expect(multiCov[2]).toBeCloseTo(0.5, 5);

        // PREFIX_LAST_TOKEN works on Korean queries again (no trailing bg: token).
        const { scores: pxScores } = bm25.getScoresWithCoverage('불법주차', {
            prefix: PREFIX_LAST_TOKEN,
        });
        expect(pxScores[0]).toBeGreaterThan(0);
    });

    it('does not falsely exclude sibling Korean notes in negation (-term)', () => {
        const metas = [
            makeChunk('ins', '일반 보험'),
            makeChunk('auto', '자동차보험 안내'),
        ];
        const bodies = new Map<string, string>([
            ['ins', '단지 배상책임 보험 증권입니다'],
            ['auto', '임직원 자동차보험 갱신 내역입니다'],
        ]);
        const parsed = parseQuery('보험 -자동차보험');
        expect(parsed.filters?.exclude).toEqual(['자동차보험']);
        const excluded = excludedNotePaths(
            metas,
            parsed.filters!.exclude!,
            (id) => bodies.get(id),
        );
        expect(excluded.has('auto.md')).toBe(true);
        expect(excluded.has('ins.md')).toBe(false);
    });

    it('does not leak bg token into titleMatchBoost and matches particle-inflected title queries', () => {
        const chunks = [
            makeChunk('충전소', '충전소'),
            makeChunk('불법주차관리', '불법주차관리'),
        ];
        const bgBoost = titleMatchBoost('bg', chunks, 0.5);
        expect(bgBoost[0]).toBe(0);
        expect(bgBoost[1]).toBe(0);

        const particleBoost = titleMatchBoost('충전소에서', chunks, 0.5);
        expect(particleBoost[0]).toBeGreaterThan(0);
        expect(particleBoost[1]).toBe(0);
    });
});
