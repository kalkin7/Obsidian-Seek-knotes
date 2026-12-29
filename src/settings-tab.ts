// Seek's Settings tab. Built from Obsidian `Setting` rows plus a few DOM helpers, styled only
// from theme CSS variables (styles.css). Hidden settings with defaults only (types.ts
// DEFAULT_SETTINGS) are deliberately not surfaced here.

import { parseProgress, type IndexProgress } from './reindex-progress';
import { resumeDone } from './reindex-job';
import { App, PluginSettingTab, Setting, Notice, setIcon } from 'obsidian';
import type SeekPlugin from './main';
import type { IndexStats, ModelStatus } from './main';
import { ACTIVE_MODEL_SPEC } from './model-registry';
import type { AltOpenLocation, Device, SidecarIndexLocation } from './types';
import { DEFAULT_SETTINGS, MATCH_STRENGTH_MIN_NOTES } from './types';
import { activeModelSpec, modelSizeMB } from './model-registry';
import { parseSidecarCustomPath } from './sidecar-path';
import {
    getBackendOverride, setBackendOverride, isWebgpuDemoted, clearWebgpuDemoted, androidWebviewTooOld, ANDROID_MIN_WEBVIEW_FOR_WEBGPU,
    getCpuThreadsOverride, setCpuThreadsOverride, defaultCpuThreads,
    type BackendChoice,
} from './platform';
import { computeNowLine, textOnlySettingDesc, TEXT_ONLY_SETTING_NAME, TEXT_ONLY_RETRY_LABEL, TEXT_ONLY_RETRYING_MSG } from './text-only';
import { enumerateDatePropertyNames } from './prop-types';
import { deviceKindLabel, type ReindexJob } from './reindex-job';

// How long a resume may sit in the pre-embed reconcile before the row says "Resuming…". It is
// usually quick, so this avoids a flash of that label.
const RESUME_LABEL_DELAY_MS = 3000;


// Copy for the line under the reindex progress bar, so a slow CPU run doesn't look like a hang.
// `backend` is the device the model actually loaded on (plugin.activeBackend), not the request.
// Why a device is on CPU belongs to the compute control.
function backendLine(backend: Device | null, engine: 'ort' | 'wgsl' | null = null): string {
    if (backend === null) return '모델 불러오는 중…';
    if (engine === 'wgsl') return 'GPU 인덱싱 중 (Seek 엔진)';
    return backend === 'webgpu' ? 'GPU 인덱싱 중 (WebGPU)' : 'CPU 인덱싱 중';
}

const GITHUB_URL = 'https://github.com/ryan-manor/Obsidian-Seek';
const X_URL = 'https://x.com/tooape';
const DOCS_URL = 'https://publish.obsidian.md/rmm/Seek+Documentation/About+Seek';

// Inline path because Obsidian's bundled Lucide has no X/Twitter icon (see brandLink).
const X_LOGO_PATH = 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z';

// ISO-8601 stamp (YYYY-MM-DD HH:MM) in local time.
function fmtStamp(iso: string): string {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}


// ---- segmented (pill) stages ------------------------------------------------------
type Stage = 'Off' | 'Default' | 'High';

// Stages for navTitleBoost. Default sits where ranking gains level off at the Default search
// strategy; High still helps the keyword-weighted one. Persisted off-grid values snap to the
// nearest stage.
const TITLE_STAGES: Stage[] = ['Off', 'Default', 'High'];
const STAGE_KO: Record<Stage, string> = { Off: '끔', Default: '기본', High: '높음' };
const TITLE_VALUE: Record<Stage, number> = { Off: 0, Default: 0.15, High: 0.25 };
function titleStageOf(v: number): Stage {
    let best: Stage = 'Default';
    for (const stage of TITLE_STAGES) {
        if (Math.abs(TITLE_VALUE[stage] - v) < Math.abs(TITLE_VALUE[best] - v)) best = stage;
    }
    return best;
}

// {recencyEpsilon, recencyHalfLifeDays} stages (see types.ts). ε <= 0 is Off, otherwise the
// nearer stage by ε wins.
//
// High's half-life is SHORTER than Default's on purpose: ε is the budget, but the half-life
// decides how much of it is spent within the age range a query spans, so a longer one makes High
// inert on a dated series. Don't go much shorter than 90 either: fresh notes then outrank topical
// results on queries nothing matches well. High is an opt-in lean, not a tiebreaker.
const RECENCY_VALUE: Record<Stage, { eps: number; hl: number }> = {
    Off: { eps: 0, hl: 180 },
    Default: { eps: 0.04, hl: 180 },
    High: { eps: 0.1, hl: 90 },
};
function recencyStageOf(eps: number): Stage {
    if (eps <= 0) return 'Off';
    return Math.abs(eps - RECENCY_VALUE.Default.eps) <= Math.abs(eps - RECENCY_VALUE.High.eps) ? 'Default' : 'High';
}

// Search strategy maps denseWeight onto two stages. Default reads DEFAULT_SETTINGS so it can't
// drift from the shipped value. Any other persisted value shows as the nearer stage.
type Strategy = 'Default' | 'Keyword weighted';
const STRATEGIES: Strategy[] = ['Default', 'Keyword weighted'];
const STRATEGY_KO: Record<Strategy, string> = { Default: '기본', 'Keyword weighted': '키워드 가중' };
const STRATEGY_FROM_KO: Record<string, Strategy> = { '기본': 'Default', '키워드 가중': 'Keyword weighted' };
const STAGE_FROM_KO: Record<string, Stage> = { '끔': 'Off', '기본': 'Default', '높음': 'High' };
const STRATEGY_VALUE: Record<Strategy, number> = { Default: DEFAULT_SETTINGS.denseWeight, 'Keyword weighted': 0.65 };
function strategyOf(denseWeight: number): Strategy {
    const d = (k: Strategy) => Math.abs(STRATEGY_VALUE[k] - denseWeight);
    return d('Keyword weighted') < d('Default') ? 'Keyword weighted' : 'Default';
}

export class SeekSettingTab extends PluginSettingTab {
    // Async snapshots, loaded once per tab open.
    private stats: IndexStats | null = null;
    private modelStatus: ModelStatus | null = null;
    private loading = false;
    // UI state that must survive the display() re-renders.
    private advancedOpen = false;
    private indexAdvancedOpen = false;
    // Reindex state machine:
    //   running  -> Pause, the pass returns paused -> 'paused'
    //   paused   -> Resume -> 'resuming' (drains the remainder via catch-up)
    //   resuming -> drained -> 'idle'
    private reindexPhase: 'idle' | 'confirm' | 'running' | 'paused' | 'resuming' = 'idle';
    private reindexDone = 0;
    private reindexTotal = 0;
    // Live-progress DOM refs, repointed on each display() so onProgress always paints the
    // current nodes.
    private progressFillEl: HTMLElement | null = null;
    private progressLabelEl: HTMLElement | null = null;
    // Defers the "Resuming…" label, see RESUME_LABEL_DELAY_MS.
    private resumeLabelTimer: number | null = null;
    private progressBackendEl: HTMLElement | null = null;     // "Indexing on GPU/CPU" line under the bar
    private notePart: IndexProgress['part'] = null;   // position inside a large note, while one is embedding
    private resumeProgressed = false;     // first embed progress of the resume has arrived
    private resumeSlow = false;                 // RESUME_LABEL_DELAY_MS elapsed with no resume progress yet
    private pausing = false;            // Pause clicked; waiting for the pass to stop (→ button "Pausing…")
    // A rebuild another device started that this one can continue (reindex-job.ts).
    // Fetched with the other per-open snapshots; null = none / not yet loaded.
    private peerJob: { job: ReindexJob; deviceId: string } | null = null;
    // No byte progress is available for the download.
    private modelDownloading = false;
    // Two-step delete, so a ~100 MB cache wipe can't fire on a single click.
    private modelDeleteConfirm = false;
    private modelDeleting = false;

    constructor(app: App, private plugin: SeekPlugin) {
        super(app, plugin);
    }

    display(): void {
        if (!this.stats && !this.loading) void this.loadData();

        // Adopt the plugin's paused latch if idle, e.g. when the tab is reopened after a pause. A
        // live run or resume already owns the phase.
        if (this.reindexPhase === 'idle' && this.plugin.isIndexPaused) {
            this.reindexPhase = 'paused';
            // A pause restored after a reload has no live counts; take them from the job.
            const job = this.plugin.reindexJob;
            if (job && this.reindexTotal === 0) { this.reindexDone = job.done; this.reindexTotal = job.total; }
        }

        // A rebuild job draining without us (restarted on foreground, or the tab was
        // reopened mid-resume): show it, with its Pause.
        const liveJob = this.plugin.reindexJob;
        if (this.reindexPhase === 'idle' && !this.plugin.isIndexing && liveJob?.state === 'running') {
            this.reindexPhase = 'resuming';
            this.resumeProgressed = true;
            this.reindexDone = liveJob.done;
            this.reindexTotal = liveJob.total;
        }
        this.plugin.onReindexJobProgress = (msg) => this.onJobProgress(msg);

        const { containerEl } = this;
        containerEl.empty();
        containerEl.addClass('seek-settings');

        this.renderIndex(containerEl);
        this.renderRelevance(containerEl);
        this.renderDisplay(containerEl);
        this.renderModel(containerEl);
        this.renderReset(containerEl);
        this.renderAbout(containerEl);
    }

    // All interaction-driven re-renders go through here: display() empties the container, which
    // resets the scroll position and yanks the user away from the control they tapped.
    private rerender(): void {
        const scroller = this.findScroller();
        const top = scroller ? scroller.scrollTop : 0;
        this.display();
        if (scroller) scroller.scrollTop = top;
    }

    // Nearest scrollable ancestor. Detected by overflow, because the container differs between
    // desktop and mobile. Null if nothing scrolls.
    private findScroller(): HTMLElement | null {
        let el: HTMLElement | null = this.containerEl;
        while (el) {
            if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible') return el;
            el = el.parentElement;
        }
        return null;
    }

    // Drop the per-open snapshots so the next open re-fetches.
    hide(): void {
        this.stats = null;
        this.modelStatus = null;
        this.modelDeleteConfirm = false;
        this.resetConfirm = false;
        // Don't let the timer re-render a closed tab. The reindex itself runs on in the plugin.
        this.clearResumeTimer();
        this.plugin.onReindexJobProgress = null;
        if (this.reindexPhase === 'resuming') this.reindexPhase = 'idle';
    }

    private async loadData(): Promise<void> {
        this.loading = true;
        try {
            const [stats, modelStatus, peerJob] = await Promise.all([
                this.plugin.getIndexStats(),
                this.plugin.getModelStatus(),
                this.plugin.findJoinableReindex(),
            ]);
            this.stats = stats;
            this.modelStatus = modelStatus;
            this.peerJob = peerJob;
        } finally {
            this.loading = false;
        }
        this.rerender();
    }

    private get s() { return this.plugin.settings; }
    private save = () => this.plugin.saveSettings();

    // ---- Index ---------------------------------------------------------------------
    private statusState(): 'none' | 'ok' | 'indexing' | 'error' {
        // Paused counts as in progress: coverage is incomplete until the remainder finishes.
        // incrementalWork covers a flush or catch-up drain.
        if (this.plugin.isIndexing || this.plugin.isIndexPaused || this.plugin.incrementalWork
            || this.reindexPhase === 'running' || this.reindexPhase === 'paused' || this.reindexPhase === 'resuming') return 'indexing';
        if (this.plugin.indexHealthState === 'degraded') return 'error';
        if (this.plugin.indexHealthState === 'recovering') return 'indexing';
        if (this.stats && this.stats.files === 0) return 'none';
        return 'ok'; // a 'stale' state is deliberately not derived:
                     // it needs an expensive delta scan, and edits are caught up automatically.
    }

    private renderIndex(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('인덱스').setHeading();

        this.renderStatusCard(containerEl);

        if (this.plugin.indexHealthState === 'degraded') {
            const warn = containerEl.createDiv({ cls: 'seek-inline-warn' });
            warn.setText('Index degraded — search still works but ranking may be off. A full reindex is recommended.');
        }

        // Primary action, so it stays outside the disclosure.
        this.renderReindexRow(containerEl);

        const disc = containerEl.createDiv({ cls: 'seek-disclosure' });
        disc.createSpan({ cls: 'seek-disclosure-chev', text: this.indexAdvancedOpen ? '▾' : '▸' });
        disc.createSpan({ text: 'Advanced settings' });
        disc.onclick = () => { this.indexAdvancedOpen = !this.indexAdvancedOpen; this.rerender(); };

        if (this.indexAdvancedOpen) this.renderIndexAdvanced(containerEl);
    }

    private renderIndexAdvanced(containerEl: HTMLElement): void {
        const adv = containerEl.createDiv({ cls: 'seek-adv' });

        new Setting(adv)
            .setName('Base 파일 인덱싱')
            .setDesc('Obsidian Bases(.base 파일)를 검색 인덱스에 포함합니다. 다음 전체 재인덱싱부터 적용됩니다.')
            .addToggle(t => t.setValue(this.s.indexBases).onChange(async v => { this.s.indexBases = v; await this.save(); }));

        new Setting(adv)
            .setName('제외 폴더 존중')
            .setDesc('Obsidian 설정 → 파일 및 링크 → 제외된 파일(예: Archive)에 있는 파일을 건너뜁니다. 다음 전체 재인덱싱부터 적용됩니다.')
            .addToggle(t => t.setValue(this.s.honorIgnoredFolders).onChange(async v => { this.s.honorIgnoredFolders = v; await this.save(); }));

        new Setting(adv)
            .setName('Seek 추가 제외 폴더')
            .setDesc('Seek 인덱스에서만 제외할 볼트 폴더를 한 줄에 하나씩 입력하세요(예: 9_System/). Obsidian의 제외 파일 설정과 별개이며, 인덱스에서 제외되면 다음 동기화 때 해당 노트가 제거됩니다.')
            .addTextArea(ta => {
                ta.setPlaceholder('9_System/\n9_System/search-benchmark/');
                ta.setValue((this.s.excludedFolders ?? []).join('\n'));
                ta.inputEl.rows = 3;
                ta.inputEl.addEventListener('change', () => {
                    const seen = new Set<string>();
                    const next: string[] = [];
                    for (const raw of ta.getValue().split(/[\r\n,]+/)) {
                        const norm = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
                        if (!norm || seen.has(norm)) continue;
                        seen.add(norm);
                        next.push(norm);
                    }
                    this.s.excludedFolders = next;
                    ta.setValue(next.join('\n'));
                    void this.save().then(() => {
                        this.plugin.requestIndexCatchUp();
                        new Notice(next.length > 0
                            ? 'Seek: 추가 제외 폴더를 저장했습니다. 인덱스에서 제외 대상 노트를 정리합니다.'
                            : 'Seek: 추가 제외 폴더를 비웠습니다.', 6000);
                    });
                });
            });

        // Built as DOM because a setDesc() string renders without line breaks.
        const indexLoc = new Setting(adv).setName('인덱스 위치');
        indexLoc.descEl.createDiv({ text: '동기화되는 인덱스 폴더가 저장되는 위치입니다.' });
        const locList = indexLoc.descEl.createEl('ul', { cls: 'seek-desc-list' });
        const locHidden = locList.createEl('li');
        locHidden.createEl('strong', { text: '숨김(기본값): ' });
        // Literal '.obsidian', NOT vault.configDir: the sidecar is pinned to the default config
        // folder (main.ts DEFAULT_CONFIG_DIR), also for users with a renamed one.
        locHidden.createSpan({ text: `숨겨진 .obsidian 설정 폴더 안에 저장합니다.` });
        const locRoot = locList.createEl('li');
        locRoot.createEl('strong', { text: '볼트 루트: ' });
        locRoot.createSpan({ text: '볼트에 보이는 "Seek Index" 폴더가 생성됩니다. 모바일/태블릿에서 설정 폴더를 따로 지정해 Obsidian Sync를 쓰는 경우에만 선택하세요.' });
        const locCustom = locList.createEl('li');
        locCustom.createEl('strong', { text: '사용자 지정: ' });
        locCustom.createSpan({ text: '볼트 안의 원하는 폴더(예: 9_system/seek-index)를 지정합니다. Seek 파일 전용 폴더를 사용하세요.' });
        indexLoc.descEl.createDiv({ text: 'Seek를 재적재한 뒤 적용됩니다. 기존 사이드카 파일은 가능한 경우 새 폴더로 이동합니다.' });
        indexLoc.addDropdown(dd => dd
            .addOption('config', `숨김(.obsidian, 권장)`)
            .addOption('visible', '볼트 루트 (Seek Index/)')
            .addOption('custom', '볼트 내 사용자 지정 폴더')
            .setValue(this.s.sidecarIndexLocation)
            .onChange(async v => {
                this.s.sidecarIndexLocation = v as SidecarIndexLocation;
                await this.save();
                this.rerender();
                new Notice('Seek: 인덱스 위치가 변경되었습니다. Seek를 재적재하거나 Obsidian를 재시작하면 적용됩니다.', 8000);
            }));

        if (this.s.sidecarIndexLocation === 'custom') {
            new Setting(adv)
                .setName('사용자 지정 인덱스 폴더')
                .setDesc('볼트 기준 상대 경로만 입력하세요. 절대 경로, .., .obsidian은 허용되지 않습니다. 입력란을 벗어나면 저장됩니다.')
                .addText(text => {
                    text.setPlaceholder('9_system/seek-index').setValue(this.s.sidecarIndexCustomPath);
                    text.inputEl.addEventListener('blur', () => {
                        const normalized = parseSidecarCustomPath(text.getValue());
                        if (!normalized) {
                            text.setValue(this.s.sidecarIndexCustomPath);
                            new Notice('Seek: 안전한 볼트 상대 경로를 입력하세요(예: 9_system/seek-index).', 5000);
                            return;
                        }
                        if (normalized === this.s.sidecarIndexCustomPath) return;
                        this.s.sidecarIndexCustomPath = normalized;
                        void this.save().then(() => {
                            new Notice('Seek: 사용자 지정 인덱스 폴더가 저장되었습니다. Seek를 재적재하면 적용됩니다.', 6000);
                        });
                    });
                });
        }
    }

    private renderStatusCard(containerEl: HTMLElement): void {
        const card = containerEl.createDiv({ cls: 'seek-status-card' });

        const STATE: Record<string, { tone: string; label: string }> = {
            none: { tone: 'mid', label: '인덱스 없음' },
            ok: { tone: 'good', label: '최신 상태' },
            indexing: { tone: 'accent', label: '인덱싱 중…' },
            error: { tone: 'bad', label: '인덱스 오류' },
        };
        const state = this.statusState();
        const st = STATE[state];
        // Name the work for an incremental pass, so it can't be mistaken for a full rebuild. A
        // user-driven reindex has its own progress row.
        const work = state === 'indexing' && this.reindexPhase === 'idle'
            ? this.plugin.incrementalWork : null;
        const label = work
            ? `변경된 노트 ${work.files.toLocaleString()}개 인덱싱 중…`
            : st.label;

        const health = card.createDiv({ cls: 'seek-status-health' });
        health.createSpan({ cls: `seek-dot seek-dot-${st.tone}` });
        health.createSpan({ cls: 'seek-status-label', text: label });

        card.createDiv({ cls: 'seek-status-sep' });

        const metric = (value: string, label: string) => {
            const m = card.createDiv({ cls: 'seek-status-metric' });
            m.createDiv({ cls: 'seek-status-value', text: value });
            m.createDiv({ cls: 'seek-status-mlabel', text: label });
        };
        const n = (x: number) => x.toLocaleString();
        if (this.stats) {
            metric(n(this.stats.files), '파일');
            metric(n(this.stats.chunks), '청크');
            const last = card.createDiv({ cls: 'seek-status-metric seek-status-last' });
            if (this.stats.lastFullAt) {
                const dur = this.stats.lastFullDurationMs != null
                    ? ` · ${(this.stats.lastFullDurationMs / 1000).toFixed(1)}s` : '';
                last.createDiv({ cls: 'seek-status-mlabel', text: '마지막 전체 인덱싱' });
                last.createDiv({ cls: 'seek-status-value seek-status-stamp', text: `${fmtStamp(this.stats.lastFullAt)}${dur}` });
                // A catch-up ran since the full reindex.
                if (this.stats.lastUpdatedAt && this.stats.lastUpdatedAt > this.stats.lastFullAt) {
                    last.createDiv({ cls: 'seek-status-updated', text: `업데이트 ${fmtStamp(this.stats.lastUpdatedAt)}` });
                }
            } else if (this.stats.lastUpdatedAt) {
                // No full reindex survives in the log. A catch-up's duration isn't meaningful here.
                last.createDiv({ cls: 'seek-status-mlabel', text: '마지막 업데이트' });
                last.createDiv({ cls: 'seek-status-value seek-status-stamp', text: fmtStamp(this.stats.lastUpdatedAt) });
            } else {
                last.createDiv({ cls: 'seek-status-mlabel', text: '마지막 전체 인덱싱' });
                last.createDiv({ cls: 'seek-status-value seek-status-stamp', text: '없음' });
            }
        } else {
            metric('…', '불러오는 중');
        }
    }

    private renderReindexRow(containerEl: HTMLElement): void {
        if (this.reindexPhase === 'running' || this.reindexPhase === 'resuming') {
            const resuming = this.reindexPhase === 'resuming';
            // "Resuming…" only while the pre-embed reconcile is slow.
            const label = resuming
                ? (this.resumeSlow && !this.resumeProgressed ? 'Resuming…' : 'Indexing…')
                : 'Reindexing…';
            // Progress fills the info side and Pause the control side, so the row reads as one card.
            const setting = new Setting(containerEl);
            setting.settingEl.addClass('seek-progress-setting');
            const row = setting.infoEl.createDiv({ cls: 'seek-progress-row' });
            const head = row.createDiv({ cls: 'seek-progress-head' });
            head.createDiv({ cls: 'setting-item-name', text: label });
            this.progressLabelEl = head.createDiv({ cls: 'seek-progress-count' });
            const bar = row.createDiv({ cls: 'seek-progress-track' });
            this.progressFillEl = bar.createDiv({ cls: 'seek-progress-fill' });
            // Repainted by paintProgress: the model usually isn't loaded at first render, and the
            // row only re-renders on phase changes.
            this.progressBackendEl = row.createDiv({ cls: 'seek-progress-backend' });
            this.paintProgress();
            // Offered for a resume too: Pause always means stop now. "Pausing…" covers
            // the dispatch already on the device.
            setting.addButton(b => {
                b.setButtonText(this.pausing ? '일시중지 중…' : '일시중지');
                if (this.pausing) b.setDisabled(true);
                else b.onClick(() => this.pauseReindex());
            });
            return;
        }
        this.progressFillEl = null;
        this.progressLabelEl = null;
        this.progressBackendEl = null;

        if (this.reindexPhase === 'paused') {
            new Setting(containerEl)
                .setName('인덱싱 일시중지됨')
                .setDesc(`${this.reindexTotal.toLocaleString()}개 노트 중 ${this.reindexDone.toLocaleString()}개 인덱싱 완료. 나머지는 대기 중이며 재개하면 이어서 처리합니다. 일시중지 중 추가/수정한 노트도 자동으로 반영됩니다.`)
                .addButton(b => b.setButtonText('재개').setCta().onClick(() => this.resumeReindex()));
            this.renderReindexNote(containerEl);
            return;
        }

        // Offer to continue another device's rebuild.
        if (this.reindexPhase === 'idle' && this.peerJob) this.renderPeerJob(containerEl, this.peerJob);

        if (this.reindexPhase === 'confirm') {
            new Setting(containerEl)
                .setName('전체 재인덱싱')
                .setDesc('현재 인덱스를 삭제하고 모든 노트를 다시 인덱싱합니다. 볼트 크기에 따라 몇 분 걸릴 수 있으며, 완료 전까지는 다시 인덱싱된 노트만 검색됩니다.')
                .addButton(b => b.setButtonText('취소').onClick(() => { this.reindexPhase = 'idle'; this.rerender(); }))
                .addButton(b => b.setButtonText('삭제 후 재인덱싱').setWarning().onClick(() => this.startReindex()));
            this.renderReindexNote(containerEl);
            return;
        }

        // No index yet, so there is nothing to delete or confirm.
        if (this.statusState() === 'none') {
            new Setting(containerEl)
                .setName('인덱스 구축')
                .setDesc('Seek이 볼트를 검색할 수 있도록 모든 노트를 인덱싱합니다. 큰 볼트에서는 몇 분 걸릴 수 있습니다.')
                .addButton(b => b.setButtonText('인덱스 구축').setCta().onClick(() => this.startReindex()));
            this.renderReindexNote(containerEl);
            return;
        }

        new Setting(containerEl)
            .setName('전체 재인덱싱')
            .setDesc('검색 인덱스 전체를 처음부터 다시 구축합니다.')
            .addButton(b => b.setButtonText('재인덱싱…').setWarning().onClick(() => { this.reindexPhase = 'confirm'; this.rerender(); }));
        this.renderReindexNote(containerEl);
    }

    private renderPeerJob(containerEl: HTMLElement, peer: { job: ReindexJob; deviceId: string }): void {
        const { job } = peer;
        const where = deviceKindLabel(peer.deviceId);
        const verb = job.state === 'paused' ? 'paused' : 'in progress';
        const count = job.total > 0 ? ` ${job.done.toLocaleString()} of ${job.total.toLocaleString()} notes done.` : '';
        new Setting(containerEl)
            .setName(`Reindex ${verb} on ${where}`)
            .setDesc(`A full reindex started on ${where} is ${verb}.${count} Resume it here: notes already indexed there are copied over, and this device indexes the rest. Its own index is replaced.`)
            .addButton(b => b.setButtonText('여기서 재개').setCta().onClick(() => this.joinPeerReindex(peer.job)));
    }

    // Join a peer's rebuild. Runs like a resume; the bar starts from whatever was hydrated.
    private joinPeerReindex(job: ReindexJob): void {
        if (this.reindexPhase !== 'idle') return;
        this.peerJob = null;
        this.reindexTotal = job.total;
        this.reindexDone = 0;
        this.beginResume();
        void this.plugin.joinPeerReindex(job).then(() => this.settleReindex(), () => this.settleReindex());
    }

    // Enter 'resuming'. Progress arrives through plugin.onReindexJobProgress, the same
    // channel a drain restarted in the background uses.
    private beginResume(): void {
        this.resumeProgressed = false;
        this.resumeSlow = false;
        this.pausing = false;
        this.notePart = null;
        this.reindexPhase = 'resuming';
        this.rerender();
        this.clearResumeTimer();
        this.resumeLabelTimer = window.setTimeout(() => {
            this.resumeLabelTimer = null;
            if (this.reindexPhase === 'resuming' && !this.resumeProgressed) {
                this.resumeSlow = true;
                this.rerender();
            }
        }, RESUME_LABEL_DELAY_MS);
    }

    private onJobProgress(msg?: string): void {
        if (this.reindexPhase === 'running' || this.reindexPhase === 'confirm') return;   // startReindex owns those
        if (msg === undefined) {
            // A drain ended. While still resuming with the job live, it was only cut
            // short (search opened, app hidden) and will restart: keep the row.
            const running = this.plugin.reindexJob?.state === 'running' && !this.plugin.isIndexPaused;
            if (this.reindexPhase === 'resuming' && !running) this.settleReindex();
            return;
        }
        const p = parseProgress(msg);
        const job = this.plugin.reindexJob;
        if (!p || !job) return;
        const first = this.reindexPhase !== 'resuming' || !this.resumeProgressed;
        this.reindexPhase = 'resuming';
        this.reindexTotal = job.total;
        this.reindexDone = resumeDone(job, p.files);
        this.notePart = p.part;
        if (first) {
            this.resumeProgressed = true;
            this.resumeSlow = false;
            this.clearResumeTimer();
            this.rerender();
        }
        this.paintProgress();
    }

    // A pass, resume or join returned: show whatever state the plugin is really in.
    private settleReindex(): void {
        this.clearResumeTimer();
        this.pausing = false;
        this.notePart = null;
        const job = this.plugin.reindexJob;
        if (job) { this.reindexDone = job.done; this.reindexTotal = job.total; }
        this.reindexPhase = this.plugin.isIndexPaused ? 'paused'
            : job?.state === 'running' ? 'resuming' : 'idle';
        this.stats = null;
        this.rerender();
        void this.loadData();
    }

    // The OS can kill a phone during this pass, so point phones at syncing an index built on a
    // computer. Shown on every device; tablets handle the build, so the text says "mobile phone".
    private renderReindexNote(containerEl: HTMLElement): void {
        containerEl.createDiv({
            cls: 'seek-hint',
            text: '인덱스를 구축하면 모든 노트를 다시 임베딩하므로 모바일에서는 권장하지 않습니다. 컴퓨터에서 실행하면 완성된 인덱스가 휴대폰으로 자동 동기화됩니다.',
        });
    }

    private startReindex(): void {
        this.reindexTotal = this.plugin.countIndexable();
        this.reindexDone = 0;
        this.notePart = null;
        this.pausing = false;
        this.reindexPhase = 'running';
        this.rerender();

        void this.plugin.runFullReindex({
            skipConfirm: true,
            onProgress: (msg) => {
                const p = parseProgress(msg);
                if (p) { this.reindexDone = p.files; this.notePart = p.part; }
                this.paintProgress();
            },
        }).then(() => this.settleReindex(), () => this.settleReindex());
    }

    // Aborts the running pass or resume, mid-note included. The row turns 'paused' when the pass
    // settles; "Pausing…" covers the moment in between.
    private pauseReindex(): void {
        if ((this.reindexPhase !== 'running' && this.reindexPhase !== 'resuming') || this.pausing) return;
        this.pausing = true;
        this.rerender();
        this.plugin.pauseIndexing();
    }

    // Drains the remainder through the plugin's catch-up. The label stays "Indexing…" unless the
    // reconcile outlasts RESUME_LABEL_DELAY_MS.
    private resumeReindex(): void {
        if (this.reindexPhase !== 'paused') return;
        this.beginResume();
        void this.plugin.resumeIndexing().then(() => this.settleReindex(), () => this.settleReindex());
    }

    private clearResumeTimer(): void {
        if (this.resumeLabelTimer !== null) { window.clearTimeout(this.resumeLabelTimer); this.resumeLabelTimer = null; }
    }

    private paintProgress(): void {
        const pct = this.reindexTotal > 0
            ? Math.min(100, Math.round((this.reindexDone / this.reindexTotal) * 100))
            : 0;
        if (this.progressFillEl) this.progressFillEl.style.width = `${pct}%`;
        if (this.progressLabelEl) {
            this.progressLabelEl.setText(`${this.reindexDone.toLocaleString()} / ${this.reindexTotal.toLocaleString()} notes · ${pct}%`);
        }
        if (this.progressBackendEl) {
            const part = this.notePart ? ` · large note, part ${this.notePart.done.toLocaleString()} of ${this.notePart.total.toLocaleString()}` : '';
            this.progressBackendEl.setText(backendLine(this.plugin.activeBackend, this.plugin.activeEngine) + part);
        }
    }

    // ---- Relevance -----------------------------------------------------------------
    private renderRelevance(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('관련도').setHeading();

        const intro = containerEl.createDiv({ cls: 'seek-rel-intro' });
        intro.createDiv({ cls: 'seek-rel-title', text: 'Seek 순위 결정 방식' });
        intro.createDiv({
            cls: 'setting-item-description',
            text: 'Seek은 개념적 의미와 정확한 키워드를 혼합하며, 최신성과 제목 일치에 보너스를 줄 수 있습니다. 검색 전략은 기본값으로 두는 것을 강력히 권장합니다.',
        });

        this.renderPipeline(containerEl);

        containerEl.createDiv({ cls: 'seek-hint', text: '관련도 변경 사항은 다음 검색부터 적용됩니다.' });

        const disc = containerEl.createDiv({ cls: 'seek-disclosure' });
        disc.createSpan({ cls: 'seek-disclosure-chev', text: this.advancedOpen ? '▾' : '▸' });
        disc.createSpan({ text: '고급 관련도 설정' });
        disc.onclick = () => { this.advancedOpen = !this.advancedOpen; this.rerender(); };

        if (this.advancedOpen) this.renderAdvanced(containerEl);
    }

    private renderPipeline(containerEl: HTMLElement): void {
        const recStage = recencyStageOf(this.s.recencyEpsilon);
        const titleStage = titleStageOf(this.s.navTitleBoost);

        const pipe = containerEl.createDiv({ cls: 'seek-pipe' });
        const box = (text: string, cls = '') => pipe.createDiv({ cls: `seek-pipe-box ${cls}`.trim(), text });
        const arrow = () => pipe.createSpan({ cls: 'seek-pipe-arrow', text: '→' });

        box('Notes');
        arrow();
        // Both branches are neutral; only Keyword weighted elevates Keyword.
        const branch = pipe.createDiv({ cls: 'seek-pipe-branch' });
        branch.createDiv({ cls: 'seek-pipe-box seek-pipe-dense', text: '개념적 의미' });
        const keywordLed = strategyOf(this.s.denseWeight) === 'Keyword weighted';
        branch.createDiv({ cls: `seek-pipe-box seek-pipe-kw${keywordLed ? ' is-elevated' : ''}`, text: '키워드' });
        arrow();
        box('Fusion', 'seek-pipe-fuse');
        arrow();
        // Sub-labels: struck when Off, bold when on, bolder at High.
        const bonus = pipe.createDiv({ cls: 'seek-pipe-box seek-pipe-bonus' });
        bonus.createSpan({ text: '보너스' });
        const subs = bonus.createDiv({ cls: 'seek-pipe-subs' });
        const subLabel = (text: string, stage: Stage) => {
            const cls = stage === 'Off' ? 'is-off' : stage === 'High' ? 'is-high' : 'is-on';
            subs.createSpan({ cls: `seek-pipe-sub ${cls}`, text });
        };
        subLabel('recency', recStage);
        subs.createSpan({ text: ' · ' });
        subLabel('title', titleStage);
        arrow();
        box('Results');
    }

    private renderAdvanced(containerEl: HTMLElement): void {
        const adv = containerEl.createDiv({ cls: 'seek-adv' });

        const strat = new Setting(adv)
            .setName('검색 전략')
            .setDesc('대부분 기본값이 적합합니다. 정확한 용어의 순위가 너무 낮을 때만 키워드 가중치로 바꾸세요.');
        this.addSegmented(strat, STRATEGIES.map(s => STRATEGY_KO[s]), STRATEGY_KO[strategyOf(this.s.denseWeight)], (pick) => {
            void (async () => {
                this.s.denseWeight = STRATEGY_VALUE[STRATEGY_FROM_KO[pick]];
                await this.save();
                this.rerender(); // re-weight the pipeline diagram
                })();
        });

        new Setting(adv)
            .setName('퍼지 매칭')
            .setDesc('약간의 철자 오류가 있어도 키워드 결과를 반환합니다.')
            .addToggle(t => t.setValue(this.s.fuzzyEnabled).onChange(async v => { this.s.fuzzyEnabled = v; await this.save(); }));

        const recStage = recencyStageOf(this.s.recencyEpsilon);
        const rec = new Setting(adv)
            .setName('최신성 보너스')
            .setDesc('선택한 날짜 속성 또는 파일 수정일을 기준으로 최신 노트에 점수 보너스를 줍니다. 회의록이나 수업처럼 반복되는 기록형 노트가 많을 때 권장합니다. 보너스가 꺼져 있어도 날짜는 결과에 표시됩니다.');
        this.addSegmented(rec, ['끔', '기본', '높음'], STAGE_KO[recStage], (pick) => {
            void (async () => {
                const v = RECENCY_VALUE[STAGE_FROM_KO[pick]];
                this.s.recencyEpsilon = v.eps;
                this.s.recencyHalfLifeDays = v.hl;
                await this.save();
                this.rerender(); // update the diagram
            })();
        });
        // Enabled even when recency is Off: the property is also the date on result rows (result-date.ts),
        // and the field orders filter-only searches (browseOrder).
        const dateProps = enumerateDatePropertyNames(this.app);
        if (this.s.recencyKey === 'created' && !dateProps.includes(this.s.createdProp)) dateProps.unshift(this.s.createdProp);
        rec.addDropdown(dd => {
            for (const p of dateProps) dd.addOption(`prop:${p}`, `속성: ${p}`);
            dd.addOption('mtime', '파일 수정 시각');
            dd.setValue(this.s.recencyKey === 'modified' ? 'mtime' : `prop:${this.s.createdProp}`);
            dd.onChange(async v => {
                if (v === 'mtime') { this.s.recencyKey = 'modified'; }
                else { this.s.recencyKey = 'created'; this.s.createdProp = v.slice('prop:'.length); }
                await this.save();
            });
        });

        const title = new Setting(adv)
            .setName('제목 보너스')
            .setDesc('제목에 검색어와 일치하는 단어가 있는 노트에 점수 보너스를 줍니다. 특정 개체나 주제를 다루는 노트가 단순히 언급만 하는 페이지보다 상위에 오르도록 돕습니다.');
        this.addSegmented(title, TITLE_STAGES.map(s => STAGE_KO[s]), STAGE_KO[titleStageOf(this.s.navTitleBoost)], (pick) => {
            void (async () => {
                this.s.navTitleBoost = TITLE_VALUE[STAGE_FROM_KO[pick]];
                await this.save();
                this.rerender(); // update the diagram
            })();
        });

    }

    // ---- Display -------------------------------------------------------------------
    private renderDisplay(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('표시').setHeading();

        // Match strength needs a calibrated corpus: enough notes and a completed full pass. The
        // toggle is always shown, for discoverability, but disabled until then.
        const noteCount = this.app.vault.getMarkdownFiles().length;
        const scoringReady = !!activeModelSpec(this.s).matchScale || noteCount >= MATCH_STRENGTH_MIN_NOTES && (this.stats?.calibrated ?? false);   // a model with its own scale needs neither
        const scoresDesc = scoringReady
            ? 'Shows each result’s Matching %, recency, and title boost on the result row.'
            : noteCount < MATCH_STRENGTH_MIN_NOTES
                ? `Shows each result’s Matching %, recency, and title boost. Needs at least ${MATCH_STRENGTH_MIN_NOTES} indexed notes before scores can be calibrated.`
                : 'Shows each result’s Matching %, recency, and title boost. Available once the index finishes its first full calibration pass.';
        new Setting(containerEl)
            .setName('점수 표시')
            .setDesc(scoresDesc)
            .addToggle(t => t
                .setValue(this.s.showScores)
                .setDisabled(!scoringReady)
                .onChange(async v => { this.s.showScores = v; await this.save(); }));

        new Setting(containerEl)
            .setName('키보드 힌트 바')
            .setDesc('검색 결과 창 하단에 키보드 사용 안내를 표시합니다.')
            .addToggle(t => t.setValue(this.s.showHotkeyHints).onChange(async v => { this.s.showHotkeyHints = v; await this.save(); }));

        // A plain Enter/click always replaces the current tab; this picks where the Cmd/Ctrl
        // alt-open goes. Mobile coerces to a tab in search-modal.ts altOpenTarget.
        const ALT_OPEN_VALUE: Record<string, AltOpenLocation> = {
            'New tab': 'tab', 'New split': 'split', 'New window': 'window',
        };
        const ALT_OPEN_LABEL: Record<AltOpenLocation, string> = {
            tab: 'New tab', split: 'New split', window: 'New window',
        };
        const altOpen = new Setting(containerEl)
            .setName('Cmd/Ctrl로 결과 열기')
            .setDesc('Cmd/Ctrl을 누른 채 클릭하거나 Enter를 누를 때 결과를 여는 위치입니다. 일반 클릭/Enter는 항상 현재 탭에서 엽니다.');
        this.addSegmented(altOpen, Object.keys(ALT_OPEN_VALUE), ALT_OPEN_LABEL[this.s.altOpenLocation], (pick) => {
            void (async () => {
                this.s.altOpenLocation = ALT_OPEN_VALUE[pick];
                await this.save();
                this.rerender(); // repaint the active pill
            })();
        });
    }

    // ---- Model & performance -------------------------------------------------------
    private renderModel(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('모델 및 성능').setHeading();

        // Per device (localStorage), never synced. See platform.ts resolveDevice.
        const computeLabel: Record<BackendChoice, string> = { auto: '자동', wasm: 'CPU 강제', webgpu: 'WebGPU 강제' };
        const labelToChoice: Record<string, BackendChoice> = { '자동': 'auto', 'CPU 강제': 'wasm', 'WebGPU 강제': 'webgpu' };
        const textOnly = this.plugin.textOnlyState;
        const compute = new Setting(containerEl)
            .setName('연산 방식')
            .setDesc('이 기기에서 임베딩 모델을 실행하는 방식입니다(다른 기기와 동기화되지 않음). 자동은 지원되는 경우 내장 WebGPU 엔진으로 GPU에서 실행하고 아니면 CPU로 전환합니다. GPU 강제는 자동이 GPU를 쓰지 않는 경우에도 시도합니다. 다음 모델 로드 시 적용됩니다. 이 설정 변경은 권장하지 않습니다. '
                + computeNowLine(this.plugin.activeBackend, textOnly !== null)
                + (getBackendOverride() === 'auto' && androidWebviewTooOld()
                    ? ` 이 기기에서 GPU를 쓰려면 Android System WebView ${ANDROID_MIN_WEBVIEW_FOR_WEBGPU} 이상이 필요해 CPU로 동작합니다. Play Store에서 업데이트하면 인덱싱이 훨씬 빨라집니다.`
                    : ''));
        this.addSegmented(compute, ['자동', 'CPU 강제', 'WebGPU 강제'], computeLabel[getBackendOverride()], (pick) => {
            setBackendOverride(labelToChoice[pick]);
            // Text-only: the choice is the user asking for another try, so make it now.
            if (this.plugin.textOnlyState || this.plugin.textOnlyRetrying) void this.plugin.retryModelLoad({ again: true }).then(() => this.rerender());
            this.rerender(); // forcing WebGPU clears a sticky demote; reflect it
        });

        // Per device (localStorage), never synced: CPU thread count depends on the machine.
        const cpuThreadsMax = Math.max(1, Math.min(64, Math.floor(window.navigator?.hardwareConcurrency || 4)));
        const cpuThreadsSetting = new Setting(containerEl)
            .setName('CPU 인덱싱 스레드 수')
            .setDesc(`이 기기에서 CPU로 모델을 실행할 때 사용할 스레드 수입니다(동기화되지 않음). 비워 두면 자동(이 PC: ${defaultCpuThreads()}, 최대 ${cpuThreadsMax})입니다. 낮추면 다른 앱에 CPU 여유를 주고, 높이면 인덱싱이 빨라집니다. 다음 모델 로드 시 적용됩니다(지금 적용하려면 Seek 재적재).`);
        cpuThreadsSetting.addText(t => {
            const input = t.inputEl;
            input.type = 'number';
            input.min = '1';
            input.max = String(cpuThreadsMax);
            input.step = '1';
            input.style.width = '7em';
            t.setPlaceholder(`Auto (${defaultCpuThreads()})`);
            const saved = getCpuThreadsOverride();
            t.setValue(saved > 0 ? String(saved) : '');
            input.addEventListener('change', () => {
                const raw = t.getValue().trim();
                if (!raw) {
                    setCpuThreadsOverride(0);
                    t.setValue('');
                    new Notice(`Seek: CPU 인덱싱 스레드를 자동(${defaultCpuThreads()})으로 설정했습니다. 다음 모델 로드 시 적용됩니다.`, 6000);
                    return;
                }
                const n = Number(raw);
                if (!Number.isFinite(n) || n < 1) {
                    new Notice('Seek: 1 이상의 스레드 수를 입력하거나, 자동으로 두려면 비워 두세요.', 6000);
                    const cur = getCpuThreadsOverride();
                    t.setValue(cur > 0 ? String(cur) : '');
                    return;
                }
                const clamped = Math.max(1, Math.min(cpuThreadsMax, Math.round(n)));
                if (clamped !== Math.round(n)) new Notice(`Seek: 이 PC에서는 CPU 스레드를 최대 ${cpuThreadsMax}개로 제한합니다.`, 6000);
                setCpuThreadsOverride(clamped);
                t.setValue(String(clamped));
                new Notice('Seek: CPU 인덱싱 스레드 수를 저장했습니다. 다음 모델 로드 시 적용됩니다.', 6000);
            });
        });

        if (textOnly) {
            new Setting(containerEl)
                .setName(TEXT_ONLY_SETTING_NAME)
                .setDesc(textOnlySettingDesc(textOnly))
                .addButton(b => b.setButtonText(TEXT_ONLY_RETRY_LABEL).setCta().onClick(async () => {
                    b.setDisabled(true).setButtonText(TEXT_ONLY_RETRYING_MSG);
                    const ok = await this.plugin.retryModelLoad();
                    new Notice(ok ? 'Seek: 검색 모델을 불러왔습니다. 전체 검색이 복구되었습니다.' : 'Seek: 검색 모델을 여전히 불러오지 못했습니다. 키워드 전용 검색이 유지됩니다.', 6000);
                    this.rerender();
                }));
        }

        if (isWebgpuDemoted()) {
            new Setting(containerEl)
                .setName('이 기기에서 충돌 후 WebGPU 비활성화됨')
                .setDesc('GPU 인덱싱 중 Obsidian가 두 번 연속 종료되어 이 기기의 자동 모드가 CPU로 동작합니다(느리지만 결과는 동일). OS 업데이트 후 등에 초기화하여 GPU를 다시 시도할 수 있습니다.')
                .addButton(b => b.setButtonText('초기화 후 WebGPU 재시도').setWarning().onClick(() => {
                    clearWebgpuDemoted();
                    new Notice('Seek: 이 기기에서 WebGPU를 다시 활성화했습니다. 다음 모델 로드 시 적용됩니다.', 6000);
                    if (this.plugin.textOnlyState || this.plugin.textOnlyRetrying) void this.plugin.retryModelLoad({ again: true }).then(() => this.rerender());
                    this.rerender();
                }));
        }

        this.renderModelStatus(containerEl);
    }

    private get modelSizeMB(): number { return modelSizeMB(activeModelSpec(this.s)); }

    private renderModelStatus(containerEl: HTMLElement): void {
        const ms = this.modelStatus;
        const row = new Setting(containerEl).setName('임베딩 모델');

        if (this.modelDownloading) {
            const desc = row.descEl;
            desc.createSpan({ cls: 'seek-spinner' });
            desc.createSpan({ text: ` 다운로드 중… (약 ${this.modelSizeMB} MB, Obsidian를 열어 두세요)` });
            return;
        }

        if (this.modelDeleting) {
            const desc = row.descEl;
            desc.createSpan({ cls: 'seek-spinner' });
            desc.createSpan({ text: ' 모델 삭제 중…' });
            return;
        }

        const downloaded = ms?.downloaded ?? false;
        const desc = row.descEl;
        const dot = desc.createSpan({ cls: `seek-dot seek-dot-${downloaded ? 'good' : 'mid'}` });
        dot.setCssStyles({ marginRight: '6px' });
        if (ms?.bundled) {
            // The model ships in the plugin folder and syncs with the vault: nothing to
            // download or delete from here.
            if (downloaded) {
                const modelMB = this.stats?.modelMB;
                const sizeText = modelMB != null ? ` · ${Math.round(modelMB)} MB` : '';
                desc.createSpan({ text: `플러그인 폴더에 있음${sizeText} · 볼트와 동기화됨.` });
                desc.createDiv({ cls: 'seek-faint seek-model-id', text: `${ms.name} · ${ms.dim}-dim` });
                this.renderModelCredit(desc);
            } else {
                desc.createSpan({ text: '모델 파일이 아직 플러그인 폴더에 없습니다. 동기화 중일 수 있습니다.' });
            }
            return;
        }
        if (downloaded) {
            // null where the platform does not report per-cache usage (iOS): omit the size.
            const modelMB = this.stats?.modelMB;
            const sizeText = modelMB != null ? ` · ${Math.round(modelMB)} MB` : '';
            desc.createSpan({ text: `다운로드됨${sizeText} · 디스크에 저장됨.` });
            if (ms) desc.createDiv({ cls: 'seek-faint seek-model-id', text: `${ms.name} · ${ms.dim}-dim` });
            this.renderModelCredit(desc);
            // Deleting forces a re-download on the next search, so it takes two clicks.
            if (this.modelDeleteConfirm) {
                row.addButton(b => b.setButtonText('취소').onClick(() => { this.modelDeleteConfirm = false; this.rerender(); }));
                row.addButton(b => b.setButtonText('모델 삭제').setWarning().onClick(() => this.deleteModel()));
            } else {
                row.addButton(b => b.setButtonText('삭제').setWarning().onClick(() => { this.modelDeleteConfirm = true; this.rerender(); }));
            }
        } else {
            desc.createSpan({ text: `다운로드 안 됨 · 첫 검색 시 약 ${this.modelSizeMB} MB를 받습니다.` });
            row.addButton(b => b.setButtonText('지금 다운로드').setCta().onClick(() => this.downloadModel()));
        }
    }

    private renderModelCredit(desc: HTMLElement): void {
        const c = ACTIVE_MODEL_SPEC.credit;
        if (!c) return;
        const line = desc.createDiv({ cls: 'seek-faint' });
        line.appendText('Based on ');
        line.createEl('a', { text: c.model, href: c.url });
        line.appendText(` by ${c.author} (${c.changes}). License: `);
        line.createEl('a', { text: c.license, href: c.licenseUrl });
        line.appendText('.');
    }

    private downloadModel(): void {
        this.modelDownloading = true;
        this.rerender();
        void this.plugin.prewarmModel().catch(() => { /* logged and announced by ensureModelLoaded */ }).finally(() => {
            this.modelDownloading = false;
            this.modelStatus = null;
            this.rerender();
            void this.loadData();
        });
    }

    private deleteModel(): void {
        this.modelDeleteConfirm = false;
        this.modelDeleting = true;
        this.rerender();
        void this.plugin.deleteModel().then(() => {
            new Notice(`Seek: 임베딩 모델을 삭제했습니다. 다음 검색 시 다시 다운로드합니다(약 ${this.modelSizeMB} MB).`, 6000);
        }).catch((e) => {
            new Notice(`Seek: 모델 삭제 실패: ${e instanceof Error ? e.message : String(e)}`, 8000);
        }).finally(() => {
            this.modelDeleting = false;
            this.modelStatus = null;
            this.rerender();
            void this.loadData();
        });
    }

    // ---- Diagnostics + Reset --------------------------------------------------------
    private renderReset(containerEl: HTMLElement): void {
        // Before the reset-confirm early return below, so the report button is always visible.
        new Setting(containerEl).setName('진단').setHeading();
        new Setting(containerEl)
            .setName('로깅 보고서')
            .setDesc('인덱싱, 검색, 모델 로드, 오류에 대한 진단 보고서(seek-report.md)를 생성합니다. 문제 보고 시 공유하세요. 노트 내용은 포함되지 않습니다.')
            .addButton(b => b.setButtonText('로깅 보고서 생성').onClick(() => void this.plugin.openLoggingReport()));

        new Setting(containerEl)
            .setName('보고서 익명화')
            .setDesc('보고서의 노트 경로, 제목, 검색어를 익명 토큰으로 바꿉니다. 같은 노트는 같은 토큰을 유지하므로 시간·오류 분석이 가능합니다. 검색 관련도 문제를 보고할 때만 끄세요.')
            .addToggle(t => t.setValue(this.s.redactReport).onChange(async v => {
                this.s.redactReport = v;
                await this.save();
            }));

        new Setting(containerEl).setName('초기화').setHeading();
        if (this.resetConfirm) {
            new Setting(containerEl)
                .setName('기본값으로 초기화')
                .setDesc('모든 Seek 설정을 기본값으로 되돌립니다. 인덱스는 재구축되지 않습니다.')
                .addButton(b => b.setButtonText('취소').onClick(() => { this.resetConfirm = false; this.rerender(); }))
                .addButton(b => b.setButtonText('설정 초기화').setWarning().onClick(async () => {
                    // Compute is per-device localStorage, not part of data.json, so it is untouched.
                    Object.assign(this.s, DEFAULT_SETTINGS);
                    this.resetConfirm = false;
                    await this.save();
                    new Notice('Seek: 설정을 기본값으로 되돌렸습니다. 인덱스는 재구축되지 않았습니다.', 6000);
                    this.rerender();
                }));
            return;
        }
        new Setting(containerEl)
            .setName('기본값으로 초기화')
            .setDesc('모든 Seek 설정을 원래 값으로 되돌립니다.')
            .addButton(b => b.setButtonText('초기화…').onClick(() => { this.resetConfirm = true; this.rerender(); }));
    }
    private resetConfirm = false;

    // ---- About ---------------------------------------------------------------------
    private renderAbout(containerEl: HTMLElement): void {
        const about = containerEl.createDiv({ cls: 'seek-about' });
        const left = about.createDiv({ cls: 'seek-about-left' });
        left.createSpan({ cls: 'seek-about-name', text: 'Seek' });
        left.createSpan({ cls: 'seek-about-ver', text: `v${this.plugin.manifest.version}` });
        left.createSpan({ cls: 'seek-about-by', text: '제작: Ryan Manor' });

        const links = about.createDiv({ cls: 'seek-about-links' });
        const link = (href: string, icon: string, label: string) => {
            const a = links.createEl('a', { cls: 'seek-about-ic', href, attr: { 'aria-label': label, title: label } });
            setIcon(a, icon);
        };
        link(DOCS_URL, 'book-open', 'Seek Documentation');
        link(GITHUB_URL, 'github', 'Repository on GitHub');
        this.brandLink(links, X_URL, X_LOGO_PATH, '0 0 24 24', 'On X');
    }

    // An icon link drawn from an inline SVG path. createElementNS makes it a real <svg>, which the
    // `.seek-about-ic svg` rule sizes, and currentColor tints it like the setIcon glyphs.
    private brandLink(parent: HTMLElement, href: string, pathD: string, viewBox: string, label: string): void {
        const a = parent.createEl('a', { cls: 'seek-about-ic', href, attr: { 'aria-label': label, title: label } });
        const ns = 'http://www.w3.org/2000/svg';
        const svg = activeDocument.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', viewBox);
        svg.setAttribute('fill', 'currentColor');
        const path = activeDocument.createElementNS(ns, 'path');
        path.setAttribute('d', pathD);
        svg.appendChild(path);
        a.appendChild(svg);
    }

    // ---- shared: segmented (pill) control ------------------------------------------
    private addSegmented(setting: Setting, opts: string[], selected: string, onPick: (o: string) => void): void {
        const seg = setting.controlEl.createDiv({ cls: 'seek-seg' });
        for (const o of opts) {
            const b = seg.createEl('button', { cls: 'seek-seg-opt', text: o });
            if (o === selected) b.addClass('is-active');
            b.onclick = () => onPick(o);
        }
    }
}
