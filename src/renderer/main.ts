import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { A2UIAction, A2UICard, A2UICase, A2UISpec } from '../shared/a2ui-types';
import { scoreA2UI, validateA2UI } from '../shared/a2ui-validation';

const demoCases: A2UICase[] = [
  {
    id: 'demo.weather',
    intent: '帮我查一下上海明天的天气',
    a2ui: {
      version: '0.1',
      screen: 'weather.query',
      startCard: 'weather_form',
      state: { city: '上海', date: '明天' },
      cards: [
        {
          id: 'weather_form',
          type: 'form',
          title: '天气查询',
          description: '选择城市和日期',
          fields: [
            { key: 'city', label: '城市', widget: 'text', required: true },
            { key: 'date', label: '日期', widget: 'text', required: true }
          ],
          actions: [{ id: 'search', label: '查询', kind: 'navigate', target: 'weather_summary' }]
        },
        {
          id: 'weather_summary',
          type: 'summary',
          title: '天气结果',
          description: '上海明天多云，适合出行',
          actions: [{ id: 'reset', label: '重新查询', kind: 'reset', target: 'weather_form' }]
        }
      ]
    }
  }
];

@customElement('a2ui-app')
export class A2UIApp extends LitElement {
  @state() private cases: A2UICase[] = demoCases;
  @state() private selectedId = demoCases[0].id;
  @state() private jsonlText = demoCases.map((item) => JSON.stringify(item)).join('\n');
  @state() private loadError = '';
  @state() private promptText = '帮我订一张明天从上海到深圳的机票';
  @state() private apiBase = 'http://127.0.0.1:8787';
  @state() private profileName = 'qwen35_2b_fast';
  @state() private profileOptions = [
    'qwen35_2b_fast',
    'qwen35_2b_planner',
    'qwen35_2b_taskcard',
    'qwen05b_fast',
    'qwen05b_planner',
    'qwen05b_taskcard',
    'qwen15b_cpu',
    'gemma2b_cpu',
    'ollama_qwen15b',
    'gpt_api',
    'glm_api',
    'glm51_api'
  ];
  @state() private promptError = '';
  @state() private promptStatus = '';
  @state() private promptBusy = false;

  static styles = css`
    :host {
      display: block;
      min-height: 100vh;
      color: #172033;
      background: #f6f7fb;
      font-family:
        Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    main {
      display: grid;
      grid-template-columns: 280px minmax(0, 1fr);
      min-height: 100vh;
    }

    aside {
      border-right: 1px solid #dfe3eb;
      background: #ffffff;
      padding: 20px;
    }

    .brand {
      font-size: 18px;
      font-weight: 700;
      margin-bottom: 4px;
    }

    .hint {
      color: #667085;
      font-size: 13px;
      line-height: 1.5;
      margin-bottom: 18px;
    }

    .case-button {
      width: 100%;
      border: 1px solid #d0d5dd;
      background: #ffffff;
      color: #172033;
      border-radius: 8px;
      text-align: left;
      padding: 10px 12px;
      margin-bottom: 8px;
      cursor: pointer;
    }

    .case-button[aria-current='true'] {
      border-color: #2167f3;
      background: #edf3ff;
    }

    section {
      min-width: 0;
      padding: 24px;
    }

    .toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 18px;
    }

    textarea {
      width: 100%;
      min-height: 132px;
      box-sizing: border-box;
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      padding: 12px;
      font: 13px ui-monospace, SFMono-Regular, Consolas, monospace;
      resize: vertical;
    }

    .loader {
      max-width: 760px;
      margin-bottom: 18px;
      background: #ffffff;
      border: 1px solid #dfe3eb;
      border-radius: 8px;
      padding: 16px;
    }

    .generator {
      max-width: 760px;
      margin-bottom: 18px;
      background: #ffffff;
      border: 1px solid #dfe3eb;
      border-radius: 8px;
      padding: 16px;
      box-shadow: 0 8px 24px rgba(16, 24, 40, 0.04);
    }

    .generator-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
    }

    .generator-title h2 {
      margin: 0;
      font-size: 18px;
    }

    .loader-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      margin-top: 10px;
    }

    input[type='file'] {
      max-width: 280px;
    }

    .error {
      color: #b42318;
      font-size: 13px;
      margin-top: 8px;
    }

    .success {
      color: #027a48;
      font-size: 13px;
      margin-top: 8px;
    }

    .inline-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 10px;
      align-items: center;
    }

    .inline-row input,
    .inline-row select {
      min-height: 38px;
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      padding: 8px 10px;
      font: inherit;
      background: #fff;
    }

    .inline-row input[type='text'] {
      flex: 1 1 240px;
    }

    .inline-row select {
      min-width: 180px;
    }

    button {
      border: 0;
      border-radius: 8px;
      background: #2167f3;
      color: #ffffff;
      font-weight: 650;
      padding: 10px 14px;
      cursor: pointer;
    }

    .secondary {
      background: #ffffff;
      color: #172033;
      border: 1px solid #d0d5dd;
    }

    .meta {
      color: #667085;
      font-size: 13px;
    }

    @media (max-width: 820px) {
      main {
        grid-template-columns: 1fr;
      }

      aside {
        border-right: 0;
        border-bottom: 1px solid #dfe3eb;
      }
    }
  `;

  protected firstUpdated(): void {
    const prompt = new URLSearchParams(window.location.search).get('prompt');
    const profile = new URLSearchParams(window.location.search).get('profile');
    const apiBase = new URLSearchParams(window.location.search).get('api');
    const payload = new URLSearchParams(window.location.search).get('case');
    if (prompt) {
      this.promptText = prompt;
    }
    if (profile) {
      this.profileName = profile;
    }
    if (apiBase) {
      this.apiBase = apiBase;
    }
    if (payload) {
      try {
        const parsed = JSON.parse(decodeURIComponent(payload)) as A2UICase;
        this.cases = [parsed];
        this.selectedId = parsed.id;
      } catch (error) {
        console.error('Failed to parse case query parameter', error);
      }
    }
    void this.reloadProfiles();
  }

  render() {
    const selected = this.cases.find((item) => item.id === this.selectedId) ?? this.cases[0];
    return html`
      <main>
        <aside>
          <div class="brand">SLM-ui A2UI</div>
          <div class="hint">Load JSONL cases, render H5 cards, and evaluate interaction readiness.</div>
          ${this.cases.map(
            (item) => html`
              <button
                class="case-button"
                aria-current=${item.id === selected.id ? 'true' : 'false'}
                @click=${() => (this.selectedId = item.id)}
              >
                <strong>${item.id}</strong><br />
                <span class="meta">${item.intent}</span>
              </button>
            `
          )}
        </aside>
        <section>
          <div class="toolbar">
            <div>
              <h1>${selected.id}</h1>
              <div class="meta">${selected.intent}</div>
            </div>
            <button class="secondary" @click=${() => this.downloadSelected(selected)}>Export JSON</button>
          </div>
          <div class="generator">
            <div class="generator-title">
              <h2>Prompt Lab</h2>
              <div class="meta">Send a prompt to the local inference API and preview the generated A2UI.</div>
            </div>
            <textarea
              aria-label="prompt input"
              .value=${this.promptText}
              @input=${(event: Event) => (this.promptText = (event.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="inline-row">
              <input
                type="text"
                aria-label="api base"
                .value=${this.apiBase}
                @input=${(event: Event) => (this.apiBase = (event.target as HTMLInputElement).value)}
              />
              <select
                aria-label="profile"
                .value=${this.profileName}
                @change=${(event: Event) => (this.profileName = (event.target as HTMLSelectElement).value)}
              >
                ${this.profileOptions.map((option) => html`<option value=${option}>${option}</option>`)}
              </select>
              <button ?disabled=${this.promptBusy} @click=${this.generateFromPrompt}>
                ${this.promptBusy ? 'Generating...' : 'Generate A2UI'}
              </button>
              <button class="secondary" @click=${this.reloadProfiles}>Reload Profiles</button>
            </div>
            ${this.promptStatus ? html`<div class="success">${this.promptStatus}</div>` : nothing}
            ${this.promptError ? html`<div class="error">${this.promptError}</div>` : nothing}
          </div>
          <div class="loader">
            <textarea
              aria-label="JSONL input"
              .value=${this.jsonlText}
              @input=${(event: Event) => (this.jsonlText = (event.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="loader-actions">
              <button @click=${this.loadJsonl}>Load JSONL</button>
              <input type="file" accept=".jsonl,.txt,application/jsonl" @change=${this.loadFile} />
            </div>
            ${this.loadError ? html`<div class="error">${this.loadError}</div>` : nothing}
          </div>
          <a2ui-renderer .spec=${selected.a2ui}></a2ui-renderer>
          <a2ui-debug .spec=${selected.a2ui} .caseInfo=${selected}></a2ui-debug>
        </section>
      </main>
    `;
  }

  private loadJsonl = (): void => {
    try {
      const parsed = parseJsonl(this.jsonlText);
      this.cases = parsed;
      this.selectedId = parsed[0].id;
      this.loadError = '';
    } catch (error) {
      this.loadError = (error as Error).message;
    }
  };

  private loadFile = async (event: Event): Promise<void> => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    this.jsonlText = await file.text();
    this.loadJsonl();
  };

  private reloadProfiles = async (): Promise<void> => {
    try {
      const response = await fetch(this.apiBase.replace(/\/$/, '') + '/api/models');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const json = (await response.json()) as { profiles?: Record<string, unknown> };
      const names = Object.keys(json.profiles ?? {});
      if (names.length > 0) {
        this.profileOptions = names;
        if (!names.includes(this.profileName)) {
          this.profileName = names.includes('qwen35_2b_fast') ? 'qwen35_2b_fast' : names[0];
        }
      }
      this.promptStatus = 'Profiles reloaded from local API.';
      this.promptError = '';
    } catch (error) {
      this.promptStatus = 'Local API not available yet, using built-in profile list.';
      this.promptError = '';
    }
  };

  private generateFromPrompt = async (): Promise<void> => {
    this.promptBusy = true;
    this.promptError = '';
    this.promptStatus = '';
    try {
      const response = await fetch(this.apiBase.replace(/\/$/, '') + '/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `prompt.${Date.now()}`,
          prompt: this.promptText,
          profile: this.profileName
        })
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      }
      const generated = (await response.json()) as A2UICase;
      this.cases = [generated, ...this.cases];
      this.selectedId = generated.id;
      if (generated.generationError) {
        this.promptStatus = `Generated ${generated.id} with fallback.`;
        this.promptError = generated.generationError;
      } else {
        const trace = generated.generationTrace;
        const source = trace?.backend ?? trace?.provider ?? generated.generator?.profile ?? this.profileName;
        this.promptStatus = `Generated ${generated.id} using ${generated.generator?.profile ?? this.profileName} (${source}).`;
        this.promptError = '';
      }
      this.loadError = '';
    } catch (error) {
      this.promptError = (error as Error).message;
    } finally {
      this.promptBusy = false;
    }
  };

  private downloadSelected(item: A2UICase): void {
    const blob = new Blob([JSON.stringify(item, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${item.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }
}

function parseJsonl(input: string): A2UICase[] {
  const rows = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line) as A2UICase;
      } catch (error) {
        throw new Error(`Line ${index + 1}: ${(error as Error).message}`);
      }
    });
  if (rows.length === 0) {
    throw new Error('JSONL is empty');
  }
  return rows;
}

@customElement('a2ui-renderer')
export class A2UIRenderer extends LitElement {
  @property({ type: Object }) spec!: A2UISpec;
  @state() private currentCardId = '';
  @state() private localState: Record<string, unknown> = {};

  static styles = css`
    :host {
      display: block;
    }

    .surface {
      max-width: 760px;
      background: #ffffff;
      border: 1px solid #dfe3eb;
      border-radius: 8px;
      padding: 20px;
      box-shadow: 0 8px 24px rgba(16, 24, 40, 0.06);
    }

    .screen {
      color: #667085;
      font-size: 13px;
      margin-bottom: 12px;
    }

    .card-title {
      margin: 0 0 8px;
      font-size: 24px;
      line-height: 1.2;
    }

    .description {
      color: #475467;
      line-height: 1.5;
      margin-bottom: 16px;
    }

    .field {
      display: grid;
      gap: 6px;
      margin-bottom: 12px;
    }

    label {
      font-weight: 650;
      font-size: 13px;
    }

    input,
    select {
      min-height: 38px;
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      padding: 8px 10px;
      font: inherit;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 18px;
    }

    button {
      border: 0;
      border-radius: 8px;
      background: #2167f3;
      color: #ffffff;
      font-weight: 650;
      padding: 10px 14px;
      cursor: pointer;
    }

    .list {
      display: grid;
      gap: 10px;
    }

    .item {
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      padding: 12px;
      background: #fbfcff;
    }

    .state {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
    }

    .state-item {
      background: #f6f7fb;
      border-radius: 8px;
      padding: 10px;
    }

    .state-key {
      color: #667085;
      font-size: 12px;
      margin-bottom: 4px;
    }

    .metric-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 10px;
      margin: 12px 0;
    }

    .metric {
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      padding: 12px;
      background: #fbfcff;
    }

    .metric strong {
      display: block;
      font-size: 22px;
      margin-top: 4px;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin: 12px 0;
      font-size: 14px;
    }

    th,
    td {
      border-bottom: 1px solid #e4e7ec;
      padding: 8px;
      text-align: left;
    }
  `;

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('spec') && this.spec) {
      this.currentCardId = this.spec.startCard;
      this.localState = { ...this.spec.state };
    }
  }

  render() {
    if (!this.spec) return nothing;
    const card = this.spec.cards.find((item) => item.id === this.currentCardId) ?? this.spec.cards[0];
    return html`
      <div class="surface" data-a2ui-screen=${this.spec.screen} data-a2ui-card=${card.id}>
        <div class="screen">${this.spec.screen}</div>
        ${this.renderCard(card)}
      </div>
    `;
  }

  private renderCard(card: A2UICard) {
    return html`
      <h2 class="card-title">${card.title}</h2>
      ${card.description ? html`<div class="description">${card.description}</div>` : nothing}
      ${card.variant === 'countdown_clock' ? this.renderCountdown(card) : nothing}
      ${card.variant === 'weather_summary' || card.variant === 'metric_card' ? this.renderMetrics(card) : nothing}
      ${card.variant === 'weekly_weather_table' || card.variant === 'comparison_table' ? this.renderTable(card) : nothing}
      ${card.type === 'form' ? this.renderForm(card) : nothing}
      ${(card.type === 'summary' || card.type === 'confirm' || card.type === 'success') && !card.variant ? this.renderState() : nothing}
      ${card.type === 'list' && card.variant !== 'weekly_weather_table' && card.variant !== 'comparison_table' ? this.renderList(card) : nothing}
      ${card.type === 'detail' ? this.renderDetail(card) : nothing}
      ${this.renderActions(card)}
    `;
  }

  private renderCountdown(card: A2UICard) {
    const target = String(card.items?.find((item) => item.name === '目标日期')?.summary ?? this.localState.targetDate ?? '待选择');
    return html`
      <div class="metric-grid">
        <div class="metric">
          <span>目标</span>
          <strong>${target}</strong>
        </div>
        <div class="metric">
          <span>状态</span>
          <strong>倒计时中</strong>
        </div>
      </div>
    `;
  }

  private renderMetrics(card: A2UICard) {
    return html`
      <div class="metric-grid">
        ${(card.items ?? []).map(
          (item) => html`
            <div class="metric">
              <span>${String(item.name ?? '')}</span>
              <strong>${String(item.summary ?? '')}</strong>
            </div>
          `
        )}
      </div>
    `;
  }

  private renderTable(card: A2UICard) {
    const rows = card.items ?? [];
    const keys = Object.keys(rows[0] ?? {});
    return html`
      <table>
        <thead>
          <tr>${keys.map((key) => html`<th>${key}</th>`)}</tr>
        </thead>
        <tbody>
          ${rows.map((row) => html`<tr>${keys.map((key) => html`<td>${String(row[key] ?? '')}</td>`)}</tr>`)}
        </tbody>
      </table>
    `;
  }

  private renderForm(card: A2UICard) {
    return html`
      ${(card.fields ?? []).map(
        (field) => html`
          <div class="field">
            <label for=${field.key}>${field.label}</label>
            ${field.widget === 'select'
              ? html`
                  <select
                    id=${field.key}
                    .value=${String(this.localState[field.key] ?? '')}
                    @change=${(event: Event) => this.setStateValue(field.key, (event.target as HTMLSelectElement).value)}
                  >
                    ${(field.options ?? []).map((option) => html`<option value=${option}>${option}</option>`)}
                  </select>
                `
              : html`
                  <input
                    id=${field.key}
                    type=${field.widget === 'number' ? 'number' : field.widget === 'date' ? 'date' : 'text'}
                    .value=${String(this.localState[field.key] ?? '')}
                    @input=${(event: Event) => this.setStateValue(field.key, (event.target as HTMLInputElement).value)}
                  />
                `}
          </div>
        `
      )}
    `;
  }

  private renderState() {
    return html`
      <div class="state">
        ${Object.entries(this.localState).map(
          ([key, value]) => html`
            <div class="state-item">
              <div class="state-key">${key}</div>
              <div>${String(value)}</div>
            </div>
          `
        )}
      </div>
    `;
  }

  private renderList(card: A2UICard) {
    return html`
      <div class="list">
        ${(card.items ?? []).map(
          (item, index) => html`
            <div class="item" @click=${() => this.setStateValue('selectedItem', item)}>
              <strong>${String(item.name ?? `Item ${index + 1}`)}</strong>
              <div>${String(item.summary ?? JSON.stringify(item))}</div>
            </div>
          `
        )}
      </div>
    `;
  }

  private renderDetail(card: A2UICard) {
    return html`<pre>${JSON.stringify(card.items?.[0] ?? this.localState, null, 2)}</pre>`;
  }

  private renderActions(card: A2UICard) {
    return html`
      <div class="actions">
        ${(card.actions ?? []).map(
          (action) => html`<button data-a2ui-action=${action.id} @click=${() => this.runAction(action)}>${action.label}</button>`
        )}
      </div>
    `;
  }

  private setStateValue(key: string, value: unknown): void {
    this.localState = { ...this.localState, [key]: value };
  }

  private runAction(action: A2UIAction): void {
    if (action.kind === 'reset') {
      this.localState = { ...this.spec.state };
      this.currentCardId = action.target ?? this.spec.startCard;
      return;
    }

    if (action.kind === 'update_state' && action.state) {
      this.localState = { ...this.localState, ...action.state };
    }

    if (action.kind === 'submit') {
      this.localState = { ...this.localState, submitted: true };
    }

    if (action.target) {
      this.currentCardId = action.target;
    }
  }
}

@customElement('a2ui-debug')
export class A2UIDebug extends LitElement {
  @property({ type: Object }) spec!: A2UISpec;
  @property({ type: Object }) caseInfo!: A2UICase | undefined;

  static styles = css`
    :host {
      display: block;
      max-width: 760px;
      margin-top: 16px;
    }

    details {
      border: 1px solid #dfe3eb;
      border-radius: 8px;
      background: #ffffff;
      padding: 12px;
    }

    pre {
      overflow: auto;
      font-size: 12px;
      line-height: 1.5;
    }

    .trace-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin: 12px 0;
    }

    .trace-item {
      border: 1px solid #eef1f6;
      border-radius: 8px;
      padding: 8px;
      background: #fbfcff;
      min-width: 0;
    }

    .trace-label {
      color: #667085;
      font-size: 11px;
      margin-bottom: 4px;
      text-transform: uppercase;
    }

    .trace-value {
      overflow-wrap: anywhere;
      font-size: 13px;
      font-weight: 650;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      border-radius: 999px;
      padding: 3px 8px;
      color: #1849a9;
      background: #eff4ff;
      font-size: 12px;
      font-weight: 700;
    }

    .badge.warn {
      color: #93370d;
      background: #fff6ed;
    }

    .diag-section {
      margin-top: 12px;
    }

    .diag-section h4 {
      margin: 0 0 6px;
      font-size: 13px;
    }

    @media (max-width: 720px) {
      .trace-grid {
        grid-template-columns: 1fr;
      }
    }
  `;

  render() {
    const validation = validateA2UI(this.spec);
    const trace = this.caseInfo?.generationTrace;
    return html`
      <details>
        <summary>Score ${scoreA2UI(this.spec)} / 100 - ${validation.valid ? 'valid' : 'invalid'}</summary>
        ${trace
          ? html`
              <div class="diag-section">
                <h4>Generation Diagnostics</h4>
                <span class=${`badge ${trace.normalizationApplied ? 'warn' : ''}`}>
                  ${sourceLabel(trace.provider)} / ${trace.backend ?? 'unknown backend'}
                </span>
                <div class="trace-grid">
                  ${traceItem('profile', trace.profile)}
                  ${traceItem('model', trace.model)}
                  ${traceItem('runtime', trace.runtime)}
                  ${traceItem('mode', trace.generationMode ?? 'raw-a2ui')}
                  ${traceItem('attempt', String(trace.attempt))}
                  ${traceItem('elapsed', trace.elapsedMs === undefined ? 'n/a' : `${trace.elapsedMs}ms`)}
                  ${traceItem('normalized', trace.normalizationApplied ? trace.normalizationReason ?? 'yes' : 'no')}
                  ${traceItem('compiler', trace.compilerApplied ? trace.compilerTemplate ?? 'applied' : 'no')}
                  ${traceItem('contribution', trace.modelContribution ?? 'a2ui')}
                  ${traceItem('task', trace.taskId ?? 'n/a')}
                  ${traceItem('recipe', trace.recipeId ?? 'n/a')}
                  ${traceItem('confidence', trace.taskCardConfidence === undefined ? 'n/a' : String(trace.taskCardConfidence))}
                </div>
                <div class="diag-section">
                  <h4>Raw Model Output</h4>
                  <pre>${trace.rawOutput ?? this.caseInfo?.rawOutput ?? ''}</pre>
                </div>
                ${trace.parsedPlan
                  ? html`
                      <div class="diag-section">
                        <h4>Parsed A2UIPlan</h4>
                        <pre>${JSON.stringify(trace.parsedPlan, null, 2)}</pre>
                      </div>
                    `
                  : nothing}
                ${trace.parsedTaskCardPlan
                  ? html`
                      <div class="diag-section">
                        <h4>Parsed TaskCardPlan</h4>
                        <pre>${JSON.stringify(trace.parsedTaskCardPlan, null, 2)}</pre>
                      </div>
                    `
                  : nothing}
                ${trace.extractedJson
                  ? html`
                      <div class="diag-section">
                        <h4>Extracted JSON</h4>
                        <pre>${trace.extractedJson}</pre>
                      </div>
                    `
                  : nothing}
                <div class="diag-section">
                  <h4>Trace Metadata</h4>
                  <pre>${JSON.stringify(
                    {
                      provider: trace.provider,
                      backend: trace.backend,
                      endpoint: trace.endpoint,
                      modelPath: trace.modelPath,
                      parameters: trace.parameters,
                      validationErrors: trace.validationErrors,
                      generationMode: trace.generationMode,
                      fewshotIds: trace.fewshotIds,
                      compilerApplied: trace.compilerApplied,
                      compilerTemplate: trace.compilerTemplate,
                      modelContribution: trace.modelContribution,
                      taskId: trace.taskId,
                      recipeId: trace.recipeId,
                      taskCardConfidence: trace.taskCardConfidence,
                      recipeCompileSuccess: trace.recipeCompileSuccess,
                      policyRepairs: trace.policyRepairs,
                      prompts: trace.prompts
                    },
                    null,
                    2
                  )}</pre>
                </div>
              </div>
            `
          : nothing}
        ${this.caseInfo?.generator
          ? html`
              <pre>${JSON.stringify({ generator: this.caseInfo.generator, generationError: this.caseInfo.generationError }, null, 2)}</pre>
            `
          : nothing}
        <pre>${JSON.stringify({ validation, spec: this.spec }, null, 2)}</pre>
      </details>
    `;
  }
}

function traceItem(label: string, value: string) {
  return html`
    <div class="trace-item">
      <div class="trace-label">${label}</div>
      <div class="trace-value">${value}</div>
    </div>
  `;
}

function sourceLabel(provider: string): string {
  if (provider === 'local-gguf') return 'Local GGUF';
  if (provider === 'ollama') return 'Ollama';
  if (provider === 'api') return 'API';
  return provider;
}
