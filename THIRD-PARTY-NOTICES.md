# Third-party notices

The client includes [dsh-plugin-knobs-ui](https://github.com/miorin-chan/dsh-plugin-knobs-ui) 0.1.1
under the [MIT license](licenses/dsh-plugin-knobs-ui-MIT.txt).

The package manager installs the matching native `@fugood/node-llama-*` 1.8.0 dependency separately.
See [llama.node](https://github.com/mybigday/llama.node) and [llama.cpp](https://github.com/ggml-org/llama.cpp)
for their MIT licenses and upstream notices.

Model files are downloaded only on request from the official Qwen repositories.
The [0.5B](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF)
and [1.5B](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF) releases use Apache License 2.0.
This plugin uses the Q4_K_M quantization.
The npm package contains no weights.
