# Changelog

## Unreleased

- Download, verify, resume, warm up and remove private Qwen2.5 models via `@miorin/local-model-cache`
  with `dataRoot` bundle injection.
- Queue concurrent warm-up and edit requests serially, keep warm workers across rejected edits,
  and enable Metal GPU offload on Apple Silicon macOS with CPU fallback.
