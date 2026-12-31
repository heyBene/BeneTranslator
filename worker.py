"""One live presenter, incremental bilingual ASR, latest-only speculative translation."""
import asyncio
import os
import re

import aiohttp
import numpy as np
import sherpa_onnx
import speakers
from aiohttp import web

from common import HEADERS, MIME, ORIGIN, asset, authorized, login, sign, verify

LLAMA = os.getenv('LLAMA', 'http://127.0.0.1:8080')
SECRET = os.environ['STREAM_KEY']
active = asyncio.Lock()
extractor = None


def load_recognizer():
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens='asr/tokens.txt', encoder='asr/encoder.int8.onnx',
        decoder='asr/decoder.onnx', joiner='asr/joiner.int8.onnx',
        sample_rate=16000, num_threads=2, enable_endpoint_detection=True,
        rule1_min_trailing_silence=2.4, rule2_min_trailing_silence=0.65,
        rule3_min_utterance_length=14.0)


def direction(text):
    # Ignore product names and acronyms inside Mandarin sentences.
    han = len(re.findall(r'[\u3400-\u9fff]', text))
    words = len(re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?", text))
    return 'zh' if han and han * 2 >= words else 'en'


def translation_prompt(text, lang):
    target = '英文' if lang == 'zh' else '中文'
    # An unrelated instruction can leak into a translation of a partial word.
    daypart = re.search(r'上午|下午|早上|晚上|凌晨|中午|傍晚|[0-9]\s*[ap]\.?m\.?\b', text, re.I)
    preserve = '保留原文中的日期、时间和上下午信息，' if daypart else ''
    return f'将以下文本翻译为{target}，{preserve}注意只需要输出翻译后的结果，不要额外解释：\n\n{text}'


async def translate(client, text, lang, timeout=12):
    prompt = translation_prompt(text, lang)
    body = {'messages': [{'role': 'user', 'content': prompt}],
            'temperature': 0, 'max_tokens': min(192, 24 + len(text) * 3),
            'repeat_penalty': 1.05}
    async with client.post(LLAMA + '/v1/chat/completions', json=body, timeout=timeout) as result:
        result.raise_for_status()
        return (await result.json())['choices'][0]['message']['content'].strip()


class Captions:
    def __init__(self, ws, recognizer, client):
        self.ws, self.asr, self.client = ws, recognizer, client
        self.stream = recognizer.create_stream()
        self.pending = {}
        self.changed = asyncio.Event()
        self.translated = asyncio.Event()
        self.translated.set()
        self.seq = self.samples = 0
        self.last = ''
        self.voices = None
        self.offset = 0

    def decode(self, raw, finishing=False):
        data = np.frombuffer(raw, '<i2').astype(np.float32) / 32768
        self.stream.accept_waveform(16000, data)
        self.samples += len(data)
        if finishing:
            # Flush the decoder's lookahead without advancing the meeting clock.
            self.stream.accept_waveform(16000, np.zeros(12800, dtype=np.float32))
            self.stream.input_finished()
        if not self.asr.is_ready(self.stream):
            return
        while self.asr.is_ready(self.stream):
            self.asr.decode_stream(self.stream)
        result = self.asr.get_result_all(self.stream)
        final = finishing or self.asr.is_endpoint(self.stream)
        if final and not finishing:
            self.asr.reset(self.stream)
        return result, final

    async def audio(self):
        finishing = False
        while not finishing:
            frame = await self.ws.receive(timeout=12)
            finishing = frame.type == aiohttp.WSMsgType.TEXT and frame.data == 'finish'
            raw = b'' if finishing else frame.data
            if not finishing and (frame.type != aiohttp.WSMsgType.BINARY or
                                  not 0 < len(raw) <= 6400 or len(raw) % 2):
                return
            if self.voices and raw:
                self.voices.feed(raw)
            decoded = await asyncio.to_thread(self.decode, raw, finishing)
            if not decoded:
                continue
            result, final = decoded
            end = self.samples / 16000
            def text(stop=None):
                raw_text = ''.join(result.tokens[self.offset:stop]) if self.offset or stop else result.text
                raw_text = re.sub(r' +(?=[.,!?，。！？])', '', raw_text.strip())
                return re.sub(r'(?<=[一-龥，。！？]) +(?=[一-龥])', '', raw_text)

            split = self.voices.boundary(self.seq, result, self.offset) if self.voices else None
            if split:
                i, at, who = split
                await self.emit(text(i), at, True, revised=True)
                self.offset = i
                self.seq += 1
                self.last = ''
                if self.voices:
                    self.voices.trim(end-at)
            source = text()
            if source and (source != self.last or final):
                await self.emit(source, end, final)
            if self.voices and source:
                if split:
                    await self.voices.assign(self.seq, who)
                self.voices.submit(self.seq, end, final)
            if final:
                if self.voices and not source:
                    self.voices.frames.clear()
                self.offset = 0
                self.last = ''
                self.seq += 1

        waits = [self.translated.wait()]
        if self.voices:
            waits.append(self.voices.work.join())
        await asyncio.wait_for(asyncio.gather(*waits), timeout=12)
        await self.ws.send_json({'finished': True})

    async def emit(self, text, end, final, revised=False):
        self.last = text
        event = dict(id=self.seq, source=text, lang=direction(text), end=end, final=final)
        if revised:
            event['revision'] = 1
        await self.ws.send_json(event)
        if not final and len(text) < 2:
            return
        self.pending[self.seq] = event
        self.translated.clear()
        self.changed.set()
        if len(self.pending) > 4:
            raise RuntimeError('translation backlog')

    async def attribute(self):
        try:
            await self.voices.run()
        except Exception as exc:
            print('Speaker labels unavailable:', type(exc).__name__, flush=True)
            self.voices = None

    async def translations(self):
        previous = None
        while True:
            await self.changed.wait()
            seq = next(iter(self.pending))
            event = self.pending.pop(seq)
            if not self.pending:
                self.changed.clear()
            key = (seq, event['source'])
            if key != previous:
                translation = await translate(self.client, key[1], event['lang'])
                previous = key
            await self.ws.send_json({**event, 'translation': translation})
            if not self.pending:
                self.translated.set()


async def stream(request):
    if request.headers.get('Origin') != ORIGIN:
        raise web.HTTPForbidden()
    count = request.query.get('participants', '8')
    if count not in tuple('12345678'):
        raise web.HTTPBadRequest()
    limit = int(count)
    # A single-target ALB can fail open while the GPU is still warming.
    # Only upgrade after the same readiness check used by the load balancer.
    if not await ready():
        raise web.HTTPServiceUnavailable()
    ws = web.WebSocketResponse(max_msg_size=6400, heartbeat=15, compress=False)
    await ws.prepare(request)
    try:
        token = await ws.receive_str(timeout=6)
        if not verify(token, SECRET):
            await ws.close(code=4001)
        elif active.locked():
            await ws.close(code=4009)
        else:
            async with active, aiohttp.ClientSession() as client:
                captions = Captions(ws, recognizer, client)
                await ws.send_json({'ready': True})
                tasks = [asyncio.create_task(captions.audio()), asyncio.create_task(captions.translations())]
                label_task = None
                if extractor and limit > 1 and request.query.get('speakers') != '0':
                    captions.voices = speakers.Voices(extractor, ws, limit)
                    label_task = asyncio.create_task(captions.attribute())
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in done:
                        task.result()
                finally:
                    if label_task:
                        tasks.append(label_task)
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
    except (TypeError, ConnectionError, TimeoutError, aiohttp.ClientError, RuntimeError) as error:
        if not ws.closed:
            print('stream interrupted', type(error).__name__, flush=True)
            await ws.close(code=1011)
    return ws


async def warm_engine(app):
    # Some GPUs compile kernels lazily even after /health succeeds.
    async def monitor():
        async with aiohttp.ClientSession() as client:
            while True:
                if not await engine_up():
                    warmed.clear()
                elif not warmed.is_set():
                    try:
                        await translate(client, '欢迎参加今天的会议。', 'zh', timeout=300)
                        warmed.set()
                    except (aiohttp.ClientError, TimeoutError):
                        pass
                await asyncio.sleep(5 if warmed.is_set() else 1)
    task = asyncio.create_task(monitor())
    yield
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


warmed = asyncio.Event()


async def ready():
    return warmed.is_set() and await engine_up()


async def engine_up():
    try:
        async with aiohttp.ClientSession() as client, client.get(LLAMA + '/health', timeout=2) as r:
            return r.status == 200
    except (aiohttp.ClientError, TimeoutError):
        return False


async def health(request):
    return web.Response(status=200 if await ready() else 503, headers={'Cache-Control':'no-store'})


async def local(request):
    if request.method in ('GET', 'HEAD') and request.path in MIME:
        return web.Response(text=asset(request.path), headers={**HEADERS, 'Content-Type': MIME[request.path]})
    if request.method != 'POST' or request.headers.get('Origin') != ORIGIN:
        raise web.HTTPForbidden()
    data = await request.json()
    if not isinstance(data, dict):
        raise web.HTTPBadRequest()
    if request.path == '/login':
        cookie = login(data.get('password'))
        if cookie:
            return web.json_response({}, headers={'Set-Cookie': cookie})
    elif authorized(request.headers):
        if request.path in ('/auth', '/stop'):
            return web.json_response({})
        if request.path in ('/start', '/beat') and re.fullmatch('[a-f0-9]{32}', data.get('sid', '')):
            if request.path == '/start' and not await ready():
                return web.json_response({'warming': True})
            if request.path == '/start' and active.locked():
                raise web.HTTPConflict()
            return web.json_response({'state': 'running', 'ticket': sign(data['sid'], 45, SECRET)})
    raise web.HTTPUnauthorized()


if __name__ == '__main__':
    recognizer = load_recognizer()
    if path := os.getenv('SPEAKER_MODEL'):
        try:
            extractor = speakers.load(path)
        except Exception as exc:
            print('Speaker model unavailable:', type(exc).__name__, flush=True)
    app = web.Application(client_max_size=4096)
    app.router.add_get('/stream', stream)
    app.router.add_get('/health', health)
    app.cleanup_ctx.append(warm_engine)
    app.router.add_route('*', '/{path:.*}', local)
    web.run_app(app, host='0.0.0.0', port=8765, access_log=None)
