import { spawn } from 'node:child_process';
import type { InferenceRuntime } from './runtime';
import { formatPrompt, resolveModelPath } from './runtime';
import type { RuntimeGenerationOptions, RuntimeResponse } from './types';
import { getLlama, LlamaChatSession } from 'node-llama-cpp';

export interface LlamaCppBinaryOptions {
  binaryPath?: string;
}

export class LlamaCppRuntime implements InferenceRuntime {
  constructor(private readonly binaryOptions: LlamaCppBinaryOptions = {}) {}

  async generate(options: RuntimeGenerationOptions): Promise<RuntimeResponse> {
    const modelPath = resolveModelPath(options.profile);
    const prompt = formatPrompt(options.systemPrompt, options.userPrompt);

    try {
      const text = await generateWithNodeLlamaCpp(modelPath, prompt);
      return { text, backend: 'node-llama-cpp', raw: { backend: 'node-llama-cpp', modelPath } };
    } catch (nodeError) {
      const binary = this.binaryOptions.binaryPath ?? process.env.LLAMA_CLI_PATH ?? 'llama-cli';
      try {
        const args = [
          '--model',
          modelPath,
          '--ctx-size',
          String(options.profile.ctxSize),
          '--threads',
          String(options.profile.threads),
          '--temp',
          String(options.profile.temperature),
          '--top-p',
          String(options.profile.topP),
          '--repeat-penalty',
          String(options.profile.repeatPenalty),
          '--predict',
          String(options.profile.maxTokens),
          '--gpu-layers',
          String(options.profile.gpuLayers ?? 0),
          '--no-display-prompt',
          '--simple-io',
          '-p',
          prompt
        ];

        const { stdout, stderr, code } = await spawnCollect(binary, args);
        if (code !== 0) {
          throw new Error(`llama.cpp exited with code ${code}: ${stderr || stdout}`);
        }

        return { text: stdout.trim(), backend: 'llama-cli', raw: { stdout, stderr, code, backend: 'llama-cli' } };
      } catch (cliError) {
        throw new Error(
          `node-llama-cpp failed: ${(nodeError as Error).message}\nllama.cpp fallback failed: ${
            (cliError as Error).message
          }`
        );
      }
    }
  }
}

const modelLoadCache = new Map<string, Promise<Awaited<ReturnType<typeof loadNodeModel>>>>();

async function generateWithNodeLlamaCpp(modelPath: string, prompt: string): Promise<string> {
  const model = await getCachedNodeModel(modelPath);
  const context = await model.createContext();
  const session = new LlamaChatSession({ contextSequence: context.getSequence() });
  return session.prompt(prompt);
}

async function getCachedNodeModel(modelPath: string) {
  const cached = modelLoadCache.get(modelPath);
  if (cached) {
    return cached;
  }
  const loaded = loadNodeModel(modelPath);
  modelLoadCache.set(modelPath, loaded);
  return loaded;
}

async function loadNodeModel(modelPath: string) {
  const llama = await getLlama();
  return llama.loadModel({ modelPath });
}

function spawnCollect(command: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ stdout, stderr, code: code ?? -1 });
    });
  });
}
