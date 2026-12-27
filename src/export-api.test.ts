import { describe, expect, it } from 'vitest';
import {
    SEEK_COMPANION_EXPORT_VERSION,
    buildCompanionExportSnapshot,
    normalizeExportBatchSize,
    type SeekExportStoreReader,
} from './export-api';
import type { Chunk, ChunkMeta } from './types';

function makeVec(seed: number, dim = 384): Int8Array {
    const arr = new Int8Array(dim);
    for (let i = 0; i < dim; i++) arr[i] = ((i * 3 + seed) % 100) - 50;
    return arr;
}

function makeChunkMeta(id: string, notePath: string, lexicalOnly = false): ChunkMeta {
    return {
        chunk_id: id,
        title: notePath,
        note_path: notePath,
        heading_path: ['H1'],
        metadata: { tags: [], aliases: [], created: null, modified: null, properties: {} },
        start_line: 1,
        end_line: 5,
        ...(lexicalOnly ? { lexicalOnly: true } : {}),
    };
}

function makeFakeStore(opts: {
    metas: ChunkMeta[];
    tiers: Record<string, { chunk: Chunk; q: { q: Int8Array; s: number }; sign: Uint8Array } | null>;
    bodies?: Record<string, string>;
    allEmbeddings?: { ids: string[]; vecs: Array<{ q: Int8Array; s: number }> };
    mutateAfter?: boolean;
}): SeekExportStoreReader {
    let fileReads = 0;
    const baseFiles = [...new Set(opts.metas.map((m) => m.note_path))].map((p) => ({
        note_path: p,
        mtimeMs: 1000,
        chunk_ids: opts.metas.filter((m) => m.note_path === p).map((m) => m.chunk_id),
    }));

    return {
        getMeta: async () => ({
            embeddingDim: 384,
            lastIndexedAt: '2026-12-27T00:00:00Z',
            schemaVersion: 2,
            modelId: 'test-model',
            revision: 'rev-1',
            chunkerVersion: 12,
        }),
        listFileRecords: async () => {
            fileReads++;
            if (opts.mutateAfter && fileReads > 1) {
                return [
                    ...baseFiles,
                    { note_path: 'new-file.md', mtimeMs: 2000, chunk_ids: [] },
                ];
            }
            return baseFiles;
        },
        listAllMeta: async () => opts.metas,
        getTiersByIds: async (ids) => ids.map((id) => opts.tiers[id] ?? null),
        getBodiesMap: async (ids) => {
            const out = new Map<string, string>();
            for (const id of ids) {
                if (opts.bodies && id in opts.bodies) out.set(id, opts.bodies[id]);
            }
            return out;
        },
        listAllEmbeddings: async () => opts.allEmbeddings ?? { ids: [], vecs: [] },
    };
}

const IDENTITY = {
    pluginVersion: '1.3.4',
    modelId: 'test-model',
    revision: 'rev-1',
    dim: 384,
    chunkerVersion: 12,
};

describe('export-api helpers', () => {
    it('clamps batchSize between 128 and 256', () => {
        expect(normalizeExportBatchSize(undefined)).toBe(192);
        expect(normalizeExportBatchSize(10)).toBe(128);
        expect(normalizeExportBatchSize(500)).toBe(256);
        expect(normalizeExportBatchSize(150)).toBe(150);
    });

    it('supports limit sampling, lexicalOnly body hydration, and { ids, vecs } fallback', async () => {
        const v1 = makeVec(1);
        const v3 = makeVec(3);
        const metas = [
            makeChunkMeta('c1', '8_Wiki/a.md'),
            makeChunkMeta('c2', '2_Notes/lex.md', true),
            makeChunkMeta('c3', '1_Journal/daily/2026-12-16.md'),
        ];
        const store = makeFakeStore({
            metas,
            tiers: {
                c1: { chunk: { ...metas[0], content: '본문1' }, q: { q: v1, s: 0.01 }, sign: new Uint8Array(48) },
                c2: null,
                c3: null,
            },
            bodies: { c2: '키워드 전용 본문' },
            allEmbeddings: {
                ids: ['c3'],
                vecs: [{ q: v3, s: 0.02 }],
            },
        });

        const limited = await buildCompanionExportSnapshot(store, IDENTITY, { limit: 2 });
        expect(limited.version).toBe(SEEK_COMPANION_EXPORT_VERSION);
        expect(limited.consistent).toBe(true);
        expect(limited.chunks).toHaveLength(2);
        expect(limited.chunks[0].content).toBe('본문1');
        expect(limited.chunks[0].vector).toBe(v1);
        expect(limited.chunks[1].lexicalOnly).toBe(true);
        expect(limited.chunks[1].content).toBe('키워드 전용 본문');
        expect(limited.chunks[1].vector).toBeNull();

        const full = await buildCompanionExportSnapshot(store, IDENTITY);
        expect(full.chunks).toHaveLength(3);
        expect(full.chunks[2].vector).toBe(v3);
        expect(full.chunks[2].scale).toBe(0.02);
    });

    it('flags consistent=false when file records change mid-export', async () => {
        const v1 = makeVec(1);
        const metas = [makeChunkMeta('c1', '8_Wiki/a.md')];
        const store = makeFakeStore({
            metas,
            tiers: {
                c1: { chunk: { ...metas[0], content: '본문' }, q: { q: v1, s: 0.01 }, sign: new Uint8Array(48) },
            },
            mutateAfter: true,
        });

        const snapshot = await buildCompanionExportSnapshot(store, IDENTITY);
        expect(snapshot.consistent).toBe(false);
    });
});
