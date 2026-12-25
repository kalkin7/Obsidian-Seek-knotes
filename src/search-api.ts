// Pure, read-only public search API helpers for companion plugins
// (e.g. obsidian-vault-search mobile bridge). Isolated here to keep
// src/main.ts minimal for upstream rebases.

import type { ScoredChunk } from './types';

export interface SeekApiSearchOptions {
    topK?: number;
}

export interface SeekApiSearchHit {
    file_path: string;
    score: number;
    content: string;
    snippet: string;
    title: string;
    heading_path: string[];
    start_line: number;
    end_line: number;
    channels: string[];
}

export interface SeekApiSearchResponse {
    version: 1;
    query: string;
    results: SeekApiSearchHit[];
}

export function normalizeApiTopK(
    raw?: number,
    defaultTopK = 10,
    maxTopK = 100,
): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
        return defaultTopK;
    }
    return Math.max(1, Math.min(maxTopK, Math.floor(raw)));
}

export function formatSeekApiResponse(
    query: string,
    results: ScoredChunk[],
): SeekApiSearchResponse {
    const mapped: SeekApiSearchHit[] = results.map((r) => {
        const startLine =
            Number.isFinite(r.start_line) && r.start_line > 0
                ? Math.floor(r.start_line)
                : 1;
        const endLine =
            Number.isFinite(r.end_line) && r.end_line >= startLine
                ? Math.floor(r.end_line)
                : startLine;
        const channels: string[] = ['seek'];
        if ((r.ranking_signals?.dense ?? 0) > 0) channels.push('vector');
        if ((r.ranking_signals?.bm25 ?? 0) > 0) channels.push('body');
        if ((r.ranking_signals?.title_boost ?? 0) > 0) channels.push('title');
        return {
            file_path: r.note_path,
            score: Number.isFinite(r.score) ? r.score : 0,
            content: r.content || r.snippet || '',
            snippet: r.snippet ?? '',
            title: r.displayTitle ?? r.title,
            heading_path: Array.isArray(r.heading_path) ? [...r.heading_path] : [],
            start_line: startLine,
            end_line: endLine,
            channels,
        };
    });
    return { version: 1, query, results: mapped };
}
