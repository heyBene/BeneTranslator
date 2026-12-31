# BeneTranslator

Self-hosted Chinese ↔ English meeting captions. Speak either language and display the original and translation together in a browser. Audio streams to your own server. No external speech or translation API key is required.

中英文会议实时互译。浏览器采集麦克风，服务器运行识别、翻译和说话人区分模型。每次部署支持一场进行中的会议。

- **全屏字幕**按语音时间对齐原文、译文和波形，可回看和缩放。
- **说话人区分**可选，自动判断或填入 1–8 人作为上限。点击标签可以改名。标签是估计结果，重连后会重新分配。
- **会议记录**在点击「结束」后下载双语 TXT，包含时间戳和发言人。刷新、关闭页面或开始下一场前请先下载。服务端不持久保存会议录音和字幕。

## Docker quick start

Use a Linux x86-64 host with Docker Engine, Compose 2.24.4+, Bash, curl, OpenSSL, tar, bzip2 and GPU drivers. The default profile uses Vulkan with a render device at `/dev/dri/renderD128`. For NVIDIA, install the NVIDIA Container Toolkit with CDI and check the device list with `nvidia-ctk cdi list`.

Review the [model terms](web/license.txt) **before running the installer**. The default translation model has geographic and use restrictions, including exclusions for the EU, UK and South Korea. The installer downloads models and binaries from the upstream URLs in [fetch.sh](infra/fetch.sh) and checks their SHA-256 hashes. Model weights are not bundled.

From the project root, choose **one** command. Use localhost when the browser and containers are on the same computer.

```sh
# Vulkan
bash infra/nas.sh http://localhost:8765 vulkan

# NVIDIA with CUDA 12.8 compatible drivers
GPU_ID=0 bash infra/nas.sh http://localhost:8765 cuda12
```

Open http://localhost:8765 after the models warm up. Read the generated host code privately from `.local/access.txt`. Select **开始翻译**, enter the code and allow microphone access. Select **结束** to finish, then **下载会议记录** to save your transcript. The model stays warm between meetings.

```sh
docker compose ps
curl --fail http://127.0.0.1:8765/health
docker compose down
```

## Remote access

For a separate presentation device, replace the localhost argument with your exact HTTPS origin, for example `https://captions.example.org`. Proxy the site and WebSocket upgrades for `/stream` to `127.0.0.1:8765`. Preserve the Origin header. Use a trusted TLS certificate and restrict access to intended users. Apply login rate limits at your proxy. Keep the model endpoint private.

The first run writes `.env`. For later changes edit that file directly and run `docker compose up -d`. Keep `.env`, `.local/`, transcripts and proxy logs private. Obtain participants’ consent before capturing speech. The host session cookie lasts 90 days. Use a trusted device.

## Development

- Python 3.12 in a virtual environment — `python -m pip install -r requirements.txt pytest` and `python -m pytest -q`.
- Browser tests — on macOS with Chrome, Node.js 20+ and the Tingting and Samantha system voices, run `npm ci`, `python3 tests/speech.py`, then `npm test`. These tests use synthetic audio and simulated server events.
- Optional integration tests — run `npm run test:home` or `npm run test:live` against an idle local test deployment. Set `URL` to override the localhost default. The live test uses the test installation’s `.local/access.txt` and occupies the meeting slot.

## Licensing

Original application code is released under the [MIT License](LICENSE). Third-party components and weights retain their own terms. Review [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), [3D-Speaker](https://github.com/modelscope/3D-Speaker), [pyannote segmentation](https://huggingface.co/pyannote/segmentation-3.0), [llama.cpp](https://github.com/ggml-org/llama.cpp) and the [Tencent HY model license](web/license.txt). When offering a service, identify the actual provider and display the required notices. Tencent is not affiliated with and does not sponsor or endorse this project.
