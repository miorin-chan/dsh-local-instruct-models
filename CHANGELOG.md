# Changelog

## 0.1.2 — 2026-12-26

- Support the DSH 0.4.0 release line.
- Support framed transcript envelopes and few-shot turns in local edits.

## 0.1.1 — 2026-12-22

- Expose native plugin details and search keywords to Atlas, shorten the plugin detail page,
  and align localized copy across eight locales.

## 0.1.0 — 2026-12-21

- Download, verify, resume, warm up and remove private Qwen2.5 models via `@miorin/local-model-cache`
  with `dataRoot` bundle injection.
- Queue concurrent warm-up and edit requests serially, keep warm workers across rejected edits,
  and enable Metal GPU offload on Apple Silicon macOS with CPU fallback.
