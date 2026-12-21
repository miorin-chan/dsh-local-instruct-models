import { defineModel, type Model } from '@miorin/local-model-cache'

export interface LocalInstructModel {
  readonly id: string
  readonly name: string
  readonly bytes: number
  readonly file: string
  readonly model: Model
}

function single(
  id: string, name: string, repo: string, revision: string,
  file: string, bytes: number, sha256: string,
): LocalInstructModel {
  return {
    id, name, bytes, file,
    model: defineModel({
      id,
      source: { type: 'huggingface', repo, revision },
      files: [{ path: file, bytes, sha256 }],
    }),
  }
}

// Single-file GGUF snapshots from the publisher's repositories. Both models
// use the same ChatML template and tokenizer control tokens.
export const models: readonly LocalInstructModel[] = [
  single(
    'qwen2.5-0.5b-instruct', 'Qwen2.5 0.5B Instruct',
    'Qwen/Qwen2.5-0.5B-Instruct-GGUF', '9217f5db79a29953eb74d5343926648285ec7e67',
    'qwen2.5-0.5b-instruct-q4_k_m.gguf', 491_400_032,
    '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db',
  ),
  single(
    'qwen2.5-1.5b-instruct', 'Qwen2.5 1.5B Instruct',
    'Qwen/Qwen2.5-1.5B-Instruct-GGUF', '91cad51170dc346986eccefdc2dd33a9da36ead9',
    'qwen2.5-1.5b-instruct-q4_k_m.gguf', 1_117_320_736,
    '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
  ),
]

export interface LocalEntry {
  id: string
  name: string
  bytes: number
  phase: 'missing' | 'checking' | 'downloading' | 'ready' | 'failed' | 'invalid' | 'removing'
  received: number
  removable: boolean
  warm: boolean
}
