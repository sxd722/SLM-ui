import type { ArkUIGenerationResult, ArkUINode, ArkUIRenderPlan, CompareGenerationResult, GenerationMetrics } from '../arkui/arkui-engine';
import type { QwenOrchestratorCompareResult, QwenOrchestratorFallbackResult } from '../orchestrator/qwen-orchestrator';
import type { OrchestrationItem, PrefabGenerationResult, PrefabRenderPlan, ToolCallResult } from '../prefab/prefab-engine';
import type { HypothesisCompareResult, UIStructureGenerationResult } from '../structure/structure-engine';
import type { GeneratedA2UICase } from '../inference/types';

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
}

const state: AppState = {
  apiBase: 'http://127.0.0.1:8787',
  profile: 'qwen05b_prefab',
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
  chatLog: [{ role: 'system', text: '左下角可直接和 0.5B 做短对话，方便观察端侧模型原始能力。' }]
};

const root = document.getElementById('app');
if (!root) throw new Error('missing #app root');

const UI_REVISION = 'qwen-progressive-diagnostics-20260615-1';
let currentRequestId = '';
let fallbackAbortController: AbortController | undefined;
let phaseTimer: number | undefined;

render();
void probeApiHealth();

function render(): void {
  root!.innerHTML = `
    <main class="shell">
      <aside class="sidebar">
        <div class="brand">SLM-ui Prefab GenUI</div>
        <p class="hint">0.5B 只做语义匹配和槽位填充；最终 UI 由确定性 Prefab 胖组件渲染。</p>
        ${renderRoute()}
        ${renderDebug()}
      </aside>
      <section class="workspace">
        <div class="lab">
          <div class="lab-title">
            <div>
              <h1>Prompt Lab</h1>
              <p>prompt/context -> qwen05b_prefab -> PrefabRenderPlan -> H5 Prefab</p>
            </div>
            <span class="badge">${escapeHtml(state.profile)}</span>
          </div>
          <textarea id="prompt">${escapeHtml(state.prompt)}</textarea>
          <div class="controls">
            <input id="apiBase" value="${escapeHtml(state.apiBase)}" />
            <select id="profile">
              ${['qwen05b_orchestrator', 'glm51_orchestrator', 'glm4_flash_orchestrator', 'qwen05b_prefab', 'qwen05b_taskcard', 'glm51_api', 'gpt_api'].map((profile) => `<option value="${profile}" ${profile === state.profile ? 'selected' : ''}>${profile}</option>`).join('')}
            </select>
            <button id="generate" ${state.qwenBusy ? 'disabled' : ''}>${state.qwenBusy ? 'Running Qwen 0.5B...' : state.fallbackBusy ? 'Generate New UI' : 'Generate Prefab UI'}</button>
            <button id="resetState" class="secondary" ${state.qwenBusy || state.fallbackBusy ? '' : ''}>Reset UI State</button>
          </div>
          ${renderRuntimeStatus()}
          ${state.status ? `<div class="success">${escapeHtml(state.status)}</div>` : ''}
          ${state.error ? `<div class="error">${escapeHtml(state.error)}</div>` : ''}
        </div>
        ${renderCompare()}
      </section>
      ${renderChat()}
    </main>
  `;
  bindEvents();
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
  state.qwenBusy = state.profile === 'qwen05b_orchestrator';
  state.fallbackBusy = false;
  state.busy = true;
  state.status = '';
  state.error = '';
  state.phase = state.profile === 'qwen05b_orchestrator' ? 'qwen-local' : 'idle';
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
    if (state.profile === 'qwen05b_orchestrator') {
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
    if (currentRequestId === requestId && state.profile !== 'qwen05b_orchestrator') {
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
  if (!binding || state.toolBusyIndex !== undefined) return;
  state.toolBusyIndex = index;
  render();
  try {
    const response = await fetch(`${state.apiBase.replace(/\/$/, '')}/api/prefab-tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolName: binding.selectedTool,
        prefabId: binding.prefabId,
        slots: binding.slots,
        toolArgs: binding.toolArgs
      })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    const result = (await response.json()) as ToolCallResult;
    if (state.result) {
      const next = [...(state.result.toolResults ?? [])];
      next[index] = result;
      state.result = { ...state.result, toolResults: next };
    }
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
  return `<div class="prefab-stack layout-${escapeHtml(result.orchestrationPlan?.composition.layoutMode ?? 'stack')}">${bindings.map((item, index) => renderPrefabItem(item, result.toolResults?.[index], index)).join('')}</div>`;
}

function defaultToolForPrefab(prefabId: string): OrchestrationItem['selectedTool'] {
  const map: Record<string, OrchestrationItem['selectedTool']> = {
    'weather.action_advice': 'weather.getForecast',
    'care.proactive_message': 'message.composeGreeting',
    'focus.dnd_session': 'focus.prepareDndSession',
    'sports.watch_countdown': 'time.resolveCountdownTarget',
    'time.countdown_card': 'time.resolveCountdownTarget',
    'event.countdown_card': 'time.resolveCountdownTarget',
    'shopping.price_decision': 'shopping.prepareDecision',
    'finance.bill_reminder': 'finance.prepareBillReminder',
    'home.iot_control': 'iot.prepareDeviceCommand',
    'mobility.ride_hailing': 'mobility.prepareRideRequest',
    'device.system_governance': 'device.prepareSystemAction',
    'sports.live_companion': 'sports.getLiveContext',
    'media.headphone_music': 'media.preparePlayback',
    'health.sleep_nudge': 'health.prepareSleepNudge',
    'communication.reply_draft': 'communication.prepareReplyDraft',
    'security.privacy_alert': 'security.prepareSafetyChecklist',
    'checklist.preparation': 'checklist.prepareItems'
  };
  if (prefabId.startsWith('generic.')) return 'generic.prepareCard';
  return map[prefabId] ?? 'generic.prepareCard';
}

function renderPrefabItem(item: OrchestrationItem, toolResult: ToolCallResult | undefined, index: number): string {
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
  const common = `
    <div class="eyebrow">${escapeHtml(plan.intentId)}</div>
    <h2>${titleFor(plan.prefabId, slots)}</h2>
    ${missing.length ? `<div class="missing">需要真实数据/补充信息：${escapeHtml(missing.join('、'))}</div>` : ''}
  `;
  if (plan.prefabId === 'time.countdown_card' || plan.prefabId === 'event.countdown_card' || plan.prefabId === 'sports.watch_countdown') {
    return card('green', `${common}<p>事件：${value(slots.eventName)}</p><p>日期：${value(slots.targetDate)}</p><p>时间：${value(slots.targetTime)}</p><p>联赛/赛事：${value(slots.leagueName)}</p><blockquote>当前只展示用户给定信息；缺少开赛时间时不计算虚假倒计时。</blockquote>${extra}`);
  }
  if (plan.prefabId === 'care.proactive_message') {
    return card('warm', `${common}<p>对象：${value(slots.target)}</p><p>原因：${value(slots.reason)}</p><blockquote>请确认后再发送关怀消息，系统不会自动发送。</blockquote>${extra}`);
  }
  if (plan.prefabId === 'mobility.ride_hailing') {
    return card('cyan', `${common}<p>目的地：${value(slots.destination)}</p><p>出发地：${value(slots.origin)}</p>${extra}`);
  }
  if (plan.prefabId === 'device.system_governance') {
    return card('amber', `${common}<p>问题：${value(slots.issue)}</p><p>建议动作：${value(slots.suggestionAction)}</p>${extra}`);
  }
  if (plan.prefabId === 'sports.live_companion') {
    return card('green', `${common}<p>赛事：${value(slots.matchName)}</p><p>比分和赛况需要实时体育数据源。</p>${extra}`);
  }
  if (plan.prefabId === 'media.headphone_music') {
    return card('purple', `${common}<p>设备：${value(slots.deviceName)}</p><p>歌曲：${value(slots.songName)}</p><p>艺人：${value(slots.artist)}</p><div class="player"><button>播放</button><button>暂停</button><button>下一首</button></div>${extra}`);
  }
  if (plan.prefabId === 'health.sleep_nudge') {
    return card('indigo', `${common}<p>睡眠时长：${value(slots.sleepHours)} 小时</p><p>${value(slots.suggestion || slots.targetBedtime)}</p>${extra}`);
  }
  if (plan.prefabId === 'focus.dnd_session') {
    return card('violet', `${common}<p>日程：${value(slots.eventName)}</p><p>持续：${value(slots.duration)}</p><p>例外联系人：${value(slots.allowedContacts)}</p>${extra}`);
  }
  if (plan.prefabId === 'weather.action_advice') {
    return card('blue', `${common}<p>城市：${value(slots.city)}</p><p>日期：${value(slots.date)}</p><p>天气事实需要真实天气数据源，当前只展示意图和待接入状态。</p>${extra}`);
  }
  if (plan.prefabId === 'home.iot_control') {
    return card('orange', `${common}<p>设备：${value(slots.deviceName)}</p><p>动作：${value(slots.action)}</p><p>房间：${value(slots.room)}</p>${extra}`);
  }
  if (plan.prefabId === 'shopping.price_decision') {
    return card('pink', `${common}<p>商品：${value(slots.product)}</p><p>预算：${value(slots.budget)}</p><p>实时价格/库存需要电商数据源。</p>${extra}`);
  }
  if (plan.prefabId === 'finance.bill_reminder') {
    return card('red', `${common}<p>账单：${value(slots.billName)}</p><p>金额：${value(slots.amount)}</p><p>到期日：${value(slots.dueDate)}</p>${extra}`);
  }
  if (plan.prefabId === 'communication.reply_draft') {
    return card('slate', `${common}<p>收件人：${value(slots.recipient)}</p><p>主题：${value(slots.topic)}</p><p>语气：${value(slots.tone)}</p>${extra}`);
  }
  if (plan.prefabId === 'security.privacy_alert') {
    return card('red', `${common}<p>风险：${value(slots.issue)}</p><p>账号：${value(slots.account)}</p>${extra}`);
  }
  if (plan.prefabId === 'checklist.preparation') {
    return card('green', `${common}<p>事项：${value(slots.eventName)}</p><p>日期：${value(slots.targetDate)}</p><ul><li>请补充真实清单项或接入日程上下文</li></ul>${extra}`);
  }
  return card('neutral', `${common}<p>${value(slots.topic || slots.action || slots.eventName)}</p>${extra}`);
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

function titleFor(prefabId: string, slots: Record<string, string>): string {
  const map: Record<string, string> = {
    'care.proactive_message': '主动关怀建议',
    'time.countdown_card': '倒计时卡片',
    'event.countdown_card': '活动倒计时',
    'sports.watch_countdown': '观赛倒计时',
    'mobility.ride_hailing': '出行确认',
    'device.system_governance': '系统治理',
    'sports.live_companion': '赛事实时伴随',
    'media.headphone_music': '耳机音乐控制',
    'health.sleep_nudge': '睡眠提醒',
    'focus.dnd_session': '智能免打扰',
    'weather.action_advice': '天气行动建议',
    'home.iot_control': '智能家居控制',
    'shopping.price_decision': '购物决策',
    'finance.bill_reminder': '账单提醒',
    'communication.reply_draft': '回复草稿',
    'security.privacy_alert': '安全提醒',
    'checklist.preparation': '准备清单'
  };
  return map[prefabId] ?? slots.topic ?? '通用 Prefab';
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
  .prefab-stack.layout-grid { grid-template-columns: 1fr 1fr; }
  .prefab-stack.layout-grid .prefab-card:first-child { grid-column: 1 / -1; }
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
`;
document.head.appendChild(style);
