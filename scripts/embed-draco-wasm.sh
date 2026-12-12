#!/usr/bin/env bash
# Regenerate src/io/draco/dracoDecoderWasm.ts: embeds the Draco decoder WASM as
# base64 so a Draco glTF decodes with no separate .wasm file to host and no
# network fetch, the same way in the browser, a Web Worker, and Node.
set -euo pipefail
cd "$(dirname "$0")/.."
WASM=node_modules/draco3d/draco_decoder.wasm
{
  echo "// AUTO-GENERATED. Do not edit. Regenerate with scripts/embed-draco-wasm.sh"
  echo "// Source: draco3d/draco_decoder.wasm, the Draco mesh decoder (Apache-2.0)."
  printf 'export const DRACO_DECODER_WASM_BASE64 =\n  "'
  base64 < "$WASM" | tr -d '\n'
  printf '";\n'
} > src/io/draco/dracoDecoderWasm.ts
echo "wrote src/io/draco/dracoDecoderWasm.ts ($(wc -c < src/io/draco/dracoDecoderWasm.ts) bytes)"
