# Local Instruct Models

[简体中文](README.zh.md)

`@miorin/dsh-local-instruct-models` runs small instruction-tuned models on the DSH host
for offline dictation refinement.
No separate inference server is required. Speech recognition has its own network settings.
This plugin never registers models with DSH or changes any model choice.

## Get started

1. Use DSH `0.3.0-rc.4` and a build of **Dictation refinement** with local model support.
   With Node.js 22.18 or newer, run `pnpm install --frozen-lockfile` in this checkout, including optional dependencies.
   Select this directory under **Plugins → Add plugin**.
2. Open **Local Instruct Models** and download Qwen2.5 Instruct 0.5B (491.4 MB) or 1.5B (1.12 GB) from Hugging Face.
   You can cancel a transfer. After verification, reopen **Dictation refinement**,
   choose **Manual → Local** and select the model.
3. If startup is slow, use **Warm up** first.
   The plugin releases memory after three idle minutes.
   Check dates, numbers and negations against the original before sending.

## Storage and limits

Profiles sharing `$DSH_HOME` share verified, resumable model files in `$DSH_HOME/local-instruct-models/models/`
on the host (injected via `dataRoot` in `cordis.patch.yml`, falling back to `DSH_HOME`).
Disabling the plugin stops inference and keeps the files.
Deletion requires confirmation. Use a writable local filesystem with hard link support.
Unexpected files are never overwritten or removed.

Apple Silicon Macs use Metal GPU offload by default (falling back to CPU when unavailable);
Intel Macs, Windows and Linux run on the CPU.
Compatibility depends on system libraries, processor and RAM.
Requests queue and run one passage at a time, with a 4096-token context shared by input and output.
It omits optional context when it cannot verify that the full passage and output allowance will fit.
A missing model, timeout, cancellation or truncated output leaves the original intact.
For general use, configure a model provider directly in DSH.
This plugin exposes no general inference endpoint.

[Project documentation](docs/README.md)
