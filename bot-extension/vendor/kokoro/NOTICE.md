# Third-party files (the Kokoro voice)

Copied unchanged from npm. To update, `npm install --ignore-scripts kokoro-js@<version>` in an empty folder and copy the same files.

| File | From | Licence |
|---|---|---|
| `kokoro.web.js` | `kokoro-js` 1.2.1 (bundles `@huggingface/transformers` 3.5.1, `onnxruntime-web` 1.22.0-dev.20250409, `phonemizer` 1.2.1) | Apache 2.0 (kokoro-js, transformers, phonemizer), MIT (onnxruntime) |
| `ort-wasm-simd-threaded.jsep.mjs` / `.wasm` | `onnxruntime-web` 1.22.0-dev.20250409 | MIT, © Microsoft Corporation |

The voice model (`onnx-community/Kokoro-82M-v1.0-ONNX`, Apache 2.0) is not in this folder: the browser downloads it from Hugging Face the first time the voice is chosen.

**Before giving this extension to other people:** `phonemizer` turns text into sounds with [eSpeak NG](https://github.com/espeak-ng/espeak-ng), which is licensed under the GPL 3.0, although the `phonemizer` package itself says Apache 2.0. Using it yourself is fine; distributing it may carry GPL duties.
