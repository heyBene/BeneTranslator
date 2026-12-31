#!/bin/bash
set -euo pipefail
# Run from the persistent model directory on a Linux x86-64 host.
fetch() {
  local name=$1 hash=$2 url=$3
  if ! echo "$hash  $name" | sha256sum -c --status 2>/dev/null; then
    curl -fLsS --connect-timeout 15 --retry 4 --retry-all-errors -o "$name.part" "$url"
    echo "$hash  $name.part" | sha256sum -c -
    mv "$name.part" "$name"
  fi
}
fetch mt.gguf 4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7 'https://modelscope.cn/models/Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF/resolve/master/HY-MT1.5-1.8B-Q4_K_M.gguf'
fetch asr.tar.bz2 fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2'
mkdir -p asr
tar xjf asr.tar.bz2 --strip-components=1 -C asr
fetch asr/overlap.onnx 057ee564753071c0b09b5b611648b50ac188d50846bff5f01e9f7bbf1591ea25 'https://huggingface.co/onnx-community/pyannote-segmentation-3.0/resolve/733a93b6473d019a773298e08cefa686894b1854/onnx/model.onnx'
fetch asr/speaker.onnx 53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx'
if [ "${1:-}" = cuda12 ]; then
  base=https://github.com/ggml-org/llama.cpp/releases/download/b13852
  pkg=llama-b13852-bin-ubuntu-cuda-12.8-x64.tar.gz
  fetch cuda.download 5d131e9ef4618f0e8334c305fc9ea32943e5b6d5959710a86186b27a1c148a90 "$base/$pkg"
  fetch cudart-cuda.download 3bf04dfe667a33d22ac579fb8292cb13f0b6c9064034b7c9bec57e720855e236 "$base/cudart-$pkg"
  mkdir -p bin
  for file in cuda.download cudart-cuda.download; do
    tar xzf "$file" --strip-components=1 -C bin
  done
fi
if [ "${1:-}" = vulkan ]; then
  fetch vulkan.tar.gz 708be63c07f224d916753ed9fbb2e8fb47f7959a82ad422c50290dbafcabd54f \
  'https://github.com/ggml-org/llama.cpp/releases/download/b13852/llama-b13852-bin-ubuntu-vulkan-x64.tar.gz'
  mkdir -p bin
  tar xzf vulkan.tar.gz --strip-components=1 -C bin
fi
