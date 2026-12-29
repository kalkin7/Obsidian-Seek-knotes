// Text-only search: the last rung of the engine ladder (iframe-runner.ts seekLadder), used
// when neither WebGPU nor ONNX Runtime WASM can load the model, or its download failed.
//   - Search: keyword ranking over the index as it stands; the query is not embedded
//     (search.ts setTextOnly).
//   - New and edited notes stay pending and keep their previous chunks until a load succeeds.
//     Deletes, renames and sidecar hydrates still apply. Never store anything in place of a
//     vector.
//   - It ends on Retry, a change of the compute setting, the next app start (not persisted) or,
//     after a failed download, an automatic retry (main.ts retryAfterNetwork).
// This file is the pure half (policy and copy).

import type { ModelSpec } from './model-registry';

// Only models with the full ladder take this rung. For granite and EG2 a failed load is
// reported in the modal and the query does not run.
export function textOnlyFallback(spec: Pick<ModelSpec, 'engine'>): boolean {
    return spec.engine === 'jina';
}

export interface TextOnlyState {
    // The load error, as thrown: both rungs' causes when both were tried.
    error: string;
    // Epoch ms of the failed load.
    since: number;
    // The download failed, not the device: retried by itself (main.ts retryAfterNetwork).
    network: boolean;
}

// From downloadModelFiles in iframe-runner.ts, or the runtime's CDN import (Chrome, WebKit).
export function isNetworkFailure(error: string, online: boolean): boolean {
    return !online || /model download failed \(|dynamically imported module|Importing a module script failed/.test(error);
}

// Automatic retries per session. Each can restart a 130 MB file, so they are capped and
// spaced: at once the first time (a phone unlocked mid-download), then 1, 2, 4, 8 minutes.
export const NETWORK_RETRY_MAX = 5;
export function networkRetryDelayMs(tries: number): number {
    return tries === 0 ? 0 : 60_000 * 2 ** (tries - 1);
}

export const TEXT_ONLY_BANNER_MSG = '키워드 검색 전용: 이 기기에서 검색 모델을 불러오지 못했습니다.';
export const NETWORK_BANNER_MSG = '키워드 검색 전용: 검색 모델 다운로드가 완료되지 않았습니다.';
export const NETWORK_NOTICE = 'Seek: 검색 모델을 다운로드하지 못해 지금은 키워드 전용 검색입니다. 온라인 상태가 되거나 앱을 다시 열면 재시도합니다.';
export const TEXT_ONLY_RETRY_LABEL = '재시도';
export const TEXT_ONLY_RETRYING_MSG = '검색 모델 불러오는 중…';
export const TEXT_ONLY_NOTICE = 'Seek: 검색 모델을 불러오지 못해 지금은 키워드 전용 검색입니다. 검색 창이나 설정에서 재시도하세요.';
export const TEXT_ONLY_INDEX_BLOCKED = 'Seek: 인덱싱에는 검색 모델이 필요하지만 로드되지 않았습니다. 먼저 설정에서 모델을 재시도하세요.';
export const TEXT_ONLY_SETTING_NAME = '키워드 검색 전용';

// One line per rung for Settings, from the child's combined error
// ('model load failed on both paths — webgpu: A || wasm: B'), or the whole message
// when only one rung ran (Force CPU, the post-crash demotion).
export function textOnlyReasons(error: string): string[] {
    const m = /webgpu: ([\s\S]*?) \|\| wasm: ([\s\S]*)$/.exec(error);
    const tidy = (s: string): string => s.replace(/^(Error: )+/, '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (m) return [`GPU: ${tidy(m[1])}`, `CPU: ${tidy(m[2])}`];
    return [tidy(error)];
}

export function textOnlySettingDesc(state: TextOnlyState): string {
    const why = state.network ? '검색 모델을 다운로드하지 못했습니다' : '이 기기에서 검색 모델을 불러오지 못했습니다';
    return why + ', 그래서 지금은 키워드만 검색됩니다. '
        + '새 노트와 수정한 노트는 모델이 로드되면 인덱싱되며, 다른 데이터는 손실되지 않습니다. '
        + textOnlyReasons(state.error).join(' · ');
}

// For the Compute row in Settings: the loaded backend, not the requested one.
export function computeNowLine(backend: 'webgpu' | 'wasm' | null, textOnly: boolean): string {
    if (textOnly) return '현재: 모델을 불러오지 못해 키워드 전용 검색 중입니다.';
    if (backend === 'webgpu') return '현재: GPU에서 실행 중입니다.';
    if (backend === 'wasm') return '현재: CPU에서 실행 중입니다.';
    return '현재: 모델이 로드되지 않았습니다.';
}
