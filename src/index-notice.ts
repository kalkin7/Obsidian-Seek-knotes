// Copy and policy for the index-state warning, shared by the toast (main.ts) and the search
// modal banner. identity.ts decides whether the index is stale; this decides what to say.
//   - 'version', peer index syncing: info, no action. This device heals from the peer.
//   - 'version', no peer: warn, with a button to Settings. Only a reindex recovers it.
//   - 'peer-ahead': a peer's sidecar has a newer chunkerVersion than this build can read. The
//     fix is updating Seek, so there is no reindex button.
//   - 'drift' (has its own settings affordance) and null: silent.

export type DegradedReason = 'version' | 'drift' | 'peer-ahead' | null;
export type IndexHealth = 'healthy' | 'recovering' | 'degraded';

export interface IndexBannerSpec {
    message: string;
    // 'info' = no action needed, 'warn' = action needed. Drives the banner's color.
    tone: 'info' | 'warn';
    showAction: boolean;
}

export const INDEX_STALE_MSG = 'Seek이 볼트를 재인덱싱해야 합니다. 완료 전까지는 키워드만 검색될 수 있습니다.';
export const INDEX_SYNCING_MSG = '다른 기기의 최신 인덱스를 동기화 중입니다. 도착 전까지는 키워드만 검색될 수 있습니다.';
// A phone on the CPU with most of the vault still to index (main.ts withoutHeldNotes).
export const INDEX_SLOW_CPU_MSG = 'Seek: 이 기기에서는 GPU를 사용할 수 없어 인덱싱이 느립니다. 시간 여유가 있을 때 설정에서 시작하거나, 데스크톱에서 인덱싱 후 동기화하세요.';
export const INDEX_PEER_AHEAD_MSG = '다른 기기에 최신 인덱스가 있습니다. 이 기기의 Seek를 업데이트하세요.';
// Shown (rate-limited) when commits fail with QuotaExceededError. The un-committed files stay
// dirty, so catch-up heals them once space frees up; the copy promises only that.
export const INDEX_QUOTA_MSG = 'Seek: 기기 저장 공간이 부족해 일부 노트를 인덱싱하지 못했습니다. 공간을 확보하면 자동으로 따라잡습니다.';

// peerSyncPending = a peer's current-version sidecar is present but not fully synced. Don't
// infer this from health === 'recovering': local drift recovery sets that too, and would
// falsely claim "syncing from another device" on a single-device vault.
export function indexBannerSpec(health: IndexHealth, reason: DegradedReason, peerSyncPending = false): IndexBannerSpec | null {
    if (reason === 'peer-ahead') return { message: INDEX_PEER_AHEAD_MSG, tone: 'warn', showAction: false };
    if (reason !== 'version') return null;
    if (peerSyncPending) return { message: INDEX_SYNCING_MSG, tone: 'info', showAction: false };
    if (health === 'degraded') return { message: INDEX_STALE_MSG, tone: 'warn', showAction: true };
    // Local drift recovery over a version-stale index: silent. The stale banner returns on the
    // next poll.
    return null;
}
