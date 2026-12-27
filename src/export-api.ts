// Pure, read-only companion index export API helpers for companion plugins
// (e.g. obsidian-vault-search K_Notes Mobile publisher). Isolated here to keep
// src/main.ts minimal for upstream rebases.

import type { FileRecord, MetaConfig } from './index-store';
import type { QuantVec } from './quant';
import type { Chunk, ChunkMeta } from './types';

export const SEEK_COMPANION_EXPORT_VERSION = 1;

const MIN_BATCH_SIZE = 128;
const MAX_BATCH_SIZE = 256;
const DEFAULT_BATCH_SIZE = 192;

export interface SeekCompanionExportMeta {
    version: 1;
    pluginVersion: string;
    embeddingDim: number;
    modelId: string;
    revision: string | null;
    chunkerVersion: number;
    lastIndexedAt: string | null;
    files: number;
    chunks: number;
}

export interface SeekCompanionExportChunk {
    chunk_id: string;
    note_path: string;
    title: string;
    heading_path: string[];
    start_line: number;
    end_line: number;
    lexicalOnly: boolean;
    content: string | null;
    vector: Int8Array | null;
    scale: number | null;
}

export interface SeekCompanionExportSnapshot {
    version: 1;
    consistent: boolean;
    meta: SeekCompanionExportMeta;
    filePaths: string[];
    chunks: SeekCompanionExportChunk[];
}

export interface SeekCompanionExportOptions {
    limit?: number;
    batchSize?: number;
    includeBodies?: boolean;
}

export interface SeekExportStoreReader {
    getMeta(): Promise<MetaConfig>;
    listFileRecords(): Promise<FileRecord[]>;
    listAllMeta(): Promise<ChunkMeta[]>;
    getTiersByIds(
        ids: string[],
    ): Promise<Array<{ chunk: Chunk; q: QuantVec; sign: Uint8Array } | null>>;
    getBodiesMap(ids: string[]): Promise<Map<string, string>>;
    listAllEmbeddings(): Promise<{ ids: string[]; vecs: QuantVec[] }>;
}

export interface SeekExportIdentityInput {
    pluginVersion: string;
    modelId: string;
    revision: string | null;
    dim: number;
    chunkerVersion: number;
}

export function normalizeExportBatchSize(raw?: number): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return DEFAULT_BATCH_SIZE;
    }
    return Math.max(MIN_BATCH_SIZE, Math.min(MAX_BATCH_SIZE, Math.round(raw)));
}

export function digestFilePaths(paths: string[]): string {
    const sorted = [...paths].sort();
    let hash = 2166136261;
    for (const p of sorted) {
        for (let i = 0; i < p.length; i++) {
            hash ^= p.charCodeAt(i);
            hash = Math.imul(hash, 16777619) >>> 0;
        }
        hash ^= 0x7c;
        hash = Math.imul(hash, 16777619) >>> 0;
    }
    return `${sorted.length}:${hash.toString(16)}`;
}

function isValidVector(q: unknown, s: unknown, expectedDim: number): q is Int8Array {
    return (
        q instanceof Int8Array &&
        q.length === expectedDim &&
        typeof s === 'number' &&
        Number.isFinite(s) &&
        s > 0
    );
}

/** Build a consistent, read-only snapshot of indexed chunks and int8 vectors
 *  for companion plugins without exposing mutable IndexedDB internals. */
export async function buildCompanionExportSnapshot(
    store: SeekExportStoreReader,
    identity: SeekExportIdentityInput,
    options: SeekCompanionExportOptions = {},
): Promise<SeekCompanionExportSnapshot> {
    const batchSize = normalizeExportBatchSize(options.batchSize);
    const includeBodies = options.includeBodies !== false;
    const expectedDim = identity.dim;

    const metaBefore = await store.getMeta();
    const filesBefore = await store.listFileRecords();
    const allMetaBefore = await store.listAllMeta();

    const filePaths = filesBefore.map((f) => f.note_path);
    const digestBefore = digestFilePaths(filePaths);

    const seenIds = new Set<string>();
    const uniqueMeta: ChunkMeta[] = [];
    for (const row of allMetaBefore) {
        if (!row || typeof row.chunk_id !== 'string' || !row.chunk_id) continue;
        if (seenIds.has(row.chunk_id)) continue;
        seenIds.add(row.chunk_id);
        uniqueMeta.push(row);
    }

    const limit =
        typeof options.limit === 'number' &&
        Number.isFinite(options.limit) &&
        options.limit > 0
            ? Math.floor(options.limit)
            : uniqueMeta.length;
    const selectedMeta = uniqueMeta.slice(0, limit);

    const chunks: SeekCompanionExportChunk[] = [];
    const missingLexBodyIds: string[] = [];
    const missingVectorEntries: SeekCompanionExportChunk[] = [];

    for (let i = 0; i < selectedMeta.length; i += batchSize) {
        const batch = selectedMeta.slice(i, i + batchSize);
        const batchIds = batch.map((m) => m.chunk_id);
        const tiers = await store.getTiersByIds(batchIds);

        for (let j = 0; j < batch.length; j++) {
            const meta = batch[j];
            const tier = tiers[j] ?? null;
            const lexicalOnly = meta.lexicalOnly === true || tier?.chunk?.lexicalOnly === true;

            const startLine =
                Number.isInteger(meta.start_line) && meta.start_line >= 1
                    ? meta.start_line
                    : 1;
            const endLine =
                Number.isInteger(meta.end_line) && meta.end_line >= startLine
                    ? meta.end_line
                    : startLine;

            let vector: Int8Array | null = null;
            let scale: number | null = null;
            if (!lexicalOnly && tier?.q && isValidVector(tier.q.q, tier.q.s, expectedDim)) {
                vector = tier.q.q;
                scale = tier.q.s;
            }

            const content =
                includeBodies && typeof tier?.chunk?.content === 'string'
                    ? tier.chunk.content
                    : null;

            const entry: SeekCompanionExportChunk = {
                chunk_id: meta.chunk_id,
                note_path: meta.note_path,
                title: meta.title,
                heading_path: Array.isArray(meta.heading_path) ? [...meta.heading_path] : [],
                start_line: startLine,
                end_line: endLine,
                lexicalOnly,
                content,
                vector,
                scale,
            };
            if (includeBodies && lexicalOnly && content === null) {
                missingLexBodyIds.push(meta.chunk_id);
            }
            if (!lexicalOnly && vector === null) {
                missingVectorEntries.push(entry);
            }
            chunks.push(entry);
        }
    }

    if (includeBodies && missingLexBodyIds.length > 0) {
        const bodyMap = await store.getBodiesMap(missingLexBodyIds);
        for (const entry of chunks) {
            if (entry.content === null && bodyMap.has(entry.chunk_id)) {
                entry.content = bodyMap.get(entry.chunk_id) ?? null;
            }
        }
    }

    if (missingVectorEntries.length > 0) {
        const allEmb = await store.listAllEmbeddings();
        const embMap = new Map<string, QuantVec>();
        const count = Math.min(allEmb.ids.length, allEmb.vecs.length);
        for (let i = 0; i < count; i++) {
            embMap.set(allEmb.ids[i], allEmb.vecs[i]);
        }
        for (const entry of missingVectorEntries) {
            const vec = embMap.get(entry.chunk_id);
            if (vec && isValidVector(vec.q, vec.s, expectedDim)) {
                entry.vector = vec.q;
                entry.scale = vec.s;
            }
        }
    }

    const metaAfter = await store.getMeta();
    const filesAfter = await store.listFileRecords();
    const allMetaAfter = await store.listAllMeta();
    const digestAfter = digestFilePaths(filesAfter.map((f) => f.note_path));

    const consistent =
        metaBefore.lastIndexedAt === metaAfter.lastIndexedAt &&
        filesBefore.length === filesAfter.length &&
        allMetaBefore.length === allMetaAfter.length &&
        digestBefore === digestAfter;

    return {
        version: SEEK_COMPANION_EXPORT_VERSION,
        consistent,
        meta: {
            version: SEEK_COMPANION_EXPORT_VERSION,
            pluginVersion: identity.pluginVersion,
            embeddingDim: metaBefore.embeddingDim || expectedDim,
            modelId: metaBefore.modelId ?? identity.modelId,
            revision: metaBefore.revision ?? identity.revision,
            chunkerVersion: metaBefore.chunkerVersion ?? identity.chunkerVersion,
            lastIndexedAt: metaBefore.lastIndexedAt ?? null,
            files: filesBefore.length,
            chunks: allMetaBefore.length,
        },
        filePaths,
        chunks,
    };
}
