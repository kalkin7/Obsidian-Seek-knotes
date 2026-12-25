import { describe, expect, it } from 'vitest';
import { formatSeekApiResponse, normalizeApiTopK } from './search-api';
import type { ScoredChunk } from './types';

function makeScoredChunk(overrides: Partial<ScoredChunk> = {}): ScoredChunk {
    return {
        chunk_id: 'c1',
        title: 'Clean Title',
        content: 'Full chunk content',
        note_path: 'notes/example.md',
        heading_path: ['H1', 'H2'],
        metadata: {
            tags: [],
            aliases: [],
            created: null,
            modified: null,
            properties: {},
        },
        start_line: 12,
        end_line: 24,
        score: 0.87,
        ranking_signals: {
            dense: 0.9,
            bm25: 0.4,
            hybrid: 0.87,
            recency: 0,
            title_boost: 0.1,
            denseRaw: 0.72,
        },
        snippet: 'Short snippet',
        ...overrides,
    };
}

describe('search-api helpers', () => {
    it('normalizes topK with sensible defaults and clamping', () => {
        expect(normalizeApiTopK(undefined)).toBe(10);
        expect(normalizeApiTopK(NaN)).toBe(10);
        expect(normalizeApiTopK(0)).toBe(10);
        expect(normalizeApiTopK(-5)).toBe(10);
        expect(normalizeApiTopK(3.9)).toBe(3);
        expect(normalizeApiTopK(250)).toBe(100);
        expect(normalizeApiTopK(12)).toBe(12);
    });

    it('formats ScoredChunk array into versioned SeekApiSearchResponse', () => {
        const heading = ['Section', 'Sub'];
        const response = formatSeekApiResponse('테스트 질의', [
            makeScoredChunk({
                displayTitle: 'Clean Title (part 2)',
                heading_path: heading,
            }),
            makeScoredChunk({
                chunk_id: 'c2',
                note_path: 'notes/snippet-only.md',
                content: '',
                snippet: 'Fallback snippet text',
                start_line: 0,
                end_line: -3,
                ranking_signals: {
                    dense: 0,
                    bm25: 0.5,
                    hybrid: 0.5,
                    recency: 0,
                    title_boost: 0,
                    denseRaw: 0.1,
                },
            }),
        ]);

        expect(response.version).toBe(1);
        expect(response.query).toBe('테스트 질의');
        expect(response.results).toHaveLength(2);

        const first = response.results[0];
        expect(first.file_path).toBe('notes/example.md');
        expect(first.title).toBe('Clean Title (part 2)');
        expect(first.content).toBe('Full chunk content');
        expect(first.snippet).toBe('Short snippet');
        expect(first.start_line).toBe(12);
        expect(first.end_line).toBe(24);
        expect(first.channels).toEqual(['seek', 'vector', 'body', 'title']);
        expect(first.heading_path).toEqual(['Section', 'Sub']);
        heading.push('Mutated');
        expect(first.heading_path).toEqual(['Section', 'Sub']);

        const second = response.results[1];
        expect(second.file_path).toBe('notes/snippet-only.md');
        expect(second.content).toBe('Fallback snippet text');
        expect(second.start_line).toBe(1);
        expect(second.end_line).toBe(1);
        expect(second.channels).toEqual(['seek', 'body']);
    });
});
