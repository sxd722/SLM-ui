import type { ArkUIGenerationResult, ArkUINode, ArkUIRenderPlan, CompareGenerationResult, GenerationMetrics } from '../arkui/arkui-engine';
import type { QwenOrchestratorCompareResult, QwenOrchestratorFallbackResult } from '../orchestrator/qwen-orchestrator';
import { renderConfigForPrefab, titleForPrefab, defaultToolForPrefab } from '../prefab/prefab-render-metadata';
import type { RenderConfig } from '../prefab/prefab-render-metadata';
import type { OrchestrationItem, PrefabGenerationResult, PrefabRenderPlan, ToolCallResult } from '../prefab/prefab-engine';
import type { HypothesisCompareResult, UIStructureGenerationResult } from '../structure/structure-engine';
import type { GeneratedA2UICase } from '../inference/types';
import { enqueueReactPrefab, mountReactPrefabIslands, resetReactPrefabFrame, unmountReactPrefabIslands } from '../prefab-react/island-manager';
import { reactPrefabIds } from '../prefab-react/registry';
import type { PrefabActionRequest, PrefabContentPlan, ContentDataset } from '../prefab-react/types';

// Dual-model semantic screen response shape (mirrors the engine's output).
interface ModelScreenColumn {
  status: string;
  profile: string;
  model: string;
  backend?: string;
  modelElapsedMs: number;
  intentSummary: string;
  primaryPrefabId: string | null;
  prefabIds: string[];
  selectedTools: string[];
  contentFieldIds: string[];
  rawOutput: string;
}
interface ModelScreenApiResponse {
  record: {
    qwenScreen: ModelScreenColumn;
    glmScreen: ModelScreenColumn;
    comparison: { samePrimaryPrefab: boolean; sameSelectedTools: boolean; sameSlotKeys: boolean; sameContentFieldIds: boolean; disagreementLabels: string[] };
    templateGap: { gapType: string; suggestedPrefabId: string | null; confidence: number; evidence: string[] };
    trainingTarget: { targetSource: string; labels: string[] };
  };
  persistedPaths: string[];
  errors: string[];
}

interface AppState {
  apiBase: string;
  profile: string;
  prompt: string;
  busy: boolean;
  qwenBusy: boolean;
  fallbackBusy: boolean;
  phase: 'idle' | 'qwen-local' | 'fallback' | 'done' | 'error';
  phaseStartedAt?: number;
  elapsedSeconds: number;
  apiHealth: 'checking' | 'ok' | 'error';
  apiHealthMessage: string;
  qwenTrace: Array<{ stage: string; path?: string; status?: number; elapsedMs?: number; message?: string }>;
  requestPromptSnapshot?: string;
  resultPromptSnapshot?: string;
  resultStale: boolean;
  status: string;
  error: string;
  result?: PrefabGenerationResult;
  compareResult?: HypothesisCompareResult;
  qwenResult?: QwenOrchestratorCompareResult;
  chatPrompt: string;
  chatBusy: boolean;
  toolBusyIndex?: number;
  chatLog: Array<{ role: 'user' | 'assistant' | 'system'; text: string }>;
  // Dual-model semantic screen (Qwen3.5 2B + GLM-5.1 comparison / template-gap /
  // training-target observation layer). Fire-and-forget; never blocks rendering.
  modelScreenResult?: ModelScreenApiResponse;
  modelScreenBusy: boolean;
  modelScreenError: string;
}

const state: AppState = {
  apiBase: 'http://127.0.0.1:8787',
  profile: 'qwen35_2b_orchestrator',
  prompt: '会议期间帮我开启1.5小时免打扰，只允许家人来电',
  busy: false,
  qwenBusy: false,
  fallbackBusy: false,
  phase: 'idle',
  elapsedSeconds: 0,
  apiHealth: 'checking',
  apiHealthMessage: 'checking local endpoint...',
  qwenTrace: [],
  resultStale: false,
  status: '',
  error: '',
  chatPrompt: '用 JSON 简短回答：我想播放耳机音乐应该匹配哪个 prefab？',
  chatBusy: false,
  chatLog: [{ role: 'system', text: '左下角可直接测试当前选中的端侧模型，观察原始输出能力。' }],
  modelScreenBusy: false,
  modelScreenError: ''
};

const root = document.getElementById('app');
if (!root) throw new Error('missing #app root');

const UI_REVISION = 'qwen-progressive-diagnostics-20260615-1';
let currentRequestId = '';
let fallbackAbortController: AbortController | undefined;
let phaseTimer: number | undefined;
// Live DND countdown intervals, tracked so every render() rebuild clears them
// before the owning DOM nodes are replaced — otherwise detached-card timers
// keep ticking and mutate orphaned elements / drift state.
const dndCountdownTimers = new Set<ReturnType<typeof setInterval>>();

render();
void probeApiHealth();

function render(): void {
  // Clear any live DND countdowns before rebuilding the DOM; their closure-
  // bound card elements are about to be replaced.
  for (const timer of dndCountdownTimers) clearInterval(timer);
  dndCountdownTimers.clear();
  unmountReactPrefabIslands();
  resetReactPrefabFrame();
  root!.innerHTML = `
    <main class="shell">
      <aside class="sidebar">
        <div class="brand">SLM-ui Prefab GenUI</div>
        <p class="hint">端侧模型负责意图、模板和槽位；最终 UI 由确定性 React Prefab 渲染。</p>
        ${renderRoute()}
        ${renderDebug()}
      </aside>
      <section class="workspace">
        <div class="lab">
          <div class="lab-title">
            <div>
              <h1>Prompt Lab</h1>
              <p>prompt/context -> local orchestrator -> PrefabRenderPlan -> React Prefab</p>
            </div>
            <span class="badge">${escapeHtml(state.profile)}</span>
          </div>
          <textarea id="prompt">${escapeHtml(state.prompt)}</textarea>
          <div class="controls">
            <input id="apiBase" value="${escapeHtml(state.apiBase)}" />
            <select id="profile">
              ${['qwen35_2b_orchestrator', 'qwen05b_orchestrator', 'glm51_orchestrator', 'glm4_flash_orchestrator', 'qwen35_2b_prefab', 'qwen05b_prefab', 'glm51_api', 'gpt_api'].map((profile) => `<option value="${profile}" ${profile === state.profile ? 'selected' : ''}>${profile}</option>`).join('')}
            </select>
            <button id="generate" ${state.qwenBusy ? 'disabled' : ''}>${state.qwenBusy ? `Running ${localModelLabel(state.profile)}...` : state.fallbackBusy ? 'Generate New UI' : 'Generate Prefab UI'}</button>
            <button id="resetState" class="secondary" ${state.qwenBusy || state.fallbackBusy ? '' : ''}>Reset UI State</button>
          </div>
          ${renderRuntimeStatus()}
          ${state.status ? `<div class="success">${escapeHtml(state.status)}</div>` : ''}
          ${state.error ? `<div class="error">${escapeHtml(state.error)}</div>` : ''}
        </div>
        ${renderCompare()}
        ${renderModelScreenPanel()}
      </section>
      ${renderChat()}
    </main>
  `;
  bindEvents();
  mountReactPrefabIslands(root!);
}

function bindEvents(): void {
  document.getElementById('prompt')?.addEventListener('input', (event) => {
    const nextPrompt = (event.target as HTMLTextAreaElement).value;
    state.prompt = nextPrompt;
    if (!state.qwenBusy && !state.fallbackBusy && state.result && state.resultPromptSnapshot !== nextPrompt) {
      state.result = undefined;
      state.compareResult = undefined;
      state.qwenResult = undefined;
      state.resultStale = true;
      state.phase = 'idle';
      state.status = 'Prompt changed. Generate again to update the rendered UI.';
      state.qwenTrace = [
        {
          stage: 'prompt:changed',
          message: promptSnippet(nextPrompt)
        }
      ];
      render();
    }
  });
  document.getElementById('apiBase')?.addEventListener('input', (event) => {
    state.apiBase = (event.target as HTMLInputElement).value;
    state.apiHealth = 'checking';
    state.apiHealthMessage = 'api base changed; health not checked yet';
  });
  document.getElementById('profile')?.addEventListener('change', (event) => {
    state.profile = (event.target as HTMLSelectElement).value;
    render();
  });
  document.getElementById('generate')?.addEventListener('click', () => {
    void generatePrefab();
  });
  document.getElementById('resetState')?.addEventListener('click', () => {
    resetUiState();
  });
  document.getElementById('chatInput')?.addEventListener('input', (event) => {
    state.chatPrompt = (event.target as HTMLInputElement).value;
  });
  document.getElementById('chatSend')?.addEventListener('click', () => {
    void sendChat();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tool-index]').forEach((button) => {
    button.addEventListener('click', () => {
      void refreshTool(Number(button.dataset.toolIndex));
    });
  });
  // HarmonyOS DND widget interactions (toggle / settings / live countdown)
  document.querySelectorAll<HTMLElement>('[data-dnd-card]').forEach((card) => {
    let countdownTimer: ReturnType<typeof setInterval> | null = null;
    const subtitle = card.querySelector<HTMLElement>('[data-dnd-subtitle]');
    const timeEl = card.querySelector<HTMLElement>('[data-dnd-time]');
    const barEl = card.querySelector<HTMLElement>('[data-dnd-bar]');
    const durLabel = card.querySelector<HTMLElement>('[data-dnd-duration-label]');
    const setDurLabel = card.querySelector<HTMLElement>('[data-dnd-set-duration]');
    const allowLabel = card.querySelector<HTMLElement>('[data-dnd-allowed-label]');
    const allowIc = card.querySelector<HTMLElement>('[data-dnd-allowed-ic]');
    const range = card.querySelector<HTMLInputElement>('[data-dnd-range]');

    const fmt = (sec: number): string => {
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      if (h > 0) return `${h}时 ${m}分`;
      return `${m}分 ${s}秒`;
    };
    const allowedIcHtml = (g: string): string => g === 'all' ? iconPhone() : g === 'none' ? iconShield() : iconUsers();
    const allowedText = (g: string): string => g === 'all' ? '所有人' : g === 'none' ? '无' : '仅限家人';

    const setActive = (on: boolean) => {
      card.dataset.active = on ? '1' : '0';
      if (subtitle) subtitle.textContent = on ? '正在智能拦截来电' : '智能场景辅助';
      if (on) {
        const total = Number(card.dataset.total) || Math.round(Number(card.dataset.duration) * 3600);
        card.dataset.left = String(total);
        updateCountdown(total, total);
        countdownTimer = setInterval(() => {
          let left = Number(card.dataset.left);
          left = Math.max(0, left - 1);
          card.dataset.left = String(left);
          updateCountdown(left, total);
          if (left <= 0) { setActive(false); }
        }, 1000);
        // Track so render() can clear it when the card DOM is rebuilt.
        if (countdownTimer) dndCountdownTimers.add(countdownTimer);
      } else {
        if (countdownTimer) {
          clearInterval(countdownTimer);
          dndCountdownTimers.delete(countdownTimer);
          countdownTimer = null;
        }
        if (timeEl) timeEl.textContent = '0时 0分';
        if (barEl) barEl.style.width = '0%';
      }
    };
    const updateCountdown = (left: number, total: number) => {
      if (timeEl) timeEl.textContent = fmt(left);
      if (barEl) barEl.style.width = `${total > 0 ? (left / total) * 100 : 0}%`;
    };
    const setSettings = (on: boolean) => { card.dataset.settings = on ? '1' : '0'; };

    // Toggle switch
    card.querySelector<HTMLButtonElement>('[data-dnd-toggle]')?.addEventListener('click', () => {
      setActive(card.dataset.active !== '1');
      if (card.dataset.active === '1') setSettings(false);
    });
    // Open settings (gear + tags, only when inactive)
    card.querySelectorAll<HTMLButtonElement>('[data-dnd-open-settings], [data-dnd-tag]').forEach((btn) => {
      btn.addEventListener('click', () => { if (card.dataset.active !== '1') setSettings(true); });
    });
    // Duration slider
    range?.addEventListener('input', () => {
      const v = parseFloat(range.value);
      card.dataset.duration = String(v);
      card.dataset.total = String(Math.round(v * 3600));
      const txt = `${v} 小时`;
      if (durLabel) durLabel.textContent = txt;
      if (setDurLabel) setDurLabel.textContent = txt;
    });
    // Allowed-group segmented control
    card.querySelectorAll<HTMLButtonElement>('[data-dnd-seg-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.dndSegVal ?? 'family';
        card.dataset.allowed = val;
        card.querySelectorAll('[data-dnd-seg-val]').forEach((b) => b.classList.toggle('on', b === btn));
        if (allowLabel) allowLabel.textContent = allowedText(val);
        if (allowIc) allowIc.innerHTML = allowedIcHtml(val);
      });
    });
    // Done button
    card.querySelector<HTMLButtonElement>('[data-dnd-done]')?.addEventListener('click', () => setSettings(false));
  });
  document.getElementById('chatInput')?.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Enter') void sendChat();
  });
}

async function generatePrefab(): Promise<void> {
  const requestId = `hypothesis.${Date.now()}`;
  const promptSnapshot = state.prompt;
  currentRequestId = requestId;
  fallbackAbortController?.abort();
  fallbackAbortController = undefined;
  state.qwenBusy = isLocalOrchestratorProfile(state.profile);
  state.fallbackBusy = false;
  state.busy = true;
  state.status = '';
  state.error = '';
  state.phase = isLocalOrchestratorProfile(state.profile) ? 'qwen-local' : 'idle';
  state.phaseStartedAt = Date.now();
  state.elapsedSeconds = 0;
  state.requestPromptSnapshot = promptSnapshot;
  state.resultPromptSnapshot = undefined;
  state.resultStale = false;
  state.qwenTrace = [{ stage: 'request:created', message: promptSnippet(promptSnapshot) }];
  state.qwenResult = undefined;
  state.compareResult = undefined;
  state.result = undefined;
  render();
  try {
    if (isLocalOrchestratorProfile(state.profile)) {
      await generateQwenProgressive(requestId, promptSnapshot);
      return;
    }
    const endpoint = '/api/generate-hypothesis-compare';
    const response = await fetch(`${state.apiBase.replace(/\/$/, '')}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: requestId,
        prompt: promptSnapshot,
        profile: state.profile
      })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    state.compareResult = (await response.json()) as HypothesisCompareResult;
    state.result = state.compareResult.templateResult;
    state.resultPromptSnapshot = promptSnapshot;
    state.status = `Generated compare view: ${state.compareResult.templateResult.plan.prefabId} vs ${state.compareResult.arkuiResult.arkuiPlan.title} vs ${state.compareResult.structureResult.structurePlan.uiPatternId}.`;
  } catch (error) {
    if ((error as Error).name !== 'AbortError') {
      state.phase = 'error';
      state.error = (error as Error).message;
      addTrace('error', { message: state.error });
    }
  } finally {
    if (currentRequestId === requestId && !isLocalOrchestratorProfile(state.profile)) {
      state.busy = false;
      state.qwenBusy = false;
      state.fallbackBusy = false;
      stopPhaseTimer();
    }
    render();
  }
}

async function generateQwenProgressive(requestId: string, promptSnapshot: string): Promise<void> {
  startPhase('qwen-local');
  state.status = `Qwen local request sent. Waiting for CPU inference... (${promptSnippet(promptSnapshot)})`;
  addTrace('qwen-local:start', { path: '/api/generate-qwen-orchestrator-local', message: promptSnippet(promptSnapshot) });
  render();
  const localStartedAt = Date.now();
  const response = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/generate-qwen-orchestrator-local`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: requestId,
      prompt: promptSnapshot,
      profile: state.profile
    })
  });
  addTrace('qwen-local:response', {
    path: '/api/generate-qwen-orchestrator-local',
    status: response.status,
    elapsedMs: Date.now() - localStartedAt
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  const localResult = (await response.json()) as QwenOrchestratorCompareResult;
  if (currentRequestId !== requestId) return;
  state.qwenResult = localResult;
  state.result = localResult.qwenLocalResult;
  state.resultPromptSnapshot = promptSnapshot;
  state.qwenBusy = false;
  state.busy = false;
  state.phase = 'fallback';
  state.status = localResult.gateDecision.passed
    ? 'Qwen local direct · GLM structure and A2UI baseline running...'
    : 'Qwen rendered · GLM fallback running...';
  render();
  // Fire-and-forget: kick off the dual-model semantic screen (Qwen + GLM) now
  // that the local result is visible. It never blocks the main render path.
  void triggerModelScreen(requestId, promptSnapshot);

  const selectedRoute = localResult.selectedRoute === 'glm_semantic' ? 'glm_semantic' : 'glm_structure';
  state.fallbackBusy = true;
  state.busy = true;
  startPhase('fallback');
  addTrace('fallback:start', { path: '/api/generate-qwen-orchestrator-fallback', message: selectedRoute });
  fallbackAbortController = new AbortController();
  render();
  try {
    const fallbackStartedAt = Date.now();
    const fallbackResponse = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/generate-qwen-orchestrator-fallback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: fallbackAbortController.signal,
      body: JSON.stringify({
        id: requestId,
        prompt: promptSnapshot,
        selectedRoute
      })
    });
    addTrace('fallback:response', {
      path: '/api/generate-qwen-orchestrator-fallback',
      status: fallbackResponse.status,
      elapsedMs: Date.now() - fallbackStartedAt
    });
    if (!fallbackResponse.ok) throw new Error(`HTTP ${fallbackResponse.status}: ${await fallbackResponse.text()}`);
    const fallbackResult = (await fallbackResponse.json()) as QwenOrchestratorFallbackResult;
    if (currentRequestId !== requestId || !state.qwenResult) return;
    state.qwenResult = {
      ...state.qwenResult,
      selectedRoute: fallbackResult.selectedRoute,
      selectedResult: fallbackResult.selectedResult,
      glmSemanticResult: fallbackResult.glmSemanticResult,
      glmStructureResult: fallbackResult.glmStructureResult,
      glmA2UIBaseline: fallbackResult.glmA2UIBaseline,
      fallbackErrors: fallbackResult.fallbackErrors,
      comparison: {
        ...state.qwenResult.comparison,
        ...fallbackResult.comparison
      }
    };
    state.phase = 'done';
    state.status = `Fallback rendered: ${fallbackResult.selectedRoute}.`;
  } catch (error) {
    if ((error as Error).name !== 'AbortError') {
      state.phase = 'error';
      state.error = (error as Error).message;
      addTrace('fallback:error', { message: state.error });
    }
  } finally {
    if (currentRequestId === requestId) {
      state.fallbackBusy = false;
      state.busy = false;
      stopPhaseTimer();
      render();
    }
  }
}

async function probeApiHealth(): Promise<void> {
  state.apiHealth = 'checking';
  state.apiHealthMessage = 'checking local endpoint...';
  render();
  try {
    const response = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/qwen-orchestrator-health`);
    if (response.status === 404) throw new Error('qwen health endpoint not found; restart inference service');
    if (!response.ok) throw new Error(`unexpected health status ${response.status}`);
    state.apiHealth = 'ok';
    state.apiHealthMessage = 'qwen local endpoint reachable';
  } catch (error) {
    state.apiHealth = 'error';
    state.apiHealthMessage = (error as Error).message;
  }
  render();
}

function resetUiState(): void {
  fallbackAbortController?.abort();
  currentRequestId = `reset.${Date.now()}`;
  state.busy = false;
  state.qwenBusy = false;
  state.fallbackBusy = false;
  state.phase = 'idle';
  state.phaseStartedAt = undefined;
  state.elapsedSeconds = 0;
  state.status = '';
  state.error = '';
  state.result = undefined;
  state.compareResult = undefined;
  state.qwenResult = undefined;
  state.qwenTrace = [];
  state.requestPromptSnapshot = undefined;
  state.resultPromptSnapshot = undefined;
  state.resultStale = false;
  stopPhaseTimer();
  render();
}

/**
 * Fire-and-forget dual-model semantic screen. Triggered after the local Qwen
 * result is visible. Clears any previous screen result, calls
 * /api/generate-model-screen, and stores the comparison / template-gap /
 * training-target. Never blocks or breaks the main render path.
 */
async function triggerModelScreen(requestId: string, promptSnapshot: string): Promise<void> {
  state.modelScreenBusy = true;
  state.modelScreenError = '';
  state.modelScreenResult = undefined;
  render();
  try {
    const response = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/generate-model-screen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: `${requestId}.screen`,
        prompt: promptSnapshot,
        qwenProfile: state.profile,
        persist: true
      })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = (await response.json()) as ModelScreenApiResponse;
    state.modelScreenResult = result;
  } catch (error) {
    state.modelScreenError = error instanceof Error ? error.message : String(error);
  } finally {
    state.modelScreenBusy = false;
    render();
  }
}

/** Render the dual-model semantic screen panel (Qwen vs GLM + gap/training). */
function renderModelScreenPanel(): string {
  if (!state.modelScreenBusy && !state.modelScreenResult && !state.modelScreenError) return '';
  const col = (label: string, screen: ModelScreenColumn): string => `
    <div class="ms-col">
      <div class="ms-col-title">${escapeHtml(label)} <span class="ms-status ms-status-${escapeHtml(screen.status)}">${escapeHtml(screen.status)}</span></div>
      <div class="ms-row"><b>intent</b> ${escapeHtml(screen.intentSummary)}</div>
      <div class="ms-row"><b>primary</b> ${escapeHtml(screen.primaryPrefabId ?? '-')}</div>
      <div class="ms-row"><b>prefabs</b> ${screen.prefabIds.map(escapeHtml).join(', ') || '-'}</div>
      <div class="ms-row"><b>tools</b> ${screen.selectedTools.map(escapeHtml).join(', ') || '-'}</div>
      <div class="ms-row"><b>fields</b> ${screen.contentFieldIds.map(escapeHtml).join(', ') || '-'}</div>
      <div class="ms-row"><b>model</b> ${escapeHtml(screen.model)} · ${screen.modelElapsedMs}ms</div>
      <details class="ms-raw"><summary>raw output</summary><pre>${escapeHtml(screen.rawOutput.slice(0, 600))}</pre></details>
    </div>`;
  const r = state.modelScreenResult;
  const body = state.modelScreenBusy
    ? '<div class="ms-busy">Running dual-model screen (Qwen + GLM)…</div>'
    : state.modelScreenError
      ? `<div class="ms-error">screen error: ${escapeHtml(state.modelScreenError)}</div>`
      : r
        ? `
      <div class="ms-cols">
        ${col('Qwen3.5 2B', r.record.qwenScreen)}
        ${col('GLM-5.1', r.record.glmScreen)}
      </div>
      <div class="ms-bottom">
        <div class="ms-row"><b>same primary</b> ${r.record.comparison.samePrimaryPrefab} · labels [${r.record.comparison.disagreementLabels.map(escapeHtml).join(', ') || 'none'}]</div>
        <div class="ms-row"><b>template gap</b> ${escapeHtml(r.record.templateGap.gapType)}${r.record.templateGap.suggestedPrefabId ? ` → ${escapeHtml(r.record.templateGap.suggestedPrefabId)}` : ''} (conf ${r.record.templateGap.confidence})</div>
        <div class="ms-row"><b>training target</b> ${escapeHtml(r.record.trainingTarget.targetSource)} · [${r.record.trainingTarget.labels.map(escapeHtml).join(', ') || 'none'}]</div>
        ${r.persistedPaths.length ? `<div class="ms-row muted">persisted: ${r.persistedPaths.map(escapeHtml).join(', ')}</div>` : ''}
        ${r.errors.length ? `<div class="ms-error">errors: ${escapeHtml(r.errors.join('; '))}</div>` : ''}
      </div>`
        : '';
  return `<section class="model-screen">
    <h3>Model Screen (Qwen + GLM observation)</h3>
    ${body}
  </section>`;
}

function startPhase(phase: AppState['phase']): void {
  state.phase = phase;
  state.phaseStartedAt = Date.now();
  state.elapsedSeconds = 0;
  stopPhaseTimer();
  phaseTimer = window.setInterval(() => {
    if (!state.phaseStartedAt) return;
    state.elapsedSeconds = Math.floor((Date.now() - state.phaseStartedAt) / 1000);
    render();
  }, 1000);
}

function stopPhaseTimer(): void {
  if (phaseTimer !== undefined) {
    window.clearInterval(phaseTimer);
    phaseTimer = undefined;
  }
}

function addTrace(stage: string, detail: Omit<AppState['qwenTrace'][number], 'stage'> = {}): void {
  state.qwenTrace = [...state.qwenTrace, { stage, ...detail }].slice(-10);
}

function renderRuntimeStatus(): string {
  const phaseText = state.phase === 'idle' ? 'idle' : `${state.phase} · ${state.elapsedSeconds}s`;
  const slowHint =
    state.phase === 'qwen-local' && state.elapsedSeconds >= 20
      ? '<span class="runtime-hint">0.5B still running on CPU; no GLM token used yet.</span>'
      : '';
  return `
    <div class="runtime-status">
      <div><span>UI revision</span><strong>${escapeHtml(UI_REVISION)}</strong></div>
      <div><span>API health</span><strong class="health-${escapeHtml(state.apiHealth)}">${escapeHtml(state.apiHealth)} · ${escapeHtml(state.apiHealthMessage)}</strong></div>
      <div><span>phase</span><strong>${escapeHtml(phaseText)}</strong>${slowHint}</div>
      ${state.requestPromptSnapshot ? `<div><span>request prompt</span><strong>${escapeHtml(promptSnippet(state.requestPromptSnapshot))}</strong></div>` : ''}
      ${state.resultPromptSnapshot ? `<div><span>rendered for</span><strong>${escapeHtml(promptSnippet(state.resultPromptSnapshot))}</strong></div>` : ''}
      ${state.resultStale ? '<div><span>render state</span><strong class="health-error">stale result cleared</strong></div>' : ''}
      ${
        state.qwenTrace.length
          ? `<details open>
              <summary>Request trace</summary>
              <pre>${escapeHtml(JSON.stringify(state.qwenTrace, null, 2))}</pre>
            </details>`
          : ''
      }
    </div>
  `;
}

function promptSnippet(prompt: string): string {
  const normalized = prompt.replace(/\s+/g, ' ').trim();
  return normalized.length > 42 ? `${normalized.slice(0, 41)}…` : normalized || '(empty prompt)';
}

async function sendChat(): Promise<void> {
  const prompt = state.chatPrompt.trim();
  if (!prompt || state.chatBusy) return;
  state.chatBusy = true;
  state.chatLog.push({ role: 'user', text: prompt });
  render();
  try {
    const response = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, profile: state.profile })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    const json = (await response.json()) as { text: string; backend?: string; elapsedMs?: number };
    state.chatLog.push({ role: 'assistant', text: `${json.text}\n\n[${json.backend ?? 'backend'} · ${json.elapsedMs ?? '?'}ms]` });
  } catch (error) {
    state.chatLog.push({ role: 'assistant', text: `Error: ${(error as Error).message}` });
  } finally {
    state.chatBusy = false;
    render();
  }
}

async function refreshTool(index: number): Promise<void> {
  const binding = state.result?.toolBindings?.[index];
  if (!binding || !state.result) return;
  await callPrefabAction(state.result, index, {
    actionId: 'refresh',
    toolName: binding.selectedTool,
    slots: binding.slots,
    toolArgs: binding.toolArgs
  });
}

async function callPrefabAction(resultOwner: PrefabGenerationResult, index: number, action: PrefabActionRequest): Promise<void> {
  if (state.toolBusyIndex !== undefined) return;
  state.toolBusyIndex = index;
  try {
    const response = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/prefab-tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionId: action.actionId,
        toolName: action.toolName,
        prefabId: resultOwner.toolBindings?.[index]?.prefabId ?? resultOwner.plan.prefabId,
        slots: action.slots,
        toolArgs: action.toolArgs
      })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    const result = (await response.json()) as ToolCallResult;
    const next = [...(resultOwner.toolResults ?? [])];
    next[index] = result;
    resultOwner.toolResults = next;
  } catch (error) {
    state.error = (error as Error).message;
  } finally {
    state.toolBusyIndex = undefined;
    render();
  }
}

function renderRoute(): string {
  const steps = routeSteps();
  return `
    <section class="panel">
      <h2>Generation Route</h2>
      <pre class="route-md">${escapeHtml(steps.map((step, index) => `${index === 0 ? '' : '  -> '}${step.title}: ${step.summary}`).join('\n'))}</pre>
      <div class="route-graph">
        ${steps
          .map(
            (step) => `
              <div class="route-node ${step.active ? 'active' : ''}">
                <div class="route-title">${escapeHtml(step.title)}</div>
                <div class="route-summary">${escapeHtml(step.summary)}</div>
              </div>
            `
          )
          .join('<div class="arrow">↓</div>')}
      </div>
    </section>
  `;
}

function routeSteps(): Array<{ title: string; summary: string; active: boolean }> {
  const result = state.result;
  const topK = result?.debug.candidates.map((item) => `${item.prefabId} ${item.score.toFixed(2)} F${item.facetScore?.toFixed(2) ?? '0.00'}`).join(' | ');
  const slots = result ? Object.entries(result.plan.slots).map(([key, value]) => `${key}=${value}`).join(', ') : '';
  const missing = result?.debug.missingData.join(', ');
  const prompt = compactText(state.prompt || '等待输入', 58);
  return [
    {
      title: 'Prompt',
      summary: prompt,
      active: true
    },
    {
      title: '0.5B Orchestrator',
      summary: result
        ? compactText(result.orchestrationPlan?.intentSummary || result.debug.rawOutput || 'no local output', 92)
        : '输出 intentSummary、prefab items、selected tools',
      active: Boolean(result)
    },
    {
      title: 'Validator',
      summary: result
        ? `${result.validatorTrace?.errors.length ?? 0} errors · ${result.validatorTrace?.repairs.length ?? 0} repairs`
        : '校验 prefab/tool 合法性，强制高风险确认',
      active: Boolean(result)
    },
    {
      title: 'Hybrid Rerank',
      summary: result
        ? compactText(`${topK || 'no candidates'} · ${result.debug.retrievalElapsedMs ?? 0}ms`, 92)
        : '用 embedding/facet/lexical 约束模型选择',
      active: Boolean(result)
    },
    {
      title: 'GLM Fallback',
      summary: result
        ? result.cloudFallbackTrace?.attempted
          ? `${result.cloudFallbackTrace.used ? 'used' : 'not used'} · ${result.cloudFallbackTrace.error ?? 'ok'}`
          : 'not needed'
        : '低置信、开放式、多工具冲突时触发',
      active: Boolean(result)
    },
    {
      title: 'Tool Binding',
      summary: result
        ? compactText((result.toolBindings ?? []).map((item) => `${item.prefabId}->${item.selectedTool}`).join(' | '), 92)
        : '为每个 prefab 绑定允许的 function call',
      active: Boolean(result)
    },
    {
      title: 'Tool Executor',
      summary: result
        ? compactText((result.toolResults ?? []).map((item) => `${item.toolName}:${item.status}`).join(' | '), 92)
        : '本地 mock adapter，不伪造实时事实',
      active: Boolean(result)
    },
    {
      title: 'Prefab Stack Renderer',
      summary: result
        ? `${result.orchestrationPlan?.composition.mode ?? result.plan.bundleId}${missing ? ` · missing: ${missing}` : ' · ready'}`
        : '渲染单卡或多卡 stack',
      active: Boolean(result)
    }
  ];
}

function renderDebug(): string {
  const result = state.result;
  if (!result) {
    return `
      <section class="panel">
        <h2>Debug</h2>
        <p class="muted">生成后这里会显示 Top-K、raw output、normalized plan、缺失数据和 fallback reason。</p>
      </section>
    `;
  }
  return `
    <section class="panel debug">
      <h2>Debug</h2>
      <div class="kv"><span>prefab</span><strong>${escapeHtml(result.plan.prefabId)}</strong></div>
      <div class="kv"><span>confidence</span><strong>${result.plan.confidence.toFixed(2)}</strong></div>
      <div class="kv"><span>normalized</span><strong>${escapeHtml(result.debug.normalizedFrom)}</strong></div>
      <div class="kv"><span>embedding</span><strong>${escapeHtml(result.debug.embeddingStatus ?? 'unknown')}</strong></div>
      <div class="kv"><span>skipped model</span><strong>${result.debug.skippedModel ? 'yes' : 'no'}</strong></div>
      ${result.debug.skipReason ? `<div class="kv"><span>skip reason</span><strong>${escapeHtml(result.debug.skipReason)}</strong></div>` : ''}
      <div class="kv"><span>retrieval</span><strong>${result.debug.retrievalElapsedMs ?? 0}ms</strong></div>
      <div class="kv"><span>model</span><strong>${result.debug.modelElapsedMs ?? 0}ms</strong></div>
      <div class="kv"><span>total</span><strong>${result.debug.elapsedMs ?? 0}ms</strong></div>
      <div class="kv"><span>composition</span><strong>${escapeHtml(result.orchestrationPlan?.composition.mode ?? 'single')}</strong></div>
      <div class="kv"><span>cloud fallback</span><strong>${result.cloudFallbackTrace?.attempted ? (result.cloudFallbackTrace.used ? 'used' : 'attempted') : 'no'}</strong></div>
      <div class="kv"><span>missing</span><strong>${escapeHtml(result.debug.missingData.join(', ') || 'none')}</strong></div>
      ${result.debug.embeddingError ? `<div class="error">${escapeHtml(result.debug.embeddingError)}</div>` : ''}
      <details open>
        <summary>Orchestration Plan</summary>
        <pre>${escapeHtml(JSON.stringify(result.orchestrationPlan, null, 2))}</pre>
      </details>
      <details open>
        <summary>Tool Results</summary>
        <pre>${escapeHtml(JSON.stringify(result.toolResults, null, 2))}</pre>
      </details>
      <details open>
        <summary>Teacher Trace</summary>
        <pre>${escapeHtml(JSON.stringify(result.teacherTrace, null, 2))}</pre>
      </details>
      ${
        state.qwenResult
          ? `<details open>
              <summary>Qwen Gate Decision</summary>
              <pre>${escapeHtml(JSON.stringify(state.qwenResult.gateDecision, null, 2))}</pre>
            </details>
            <details open>
              <summary>Qwen Raw Output</summary>
              <pre>${escapeHtml(state.qwenResult.qwenLocalResult.debug.rawOutput || '(empty)')}</pre>
            </details>`
          : ''
      }
      ${
        state.compareResult
          ? `<details open>
              <summary>ArkUI Plan</summary>
              <pre>${escapeHtml(JSON.stringify(state.compareResult.arkuiResult.arkuiPlan, null, 2))}</pre>
            </details>
            <details>
              <summary>ArkUI Raw Output</summary>
              <pre>${escapeHtml(state.compareResult.arkuiResult.rawOutput || '(empty)')}</pre>
            </details>`
          : ''
      }
      ${
        state.compareResult
          ? `<details open>
              <summary>UIStructurePlan</summary>
              <pre>${escapeHtml(JSON.stringify(state.compareResult.structureResult.structurePlan, null, 2))}</pre>
            </details>
            <details open>
              <summary>Data Handles</summary>
              <pre>${escapeHtml(JSON.stringify(state.compareResult.structureResult.structurePlan.dataHandles, null, 2))}</pre>
            </details>
            <details>
              <summary>Compiled Tree</summary>
              <pre>${escapeHtml(JSON.stringify(state.compareResult.structureResult.compiledTree, null, 2))}</pre>
            </details>
            <details>
              <summary>Structure Validation Trace</summary>
              <pre>${escapeHtml(JSON.stringify(state.compareResult.structureResult.validationTrace, null, 2))}</pre>
            </details>`
          : ''
      }
      <details open>
        <summary>Query Facets</summary>
        <pre>${escapeHtml(JSON.stringify(result.debug.queryFacets, null, 2))}</pre>
      </details>
      <details open>
        <summary>Top-K Candidates</summary>
        <pre>${escapeHtml(JSON.stringify(result.debug.candidates, null, 2))}</pre>
      </details>
      <details>
        <summary>Raw Model Output</summary>
        <pre>${escapeHtml(result.debug.rawOutput || '(empty)')}</pre>
      </details>
      <details>
        <summary>Normalized Plan</summary>
        <pre>${escapeHtml(JSON.stringify(result.plan, null, 2))}</pre>
      </details>
      <details>
        <summary>Final Props</summary>
        <pre>${escapeHtml(JSON.stringify(result.props, null, 2))}</pre>
      </details>
    </section>
  `;
}

function renderCompare(): string {
  if (state.qwenResult) return renderQwenCompare(state.qwenResult);
  const compare = state.compareResult;
  const templateContent = compare ? renderPrefabStack(compare.templateResult) : renderEmpty();
  const arkuiContent = compare ? renderArkUIPlan(compare.arkuiResult) : renderArkUIEmpty();
  const structureContent = compare ? renderStructurePlan(compare.structureResult) : renderStructureEmpty();
  return `
    <section class="compare-card">
      <div class="compare-title">
        <div>
          <h2>Generation Compare</h2>
          <p>GLM 同时走 semantic orchestration、direct ArkUI JSON AST、structure prefab + data handles 三条路径。</p>
        </div>
        ${state.busy ? '<span class="badge">running</span>' : compare ? '<span class="badge">ready</span>' : '<span class="badge">idle</span>'}
      </div>
      <div class="compare-grid">
        ${renderCompareColumn('Orchestration + Template', compare?.comparison.template, renderPhone(templateContent, compare?.templateResult.plan.prefabId ?? 'template'))}
        ${renderCompareColumn('Direct ArkUI JSON', compare?.comparison.arkui, renderPhone(arkuiContent, compare?.arkuiResult.arkuiPlan.title ?? 'arkui'))}
        ${renderCompareColumn('Structure Prefab + Data Handles', compare?.comparison.structure, renderPhone(structureContent, compare?.structureResult.structurePlan.uiPatternId ?? 'structure'))}
      </div>
    </section>
  `;
}

function renderQwenCompare(compare: QwenOrchestratorCompareResult): string {
  const qwenContent = renderPrefabStack(compare.qwenLocalResult);
  const semanticContent = compare.glmSemanticResult
    ? renderPrefabStack(compare.glmSemanticResult)
    : state.fallbackBusy && compare.selectedRoute === 'glm_semantic'
      ? renderSkipped('GLM semantic running', 'Qwen local result is already visible. Semantic fallback is still generating.')
      : renderSkipped('GLM semantic skipped', compare.gateDecision.passed ? 'Qwen gate passed; no cloud semantic fallback was used.' : 'Skipped to save time/tokens.');
  const structureContent = compare.glmStructureResult
    ? renderStructurePlan(compare.glmStructureResult)
    : state.fallbackBusy
      ? renderSkipped('GLM structure running', 'Qwen local result is already visible. Structure template is still generating.')
      : renderSkipped('GLM structure pending', 'Structure template is always requested during the GLM baseline phase.');
  const a2uiContent = compare.glmA2UIBaseline
    ? renderA2UIBaseline(compare.glmA2UIBaseline)
    : state.fallbackBusy
      ? renderSkipped('GLM A2UI running', 'Qwen local result is already visible. A2UI baseline is still generating.')
      : renderSkipped('GLM A2UI pending', 'A2UI baseline is always requested during the GLM baseline phase.');
  return `
    <section class="compare-card">
      <div class="compare-title">
        <div>
          <h2>Qwen 0.5B Orchestrator Compare</h2>
          <p>Qwen 0.5B 先做意图/模板/上下文收集；高置信本地直出，低置信再调用 GLM fallback。</p>
        </div>
        <span class="badge">${escapeHtml(state.fallbackBusy ? 'GLM baselines running' : compare.gateDecision.passed ? 'local direct + baselines' : compare.selectedRoute)}</span>
      </div>
      <div class="compare-grid qwen-grid">
        ${renderCompareColumn('Qwen 0.5B Gated', compare.comparison.qwen, renderPhone(qwenContent, compare.qwenLocalResult.plan.prefabId))}
        ${renderCompareColumn('GLM Semantic Template', compare.comparison.glmSemantic, renderPhone(semanticContent, compare.glmSemanticResult?.plan.prefabId ?? 'semantic'))}
        ${renderCompareColumn('GLM Structure Template', compare.comparison.glmStructure, renderPhone(structureContent, compare.glmStructureResult?.structurePlan.uiPatternId ?? 'structure'))}
        ${renderCompareColumn('GLM A2UI Baseline', compare.comparison.glmA2UI, renderPhone(a2uiContent, compare.glmA2UIBaseline?.a2ui.screen ?? 'a2ui'))}
      </div>
    </section>
  `;
}

function renderCompareColumn(title: string, metrics: GenerationMetrics | undefined, phone: string): string {
  return `
    <article class="compare-column">
      <div class="column-head">
        <h3>${escapeHtml(title)}</h3>
        <span class="${metrics?.valid === false ? 'status-pill warn' : 'status-pill'}">${escapeHtml(metrics ? metrics.status : 'waiting')}</span>
      </div>
      ${renderMetricBar(metrics)}
      ${phone}
    </article>
  `;
}

function renderMetricBar(metrics: GenerationMetrics | undefined): string {
  const usage = metrics?.usage;
  return `
    <div class="metric-bar">
      <div><span>model</span><strong>${escapeHtml(metrics?.model ?? 'n/a')}</strong></div>
      <div><span>model time</span><strong>${metrics?.modelElapsedMs ?? 0}ms</strong></div>
      <div><span>total time</span><strong>${metrics?.totalElapsedMs ?? 0}ms</strong></div>
      <div><span>prompt tok</span><strong>${usage?.promptTokens ?? 0}</strong></div>
      <div><span>out tok</span><strong>${usage?.completionTokens ?? 0}</strong></div>
      <div><span>total tok</span><strong>${usage?.totalTokens ?? 0}${usage?.estimated ? '*' : ''}</strong></div>
    </div>
  `;
}

function renderPhone(content: string, label: string): string {
  return `
    <div class="phone compare-phone">
      <div class="phone-status"><span>08:08</span><span>${escapeHtml(label)}</span></div>
      <div class="phone-content">
        ${content}
      </div>
      <div class="home-indicator"></div>
    </div>
  `;
}

function renderPrefabStack(result: PrefabGenerationResult): string {
  const bindings = result.toolBindings?.length
    ? result.toolBindings
    : [
        {
          prefabId: result.plan.prefabId,
          intentId: result.plan.intentId,
          role: 'primary',
          slots: result.plan.slots,
          selectedTool: defaultToolForPrefab(result.plan.prefabId),
          toolArgs: {},
          confidence: result.plan.confidence,
          requiresConfirmation: false
        } as OrchestrationItem
      ];
  return `<div class="prefab-stack layout-${escapeHtml(result.orchestrationPlan?.composition.layoutMode ?? 'stack')}">${bindings.map((item, index) => renderPrefabItem(result, item, result.toolResults?.[index], index)).join('')}</div>`;
}

function renderPrefabItem(resultOwner: PrefabGenerationResult, item: OrchestrationItem, toolResult: ToolCallResult | undefined, index: number): string {
  if (reactPrefabIds.has(item.prefabId)) {
    return enqueueReactPrefab({
      instanceKey: `${resultOwner.id}:${index}:${item.prefabId}`,
      prefabId: item.prefabId,
      size: item.size,
      intentId: item.intentId,
      confidence: item.confidence,
      slots: item.slots,
      missingData: toolResult?.missing ?? [],
      toolBinding: item,
      toolResult,
      busy: state.toolBusyIndex === index,
      onAction: (request) => callPrefabAction(resultOwner, index, request),
      contentPlan: resultOwner.contentPlans?.[index] as PrefabContentPlan | undefined,
      contentData: resultOwner.contentData?.[index] as ContentDataset | undefined
    });
  }
  const definitionPlan: PrefabRenderPlan = {
    version: 'prefab.0.1',
    intentId: item.intentId,
    prefabId: item.prefabId,
    bundleId: 'single_card',
    confidence: item.confidence,
    slots: item.slots,
    dataHints: {
      selectedTool: item.selectedTool
    }
  };
  const toolPanel = `
    <div class="tool-panel">
      <div><strong>${escapeHtml(item.selectedTool)}</strong></div>
      <div>${escapeHtml(toolResult?.status ?? 'pending')} · ${toolResult?.elapsedMs ?? 0}ms</div>
      <p>${escapeHtml(String(toolResult?.data?.summary ?? '等待本地 tool 调用'))}</p>
      <button data-tool-index="${index}" ${state.toolBusyIndex === index ? 'disabled' : ''}>${state.toolBusyIndex === index ? 'Refreshing...' : 'Refresh'}</button>
    </div>
  `;
  return renderPrefab(definitionPlan, toolPanel, toolResult?.missing ?? [], item.size);
}

function renderEmpty(): string {
  return `
    <div class="prefab-card neutral">
      <div class="eyebrow">READY</div>
      <h2>等待生成 Prefab UI</h2>
      <p>输入用户需求后，0.5B 会选择 prefab 并输出稳定 JSON。没有真实数据源时，组件会显示缺失态，不伪造事实。</p>
    </div>
  `;
}

function renderSkipped(title: string, body: string): string {
  return `
    <div class="prefab-card neutral">
      <div class="eyebrow">SKIPPED</div>
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(body)}</p>
    </div>
  `;
}

function renderA2UIBaseline(result: GeneratedA2UICase): string {
  const spec = result.a2ui;
  const cards = spec.cards.slice(0, 4);
  return `
    <div class="arkui-root">
      <div class="arkui-title">
        <div class="eyebrow">A2UI 0.1</div>
        <h2>${escapeHtml(spec.screen)}</h2>
        <p>${escapeHtml(result.intent)}</p>
      </div>
      ${cards
        .map(
          (card) => `
            <div class="arkui-card">
              <h3>${escapeHtml(card.title)}</h3>
              ${card.description ? `<p>${escapeHtml(card.description)}</p>` : ''}
              ${(card.fields ?? [])
                .slice(0, 4)
                .map((field) => `<div class="arkui-input"><span>${escapeHtml(field.label)}</span><strong>${escapeHtml(field.required ? '必填' : '可选')}</strong></div>`)
                .join('')}
              ${(card.items ?? [])
                .slice(0, 4)
                .map((item) => `<p class="arkui-text">${escapeHtml(Object.entries(item).map(([key, value]) => `${key}: ${String(value)}`).join(' · '))}</p>`)
                .join('')}
              <div class="arkui-actions">
                ${(card.actions ?? []).slice(0, 3).map((action) => `<button>${escapeHtml(action.label)}</button>`).join('')}
              </div>
            </div>
          `
        )
        .join('')}
    </div>
  `;
}

function renderArkUIEmpty(): string {
  return `
    <div class="prefab-card neutral">
      <div class="eyebrow">ARKUI JSON</div>
      <h2>等待 ArkUI 直出预览</h2>
      <p>GLM 会输出安全 JSON AST，浏览器只按白名单组件渲染，不执行 ArkTS/HTML/JS。</p>
    </div>
  `;
}

function renderStructureEmpty(): string {
  return `
    <div class="prefab-card neutral">
      <div class="eyebrow">UI STRUCTURE</div>
      <h2>等待结构化计划</h2>
      <p>GLM 会输出无语义 UI pattern、sections 和 data handles，再由本地 compiler 渲染。</p>
    </div>
  `;
}

function renderStructurePlan(result: UIStructureGenerationResult): string {
  const plan = result.structurePlan;
  const missing = plan.missingData.length
    ? `<div class="missing">需要真实数据/补充信息：${escapeHtml(plan.missingData.join('、'))}</div>`
    : '';
  return `
    <div class="structure-root">
      <div class="arkui-title">
        <div class="eyebrow">ui-structure.0.1</div>
        <h2>${escapeHtml(patternTitle(plan.uiPatternId))}</h2>
        <p>${escapeHtml(plan.intentSummary)}</p>
      </div>
      <div class="handle-row">
        ${plan.dataHandles.slice(0, 6).map((handle) => `<span>${escapeHtml(handle.domain)} · ${escapeHtml(handle.sourceStatus)}</span>`).join('')}
      </div>
      ${missing}
      ${result.compiledTree.map((node) => renderArkUINode(node)).join('')}
    </div>
  `;
}

function renderArkUIPlan(result: ArkUIGenerationResult): string {
  const plan = result.arkuiPlan;
  const missing = plan.missingData.length
    ? `<div class="missing">需要真实数据/补充信息：${escapeHtml(plan.missingData.join('、'))}</div>`
    : '';
  return `
    <div class="arkui-root theme-${escapeHtml(plan.theme)}">
      <div class="arkui-title">
        <div class="eyebrow">arkui-json.0.1</div>
        <h2>${escapeHtml(plan.title)}</h2>
        <p>${escapeHtml(plan.intentSummary)}</p>
      </div>
      ${missing}
      ${plan.nodes.map((node) => renderArkUINode(node)).join('')}
      <div class="arkui-actions">
        ${plan.actions.map((action) => `<button>${escapeHtml(action.label)}${action.requiresConfirmation ? ' · confirm' : ''}</button>`).join('')}
      </div>
    </div>
  `;
}

function patternTitle(pattern: string): string {
  const map: Record<string, string> = {
    single_status: '状态卡结构',
    multi_step_timeline: '多步骤时间线',
    form_collect: '信息收集表单',
    dashboard_summary: '指标概览',
    comparison_matrix: '对比矩阵',
    decision_support: '决策辅助',
    draft_confirm: '草稿确认',
    monitoring_panel: '监控面板',
    itinerary_flow: '复合行程卡',
    mixed_stack: '混合结构卡'
  };
  return map[pattern] ?? pattern;
}

function renderArkUINode(node: ArkUINode): string {
  const props = node.props ?? {};
  const children = (node.children ?? []).map((child) => renderArkUINode(child)).join('');
  if (node.type === 'Page' || node.type === 'Column') return `<div class="arkui-column">${children}</div>`;
  if (node.type === 'Row') return `<div class="arkui-row">${children}</div>`;
  if (node.type === 'Card') {
    return `
      <div class="arkui-card">
        ${props.title ? `<h3>${escapeHtml(props.title)}</h3>` : ''}
        ${props.subtitle ? `<p>${escapeHtml(props.subtitle)}</p>` : ''}
        ${children}
      </div>
    `;
  }
  if (node.type === 'Text') return `<p class="arkui-text">${escapeHtml(props.text ?? props.value ?? '')}</p>`;
  if (node.type === 'Badge') return `<span class="arkui-badge">${escapeHtml(props.text ?? props.label ?? 'badge')}</span>`;
  if (node.type === 'Button') return `<button class="arkui-button">${escapeHtml(props.label ?? props.text ?? '操作')}</button>`;
  if (node.type === 'Input') return `<div class="arkui-input"><span>${escapeHtml(props.label ?? '输入')}</span><strong>${escapeHtml(props.placeholder ?? '待补充')}</strong></div>`;
  if (node.type === 'List') {
    const items = (props.items ?? props.text ?? '')
      .split(/[|,，、\n]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 8);
    return `<ul class="arkui-list">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('') || children}</ul>`;
  }
  if (node.type === 'Metric') {
    return `<div class="arkui-metric"><span>${escapeHtml(props.label ?? '指标')}</span><strong>${escapeHtml(props.value ?? '待接入')}</strong></div>`;
  }
  if (node.type === 'Divider') return '<div class="arkui-divider"></div>';
  return `
    <div class="arkui-notice">
      <strong>${escapeHtml(props.title ?? '提示')}</strong>
      <span>${escapeHtml(props.text ?? props.message ?? '需要补充数据或确认。')}</span>
    </div>
  `;
}

function renderPrefab(plan: PrefabRenderPlan, extra = '', itemMissing: string[] = [], size: 'tiny' | 'medium' | 'large' = 'large'): string {
  const slots = plan.slots;
  const missing = itemMissing.length ? itemMissing : state.result?.debug.missingData ?? [];
  if (size === 'tiny') return renderTinyPrefab(plan, extra, missing);
  if (size === 'medium') return renderMediumPrefab(plan, extra, missing);
  // HarmonyOS-themed exclusive renderer for focus.dnd_session
  if (plan.prefabId === 'focus.dnd_session') return renderDndCard(plan, extra, missing);
  const common = `
    <div class="eyebrow">${escapeHtml(plan.intentId)}</div>
    <h2>${titleFor(plan.prefabId, slots)}</h2>
    ${missing.length ? `<div class="missing">需要真实数据/补充信息：${escapeHtml(missing.join('、'))}</div>` : ''}
  `;
  return renderPrefabFromConfig(plan, common, extra);
}

const FIELD_LABEL_DEFAULTS: Record<string, string> = {
  eventName: '事件', targetDate: '日期', targetTime: '时间', leagueName: '联赛/赛事', venue: '地点',
  target: '对象', reason: '原因', destination: '目的地', origin: '出发地', issue: '问题',
  suggestionAction: '建议动作', matchName: '赛事', deviceName: '设备', songName: '歌曲', artist: '艺人',
  sleepHours: '睡眠时长', suggestion: '建议', targetBedtime: '目标就寝', duration: '时长',
  allowedContacts: '例外联系人', city: '城市', date: '日期', action: '动作', room: '房间',
  product: '商品', budget: '预算', billName: '账单', amount: '金额', dueDate: '到期日',
  recipient: '收件人', topic: '主题', tone: '语气', account: '账号',
  alarmTime: '闹钟时间', alarmLabel: '标签', repeatMode: '重复', timerLabel: '标签',
  timezone: '时区', medicationName: '药品', doseTime: '服药时间', doseAmount: '剂量',
  unit: '单位', goal: '目标', activity: '运动', steps: '步数', calories: '消耗',
  template: '模板', shareContent: '内容', channel: '渠道', totalAmount: '总金额',
  peopleCount: '人数', expression: '表达式', fromUnit: '从', toUnit: '到', qrTarget: '扫码目标'
};

function fieldLabel(config: RenderConfig | undefined, key: string): string {
  return config?.fieldLabels?.[key] ?? FIELD_LABEL_DEFAULTS[key] ?? key;
}

/**
 * HarmonyOS-themed exclusive renderer for focus.dnd_session.
 * Layout: single status hero (免打扰 active state with pulsing moon icon) +
 * animated progress bar + "允许来电" pill toggles + a "延长 / 提前结束" action button
 * that reveals a secondary config sheet (duration / allowedContacts / end mode).
 */
/**
 * HarmonyOS DND widget (focus.dnd_session), faithful port of the reference React design.
 * State is encoded via data-attributes on the root [data-dnd-card]:
 *   data-active="0|1", data-settings="0|1", data-duration (hours), data-allowed (all|family|none), data-total (seconds)
 * The live countdown is driven by the event-binding block (setInterval in main bindEvents).
 */
function renderDndCard(plan: PrefabRenderPlan, extra: string, missing: string[]): string {
  const slots = plan.slots;
  const durationHours = parseDurationHours(slots.duration || '1.5');
  const totalSeconds = Math.round(durationHours * 3600);
  const initialAllowed = normalizeAllowedGroup(slots.allowedContacts || '家人');
  return `
    <div class="dnd-widget" data-dnd-card data-active="0" data-settings="0" data-duration="${durationHours}" data-allowed="${initialAllowed}" data-total="${totalSeconds}" data-left="0">
      <div class="dnd-bg-blur"></div>
      <div class="dnd-bg-active"></div>
      <div class="dnd-bg-pulse"></div>
      <div class="dnd-body">
        <div class="dnd-head">
          <div class="dnd-head-left">
            <div class="dnd-icon">
              ${iconMoon()}
              <span class="dnd-icon-spark">${iconSparkles()}</span>
            </div>
            <div class="dnd-head-text">
              <div class="dnd-title">会议免打扰</div>
              <div class="dnd-subtitle" data-dnd-subtitle>智能场景辅助</div>
            </div>
          </div>
          <button class="dnd-switch" data-dnd-toggle type="button" aria-label="开关">
            <span class="dnd-switch-knob"></span>
          </button>
        </div>

        <div class="dnd-main-view" data-dnd-main>
          <div class="dnd-tags">
            <button class="dnd-tag" data-dnd-tag="duration" type="button">
              <span class="dnd-tag-ic">${iconClock()}</span>
              <span data-dnd-duration-label>${durationHours} 小时</span>
            </button>
            <button class="dnd-tag" data-dnd-tag="allowed" type="button">
              <span class="dnd-tag-ic" data-dnd-allowed-ic>${allowedIcon(initialAllowed)}</span>
              <span data-dnd-allowed-label>${allowedLabel(initialAllowed)}</span>
            </button>
            <button class="dnd-settings-btn" data-dnd-open-settings type="button" aria-label="设置">${iconSettings()}</button>
          </div>
          <div class="dnd-countdown" data-dnd-countdown>
            <div class="dnd-divider"></div>
            <div class="dnd-countdown-row">
              <span class="dnd-countdown-label">剩余专注时间</span>
              <span class="dnd-countdown-time" data-dnd-time>0时 0分</span>
            </div>
            <div class="dnd-bar">
              <div class="dnd-bar-fill" data-dnd-bar style="width:0%">
                <div class="dnd-bar-sweep"></div>
              </div>
            </div>
          </div>
        </div>

        <div class="dnd-settings-view" data-dnd-settings>
          <div class="dnd-divider"></div>
          <div class="dnd-set-group">
            <div class="dnd-set-label-row"><span class="dnd-set-label">免打扰时长</span><span class="dnd-set-value" data-dnd-set-duration>${durationHours} 小时</span></div>
            <input class="dnd-range" type="range" min="0.5" max="4" step="0.5" value="${durationHours}" data-dnd-range />
            <div class="dnd-range-marks"><span>30m</span><span>2h</span><span>4h</span></div>
          </div>
          <div class="dnd-set-group">
            <span class="dnd-set-label">允许来电</span>
            <div class="dnd-seg" data-dnd-seg>
              <button class="dnd-seg-btn ${initialAllowed === 'all' ? 'on' : ''}" data-dnd-seg-val="all" type="button">所有人</button>
              <button class="dnd-seg-btn ${initialAllowed === 'family' ? 'on' : ''}" data-dnd-seg-val="family" type="button">仅限家人</button>
              <button class="dnd-seg-btn ${initialAllowed === 'none' ? 'on' : ''}" data-dnd-seg-val="none" type="button">无</button>
            </div>
          </div>
          <button class="dnd-done" data-dnd-done type="button">完成设置</button>
        </div>
      </div>
      ${missing.length ? `<div class="missing">需要补充：${escapeHtml(missing.join('、'))}</div>` : ''}
      ${extra}
    </div>
  `;
}

function parseDurationHours(raw: string): number {
  const m = raw.match(/(\d+(?:\.\d+)?)\s*(小时|h|小时左右)/i);
  if (m) return Math.min(4, Math.max(0.5, parseFloat(m[1])));
  const mMin = raw.match(/(\d+)\s*(分钟|min|分)/i);
  if (mMin) return Math.min(4, Math.max(0.5, Math.round((parseInt(mMin[1], 10) / 60) * 2) / 2));
  return 1.5;
}

function normalizeAllowedGroup(raw: string): 'all' | 'family' | 'none' {
  const t = raw.trim();
  if (/家人|父母|爸妈|family/i.test(t)) return 'family';
  if (/无|none|禁止|拒绝/i.test(t)) return 'none';
  if (/所有|全部|所有人|all/i.test(t)) return 'all';
  return 'family';
}

function allowedLabel(group: string): string {
  return group === 'all' ? '所有人' : group === 'none' ? '无' : '仅限家人';
}

function allowedIcon(group: string): string {
  return group === 'all' ? iconPhone() : group === 'none' ? iconShield() : iconUsers();
}

/* Inline SVG icons (no external deps; mirror lucide stroke style) */
function iconMoon(): string { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'; }
function iconClock(): string { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="12" height="12"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'; }
function iconUsers(): string { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>'; }
function iconPhone(): string { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z"/></svg>'; }
function iconShield(): string { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'; }
function iconSettings(): string { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>'; }
function iconSparkles(): string { return '<svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10"><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z"/></svg>'; }

function renderPrefabFromConfig(plan: PrefabRenderPlan, common: string, extra: string): string {
  const slots = plan.slots;
  const config = renderConfigForPrefab(plan.prefabId);
  const tone = config?.tone ?? 'neutral';
  const fields = config?.fields ?? ['topic'];
  const unitSuffix: Record<string, string> = { sleepHours: ' 小时' };
  const fieldRows = fields
    .filter((key) => key === 'topic' || key in slots || slots[key])
    .map((key) => {
      const label = fieldLabel(config, key);
      const raw = value(slots[key]);
      const suffix = unitSuffix[key] ?? '';
      return `<p>${escapeHtml(label)}：${raw}${suffix}</p>`;
    })
    .join('');
  const listBlock = config?.list?.length
    ? `<ul>${config.list.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
    : '';
  const noteBlock = config?.note ? `<blockquote>${escapeHtml(config.note)}</blockquote>` : '';
  const actionsBlock = config?.actions?.length
    ? `<div class="player">${config.actions.map((action) => `<button>${escapeHtml(action)}</button>`).join('')}</div>`
    : '';
  const fallbackRow = fieldRows ? '' : `<p>${value(slots.topic || slots.action || slots.eventName)}</p>`;
  return card(tone, `${common}${fieldRows}${fallbackRow}${listBlock}${actionsBlock}${noteBlock}${extra}`);
}

function renderChat(): string {
  return `
    <div class="chatbox">
      <div class="chat-title">0.5B Chat Probe</div>
      <div class="chat-log">
        ${state.chatLog.map((item) => `<div class="chat-line ${item.role}"><strong>${item.role}</strong><span>${escapeHtml(item.text)}</span></div>`).join('')}
      </div>
      <div class="chat-controls">
        <input id="chatInput" value="${escapeHtml(state.chatPrompt)}" ${state.chatBusy ? 'disabled' : ''} />
        <button id="chatSend" ${state.chatBusy ? 'disabled' : ''}>${state.chatBusy ? '...' : 'Send'}</button>
      </div>
    </div>
  `;
}

function card(tone: string, content: string): string {
  return `<div class="prefab-card ${tone}">${content}</div>`;
}

function renderMediumPrefab(plan: PrefabRenderPlan, extra: string, missing: string[]): string {
  const slots = plan.slots;
  const facts = Object.entries(slots).slice(0, 3).map(([key, value]) => `<span>${escapeHtml(key)}=${value ? escapeHtml(value) : '待补充'}</span>`).join('');
  return card('neutral medium-card', `
    <div class="eyebrow">${escapeHtml(plan.intentId)}</div>
    <h2>${titleFor(plan.prefabId, slots)}</h2>
    ${missing.length ? `<div class="missing compact">缺：${escapeHtml(missing.join('、'))}</div>` : ''}
    <div class="slot-row">${facts || '<span>待补充信息</span>'}</div>
    ${extra}
  `);
}

function renderTinyPrefab(plan: PrefabRenderPlan, extra: string, missing: string[]): string {
  const slots = plan.slots;
  const first = Object.entries(slots)[0];
  return card('neutral tiny-card', `
    <div class="tiny-head">
      <strong>${titleFor(plan.prefabId, slots)}</strong>
      <span>${missing.length ? 'needs input' : 'ready'}</span>
    </div>
    <p>${first ? `${escapeHtml(first[0])}: ${escapeHtml(first[1] || '待补充')}` : '待补充信息'}</p>
    ${extra}
  `);
}

function orchestratorForProfile(profile: string): 'local-0.5b' | 'glm51' | 'glm4-flash' {
  if (profile === 'glm51_orchestrator') return 'glm51';
  if (profile === 'glm4_flash_orchestrator') return 'glm4-flash';
  return 'local-0.5b';
}

function isLocalOrchestratorProfile(profile: string): boolean {
  return profile === 'qwen35_2b_orchestrator' || profile === 'qwen05b_orchestrator';
}

function localModelLabel(profile: string): string {
  return profile === 'qwen35_2b_orchestrator' ? 'Qwen3.5 2B' : 'Qwen2.5 0.5B';
}

function titleFor(prefabId: string, slots: Record<string, string>): string {
  const registryTitle = titleForPrefab(prefabId);
  if (registryTitle) return registryTitle;
  return slots.topic ?? '通用 Prefab';
}

function value(input?: string): string {
  return escapeHtml(input || '待补充');
}

function compactText(input: string, maxLength: number): string {
  return input.length > maxLength ? `${input.slice(0, maxLength - 1)}…` : input;
}

function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const style = document.createElement('style');
style.textContent = `
  * { box-sizing: border-box; }
  html, body, #app { height: 100%; }
  body { margin: 0; font-family: Inter, ui-sans-serif, system-ui, "Segoe UI", sans-serif; background: #f4f6fb; color: #172033; overflow: hidden; }
  .shell { height: 100vh; display: grid; grid-template-columns: 360px minmax(0, 1fr); overflow: hidden; }
  .sidebar { min-height: 0; padding: 22px; background: #0f172a; color: #e5ecff; overflow: auto; }
  .brand { font-size: 21px; font-weight: 800; margin-bottom: 8px; }
  .hint, .muted { color: #96a3bd; line-height: 1.5; font-size: 13px; }
  .panel { border: 1px solid rgba(255,255,255,.12); background: rgba(255,255,255,.06); border-radius: 8px; padding: 14px; margin-top: 14px; }
  .panel h2 { font-size: 14px; margin: 0 0 10px; }
  .route-md, pre { white-space: pre-wrap; overflow: auto; font-size: 11px; line-height: 1.45; background: rgba(2,6,23,.46); color: #dbeafe; padding: 10px; border-radius: 8px; }
  .route-graph { display: grid; gap: 6px; }
  .route-node { border: 1px solid rgba(147,197,253,.32); background: rgba(30,41,59,.8); color: #dbeafe; padding: 9px 10px; border-radius: 8px; font-size: 12px; min-width: 0; }
  .route-node.active { border-color: #38bdf8; color: #fff; background: #075985; }
  .route-title { font-weight: 800; margin-bottom: 4px; }
  .route-summary { color: rgba(226,232,240,.82); line-height: 1.35; overflow-wrap: anywhere; }
  .route-node.active .route-summary { color: rgba(255,255,255,.88); }
  .arrow { color: #7dd3fc; text-align: center; font-size: 12px; }
  .debug details { margin-top: 10px; }
  .debug summary { cursor: pointer; color: #bfdbfe; font-size: 12px; }
  .kv { display: flex; justify-content: space-between; gap: 12px; border-bottom: 1px solid rgba(255,255,255,.08); padding: 7px 0; font-size: 12px; }
  .kv span { color: #94a3b8; }
  .workspace { min-height: 0; height: 100vh; padding: 26px; display: grid; grid-template-rows: auto minmax(0, 1fr); gap: 20px; min-width: 0; overflow: auto; align-content: start; }
  .lab { background: #fff; border: 1px solid #dbe3ef; border-radius: 8px; padding: 18px; box-shadow: 0 10px 30px rgba(15,23,42,.06); }
  .lab-title { display: flex; justify-content: space-between; gap: 16px; align-items: start; }
  h1 { margin: 0; font-size: 24px; }
  .lab p { margin: 5px 0 14px; color: #667085; font-size: 13px; }
  textarea { width: 100%; min-height: 120px; resize: vertical; border: 1px solid #ccd5e1; border-radius: 8px; padding: 12px; font: 14px ui-monospace, Consolas, monospace; }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; }
  input, select { min-height: 40px; border: 1px solid #ccd5e1; border-radius: 8px; padding: 8px 10px; background: #fff; }
  #apiBase { flex: 1 1 260px; }
  button { border: 0; border-radius: 8px; background: #2563eb; color: white; padding: 10px 14px; font-weight: 700; cursor: pointer; }
  button.secondary { background: #e2e8f0; color: #0f172a; }
  button:disabled { opacity: .55; cursor: wait; }
  .badge { display: inline-flex; padding: 5px 9px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; font-size: 12px; font-weight: 800; }
  .success { margin-top: 10px; color: #027a48; font-size: 13px; }
  .error { margin-top: 10px; color: #b42318; font-size: 13px; }
  .runtime-status { margin-top: 12px; display: grid; gap: 8px; border: 1px solid #e2e8f0; background: #f8fafc; border-radius: 8px; padding: 10px; font-size: 12px; }
  .runtime-status > div { display: flex; gap: 10px; justify-content: space-between; align-items: start; min-width: 0; }
  .runtime-status span { color: #64748b; }
  .runtime-status strong { color: #0f172a; overflow-wrap: anywhere; text-align: right; }
  .runtime-status details { margin-top: 2px; }
  .runtime-status summary { cursor: pointer; color: #1d4ed8; font-weight: 700; }
  .runtime-status pre { max-height: 180px; background: #0f172a; color: #dbeafe; }
  .health-ok { color: #027a48 !important; }
  .health-error { color: #b42318 !important; }
  .health-checking { color: #92400e !important; }
  .runtime-hint { display: block; color: #92400e !important; margin-top: 4px; text-align: right; }
  .compare-card { background: #fff; border: 1px solid #dbe3ef; border-radius: 8px; padding: 18px; box-shadow: 0 10px 30px rgba(15,23,42,.06); min-width: 0; }
  .compare-title { display: flex; justify-content: space-between; gap: 14px; align-items: start; margin-bottom: 14px; }
  .compare-title h2 { margin: 0; font-size: 20px; }
  .compare-title p { margin: 4px 0 0; color: #667085; font-size: 13px; }
  .compare-grid { display: grid; grid-template-columns: repeat(3, minmax(320px, 1fr)); gap: 16px; align-items: start; }
  .compare-grid.qwen-grid { grid-template-columns: repeat(4, minmax(300px, 1fr)); }
  .compare-column { border: 1px solid #e1e8f2; border-radius: 8px; padding: 14px; background: #f8fafc; display: grid; gap: 12px; justify-items: center; min-width: 0; }
  .column-head { width: 100%; display: flex; justify-content: space-between; gap: 10px; align-items: center; }
  .column-head h3 { margin: 0; font-size: 15px; }
  .status-pill { border-radius: 999px; padding: 4px 8px; background: #dcfce7; color: #166534; font-size: 11px; font-weight: 800; white-space: nowrap; }
  .status-pill.warn { background: #fef3c7; color: #92400e; }
  .metric-bar { width: 100%; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .metric-bar div { border: 1px solid #e2e8f0; background: #fff; border-radius: 8px; padding: 8px; min-width: 0; }
  .metric-bar span { display: block; color: #64748b; font-size: 10px; text-transform: uppercase; }
  .metric-bar strong { display: block; color: #0f172a; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .phone-wrap { display: grid; justify-items: center; align-items: start; min-height: 0; }
  .phone { width: min(390px, 100%); min-height: 680px; border: 10px solid #111827; border-radius: 42px; background: radial-gradient(circle at top right, #1e3a8a, transparent 36%), #020617; color: white; overflow: hidden; box-shadow: 0 24px 80px rgba(15,23,42,.35); display: flex; flex-direction: column; }
  .compare-phone { width: min(360px, 100%); min-height: 620px; }
  .phone-status { height: 54px; display: flex; justify-content: space-between; align-items: center; padding: 0 24px; color: rgba(255,255,255,.8); font-size: 12px; }
  .phone-content { flex: 1; padding: 22px; display: grid; align-items: start; overflow: auto; }
  .home-indicator { width: 120px; height: 4px; border-radius: 99px; background: rgba(255,255,255,.45); margin: 0 auto 18px; }
  .prefab-stack { display: grid; gap: 14px; align-content: start; }
  .react-prefab-host { width: 100%; min-width: 0; }
  .prefab-stack.layout-grid { grid-template-columns: 1fr 1fr; }
  .prefab-stack.layout-grid > :first-child { grid-column: 1 / -1; }
  .prefab-card { border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.1); backdrop-filter: blur(18px); border-radius: 8px; padding: 20px; box-shadow: 0 14px 40px rgba(0,0,0,.22); }
  .prefab-card h2 { margin: 4px 0 12px; font-size: 23px; }
  .prefab-card p, .prefab-card li { color: rgba(255,255,255,.78); line-height: 1.5; }
  .prefab-card blockquote { margin: 14px 0; padding: 12px; border-left: 3px solid rgba(255,255,255,.5); background: rgba(0,0,0,.2); color: rgba(255,255,255,.82); }
  .eyebrow { color: rgba(255,255,255,.55); font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
  .missing { margin: 12px 0; padding: 10px; border: 1px dashed rgba(255,255,255,.34); color: #fde68a; background: rgba(120,53,15,.22); border-radius: 8px; font-size: 13px; }
  .tool-panel { margin-top: 14px; padding: 12px; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; background: rgba(2,6,23,.28); display: grid; gap: 7px; font-size: 12px; }
  .tool-panel p { margin: 0; font-size: 12px; }
  .tool-panel button { justify-self: start; padding: 8px 10px; font-size: 12px; }
  .arkui-root { display: grid; gap: 12px; }
  .arkui-title { border: 1px solid rgba(255,255,255,.16); border-radius: 8px; padding: 16px; background: rgba(255,255,255,.1); }
  .arkui-title h2 { margin: 5px 0 8px; font-size: 22px; }
  .arkui-title p { margin: 0; color: rgba(255,255,255,.74); line-height: 1.45; }
  .arkui-column { display: grid; gap: 10px; }
  .arkui-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: stretch; }
  .arkui-card { border: 1px solid rgba(255,255,255,.16); border-radius: 8px; padding: 14px; background: rgba(15,23,42,.52); display: grid; gap: 8px; }
  .arkui-card h3 { margin: 0; font-size: 16px; }
  .arkui-card p, .arkui-text { margin: 0; color: rgba(255,255,255,.76); line-height: 1.42; }
  .arkui-badge { display: inline-flex; align-items: center; border-radius: 999px; padding: 4px 8px; background: rgba(255,255,255,.14); color: #dbeafe; font-size: 11px; width: fit-content; }
  .arkui-button { width: fit-content; padding: 8px 10px; font-size: 12px; }
  .arkui-input { display: flex; justify-content: space-between; gap: 10px; border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.1); border-radius: 8px; padding: 10px; color: rgba(255,255,255,.76); }
  .arkui-input strong { color: #fff; font-size: 12px; }
  .arkui-list { margin: 0; padding-left: 18px; color: rgba(255,255,255,.78); }
  .arkui-metric { min-width: 120px; flex: 1; display: grid; gap: 4px; border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.1); border-radius: 8px; padding: 10px; }
  .arkui-metric span { color: rgba(255,255,255,.62); font-size: 11px; }
  .arkui-metric strong { font-size: 18px; }
  .arkui-divider { height: 1px; background: rgba(255,255,255,.16); }
  .arkui-notice { display: grid; gap: 4px; border: 1px dashed rgba(255,255,255,.3); border-radius: 8px; padding: 10px; color: #fde68a; background: rgba(120,53,15,.22); }
  .arkui-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .structure-root { display: grid; gap: 12px; }
  .handle-row { display: flex; gap: 6px; flex-wrap: wrap; }
  .handle-row span { border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.1); border-radius: 999px; padding: 4px 8px; color: #dbeafe; font-size: 11px; }
  .medium-card { padding: 15px; }
  .medium-card h2 { font-size: 18px; margin-bottom: 8px; }
  .slot-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
  .slot-row span { border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.1); border-radius: 999px; padding: 4px 7px; font-size: 11px; color: rgba(255,255,255,.82); }
  .compact { font-size: 11px; padding: 7px; margin: 8px 0; }
  .tiny-card { padding: 12px; }
  .tiny-card .tool-panel { margin-top: 8px; padding: 8px; gap: 4px; }
  .tiny-card .tool-panel p { display: none; }
  .tiny-card .tool-panel button { padding: 6px 8px; }
  .tiny-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
  .tiny-head strong { font-size: 13px; line-height: 1.25; }
  .tiny-head span { font-size: 10px; border-radius: 999px; padding: 3px 6px; background: rgba(255,255,255,.14); color: #dbeafe; white-space: nowrap; }
  .tiny-card p { margin: 8px 0 0; font-size: 11px; }
  .warm { background: linear-gradient(135deg, rgba(236,72,153,.24), rgba(249,115,22,.16)); }
  .cyan { background: linear-gradient(135deg, rgba(6,182,212,.25), rgba(37,99,235,.14)); }
  .amber { background: linear-gradient(135deg, rgba(245,158,11,.26), rgba(217,119,6,.13)); }
  .green { background: linear-gradient(135deg, rgba(16,185,129,.22), rgba(20,83,45,.2)); }
  .purple { background: linear-gradient(135deg, rgba(147,51,234,.25), rgba(217,70,239,.16)); }
  .indigo { background: linear-gradient(135deg, rgba(79,70,229,.26), rgba(30,64,175,.14)); }
  .violet { background: linear-gradient(135deg, rgba(124,58,237,.25), rgba(76,29,149,.22)); }
  .blue { background: linear-gradient(135deg, rgba(59,130,246,.25), rgba(14,165,233,.15)); }
  .orange { background: linear-gradient(135deg, rgba(249,115,22,.25), rgba(251,146,60,.14)); }
  .pink { background: linear-gradient(135deg, rgba(244,114,182,.24), rgba(190,24,93,.16)); }
  .red { background: linear-gradient(135deg, rgba(239,68,68,.24), rgba(127,29,29,.22)); }
  .slate, .neutral { background: rgba(30,41,59,.76); }
  .player { display: flex; gap: 8px; flex-wrap: wrap; }
  .chatbox { position: fixed; left: 18px; bottom: 18px; width: 340px; max-width: calc(100vw - 36px); background: #fff; border: 1px solid #dbe3ef; border-radius: 8px; box-shadow: 0 16px 48px rgba(15,23,42,.22); padding: 12px; z-index: 20; }
  .chat-title { font-weight: 800; margin-bottom: 8px; }
  .chat-log { max-height: 210px; overflow: auto; display: grid; gap: 8px; margin-bottom: 8px; }
  .chat-line { display: grid; gap: 2px; font-size: 12px; }
  .chat-line span { white-space: pre-wrap; background: #f1f5f9; border-radius: 8px; padding: 8px; }
  .chat-line.user span { background: #dbeafe; }
  .chat-controls { display: flex; gap: 8px; }
  .chat-controls input { flex: 1; min-width: 0; }
  @media (max-width: 1700px) { .compare-grid.qwen-grid { grid-template-columns: repeat(2, minmax(320px, 1fr)); } }
  @media (max-width: 1500px) { .compare-grid { grid-template-columns: repeat(2, minmax(320px, 1fr)); } }
  @media (max-width: 1100px) { .compare-grid { grid-template-columns: 1fr; } }
  @media (max-width: 960px) { .shell { grid-template-columns: 1fr; } .chatbox { position: static; margin: 0 18px 18px; width: auto; } }

  /* ── HarmonyOS DND widget (focus.dnd_session) ── */
  .dnd-widget {
    position: relative; width: 100%; max-width: 340px; border-radius: 28px; overflow: hidden;
    transition: height .5s cubic-bezier(.23,1,.32,1);
    box-shadow: 0 25px 60px rgba(0,0,0,.5);
    font-family: -apple-system, "HarmonyOS Sans SC", "Segoe UI", system-ui, sans-serif;
    color: #fff;
  }
  .dnd-widget[data-active="0"][data-settings="0"] { height: 150px; }
  .dnd-widget[data-active="1"][data-settings="0"] { height: 195px; }
  .dnd-widget[data-settings="1"] { height: 290px; }
  .dnd-bg-blur { position: absolute; inset: 0; background: rgba(28,28,30,.6); backdrop-filter: blur(40px) saturate(1.4); -webkit-backdrop-filter: blur(40px) saturate(1.4); border: 1px solid rgba(255,255,255,.1); z-index: 0; }
  .dnd-bg-active { position: absolute; inset: 0; background: linear-gradient(135deg, rgba(99,102,241,.2), rgba(168,85,247,.2), rgba(217,70,239,.1)); opacity: 0; transition: opacity .7s ease; z-index: 0; }
  .dnd-widget[data-active="1"] .dnd-bg-active { opacity: 1; }
  .dnd-bg-pulse { position: absolute; top: 0; right: 0; width: 128px; height: 128px; background: rgba(99,102,241,.3); border-radius: 50%; filter: blur(40px); opacity: 0; z-index: 0; }
  .dnd-widget[data-active="1"][data-settings="0"] .dnd-bg-pulse { opacity: 1; animation: dndBreath 2s ease-in-out infinite; }
  @keyframes dndBreath { 0%,100% { transform: scale(1); opacity: .6; } 50% { transform: scale(1.15); opacity: .9; } }
  .dnd-body { position: relative; z-index: 1; width: 100%; height: 100%; display: flex; flex-direction: column; padding: 20px; box-sizing: border-box; }
  /* Header */
  .dnd-head { display: flex; justify-content: space-between; align-items: flex-start; }
  .dnd-head-left { display: flex; align-items: center; gap: 12px; }
  .dnd-icon { position: relative; width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(255,255,255,.1); transition: all .5s ease; color: #d1d5db; }
  .dnd-widget[data-active="1"] .dnd-icon { background: linear-gradient(135deg, #6366f1, #9333ea); box-shadow: 0 0 15px rgba(99,102,241,.5); color: #fff; }
  .dnd-icon-spark { position: absolute; top: 2px; right: 2px; color: rgba(255,255,255,.8); display: none; }
  .dnd-widget[data-active="1"] .dnd-icon-spark { display: block; animation: dndPing 1.6s cubic-bezier(0,0,.2,1) infinite; }
  @keyframes dndPing { 0% { transform: scale(.6); opacity: .9; } 80%,100% { transform: scale(1.6); opacity: 0; } }
  .dnd-head-text { display: flex; flex-direction: column; }
  .dnd-title { font-size: 16px; font-weight: 600; color: #f3f4f6; transition: color .3s ease; }
  .dnd-widget[data-active="1"] .dnd-title { color: #fff; }
  .dnd-subtitle { font-size: 12px; color: #9ca3af; margin-top: 2px; }
  .dnd-widget[data-active="1"] .dnd-subtitle { color: #c7d2fe; }
  /* Switch */
  .dnd-switch { position: relative; width: 48px; height: 28px; border-radius: 99px; border: none; cursor: pointer; background: rgba(255,255,255,.2); transition: background .3s ease; padding: 0; flex-shrink: 0; }
  .dnd-widget[data-active="1"] .dnd-switch { background: #6366f1; }
  .dnd-switch-knob { position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0,0,0,.3); transition: transform .3s cubic-bezier(.23,1,.32,1); }
  .dnd-widget[data-active="1"] .dnd-switch-knob { transform: translateX(20px); }
  /* Main view (tags + countdown) */
  .dnd-main-view { position: absolute; bottom: 20px; left: 20px; width: calc(100% - 40px); transition: all .5s ease; }
  .dnd-widget[data-settings="1"] .dnd-main-view { opacity: 0; transform: translateY(32px); pointer-events: none; }
  .dnd-tags { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
  .dnd-tag { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 12px; font-size: 12px; font-weight: 500; background: rgba(255,255,255,.05); color: #d1d5db; border: 1px solid rgba(255,255,255,.05); cursor: pointer; transition: all .25s ease; }
  .dnd-tag:hover { background: rgba(255,255,255,.1); }
  .dnd-tag:active { transform: scale(.95); }
  .dnd-tag:disabled { cursor: default; opacity: .9; }
  .dnd-widget[data-active="1"] .dnd-tag[data-dnd-tag="duration"] { background: rgba(99,102,241,.2); color: #c7d2fe; border-color: rgba(99,102,241,.3); }
  .dnd-widget[data-active="1"] .dnd-tag[data-dnd-tag="allowed"] { background: rgba(168,85,247,.2); color: #e9d5ff; border-color: rgba(168,85,247,.3); }
  .dnd-tag-ic { display: inline-flex; }
  .dnd-tag-ic svg { display: block; }
  .dnd-widget[data-active="1"] .dnd-tag[data-dnd-tag="duration"] .dnd-tag-ic { color: #818cf8; }
  .dnd-settings-btn { margin-left: auto; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: rgba(255,255,255,.05); color: #9ca3af; border: none; cursor: pointer; transition: all .25s ease; }
  .dnd-settings-btn:hover { background: rgba(255,255,255,.1); color: #fff; }
  /* Countdown */
  .dnd-countdown { overflow: hidden; transition: all .5s ease; max-height: 0; opacity: 0; margin-top: 0; }
  .dnd-widget[data-active="1"] .dnd-countdown { max-height: 96px; opacity: 1; margin-top: 12px; }
  .dnd-divider { width: 100%; height: 1px; background: linear-gradient(90deg, transparent, rgba(255,255,255,.2), transparent); margin-bottom: 12px; }
  .dnd-countdown-row { display: flex; justify-content: space-between; align-items: center; padding: 0 4px; }
  .dnd-countdown-label { font-size: 14px; color: rgba(199,210,254,.8); }
  .dnd-countdown-time { font-size: 20px; font-family: "SF Mono", "Cascadia Code", "Consolas", monospace; font-weight: 500; color: #fff; letter-spacing: .05em; font-variant-numeric: tabular-nums; }
  .dnd-bar { width: 100%; height: 6px; background: rgba(0,0,0,.4); border-radius: 99px; margin-top: 12px; overflow: hidden; box-shadow: 0 1px 2px rgba(0,0,0,.3) inset; }
  .dnd-bar-fill { height: 100%; background: linear-gradient(90deg, #6366f1, #c084fc); border-radius: 99px; transition: width 1s linear; position: relative; overflow: hidden; }
  .dnd-bar-sweep { position: absolute; top: 0; bottom: 0; left: 0; width: 50%; background: linear-gradient(90deg, transparent, rgba(255,255,255,.7), transparent); animation: dndSweep 3s linear infinite; }
  @keyframes dndSweep { 0% { transform: translateX(-100%); opacity: 0; } 10% { opacity: 1; } 50% { transform: translateX(200%); opacity: 0; } 100% { transform: translateX(200%); opacity: 0; } }
  /* Settings view */
  .dnd-settings-view { position: absolute; top: 64px; left: 20px; width: calc(100% - 40px); transition: all .5s ease; display: flex; flex-direction: column; gap: 16px; opacity: 0; transform: translateX(32px); pointer-events: none; }
  .dnd-widget[data-settings="1"] .dnd-settings-view { opacity: 1; transform: none; pointer-events: auto; }
  .dnd-set-group { display: flex; flex-direction: column; gap: 8px; }
  .dnd-set-label-row { display: flex; justify-content: space-between; }
  .dnd-set-label { font-size: 12px; color: #9ca3af; }
  .dnd-set-value { font-size: 12px; color: #fff; font-weight: 500; }
  .dnd-range { width: 100%; height: 6px; background: rgba(255,255,255,.1); border-radius: 99px; appearance: none; -webkit-appearance: none; cursor: pointer; outline: none; }
  .dnd-range::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: 18px; height: 18px; border-radius: 50%; background: #6366f1; box-shadow: 0 0 8px rgba(99,102,241,.5); cursor: pointer; }
  .dnd-range::-moz-range-thumb { width: 18px; height: 18px; border: none; border-radius: 50%; background: #6366f1; box-shadow: 0 0 8px rgba(99,102,241,.5); cursor: pointer; }
  .dnd-range-marks { display: flex; justify-content: space-between; font-size: 10px; color: #6b7280; font-family: monospace; margin-top: 4px; }
  .dnd-seg { display: flex; background: rgba(255,255,255,.05); padding: 4px; border-radius: 12px; gap: 2px; }
  .dnd-seg-btn { flex: 1; font-size: 12px; padding: 6px 0; border-radius: 8px; border: none; background: transparent; color: #9ca3af; cursor: pointer; transition: all .3s ease; }
  .dnd-seg-btn:hover { color: #e5e7eb; }
  .dnd-seg-btn.on { background: rgba(255,255,255,.15); color: #fff; font-weight: 500; box-shadow: 0 1px 3px rgba(0,0,0,.2); }
  .dnd-done { margin-top: 4px; width: 100%; padding: 10px; border-radius: 12px; border: none; background: #fff; color: #000; font-size: 14px; font-weight: 600; cursor: pointer; transition: all .2s ease; }
  .dnd-done:hover { background: #f3f4f6; }
  .dnd-done:active { transform: scale(.98); }
  .dnd-widget .missing { margin: 8px 20px 16px; }

  /* ── Model Screen panel (dual-model observation layer) ── */
  .model-screen { margin: 14px 0; padding: 14px; border: 1px solid rgba(148,163,184,.2); border-radius: 14px; background: rgba(15,23,42,.5); }
  .model-screen h3 { margin: 0 0 10px; font-size: 13px; color: #e2e8f0; }
  .ms-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  @media (max-width: 960px) { .ms-cols { grid-template-columns: 1fr; } }
  .ms-col { padding: 10px; border-radius: 10px; background: rgba(30,41,59,.5); border: 1px solid rgba(148,163,184,.14); }
  .ms-col-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 12px; color: #f1f5f9; margin-bottom: 8px; }
  .ms-status { font-size: 9px; padding: 2px 7px; border-radius: 99px; letter-spacing: .03em; text-transform: uppercase; }
  .ms-status-success { background: rgba(20,83,45,.4); color: #bbf7d0; }
  .ms-status-provider_error, .ms-status-parse_error { background: rgba(127,29,29,.4); color: #fca5a5; }
  .ms-status-validator_fallback { background: rgba(120,53,15,.4); color: #fde68a; }
  .ms-row { font-size: 11px; color: #cbd5e1; margin: 3px 0; line-height: 1.4; }
  .ms-row b { color: #94a3b8; font-weight: 600; margin-right: 4px; }
  .ms-row.muted { color: #64748b; font-size: 10px; }
  .ms-raw summary { cursor: pointer; font-size: 10px; color: #64748b; margin-top: 6px; }
  .ms-raw pre { margin: 6px 0 0; padding: 8px; background: rgba(0,0,0,.3); border-radius: 8px; font-size: 10px; color: #cbd5e1; white-space: pre-wrap; word-break: break-all; max-height: 160px; overflow: auto; }
  .ms-bottom { margin-top: 12px; padding-top: 10px; border-top: 1px dashed rgba(148,163,184,.2); }
  .ms-busy { font-size: 12px; color: #93c5fd; padding: 8px; }
  .ms-error { font-size: 11px; color: #fca5a5; padding: 6px 0; }
`;
document.head.appendChild(style);
