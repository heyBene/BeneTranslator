"""Anonymous, per-stream voice profiles. No audio or profiles on disk."""
import asyncio
from collections import deque

import numpy as np
import sherpa_onnx


def load(path):
    import onnxruntime as ort
    from pathlib import Path
    ex = sherpa_onnx.SpeakerEmbeddingExtractor(
        sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=path, num_threads=2))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    seg = ort.InferenceSession(str(Path(path).with_name('overlap.onnx')), options,
                               providers=['CPUExecutionProvider'])
    return ex, seg


def overlapping(seg, audio):
    # pyannote segmentation 3.0 powerset classes 4-6 represent two simultaneous voices.
    info = seg.get_inputs()[0]
    size = info.shape[-1]
    if isinstance(size, int):
        audio = np.pad(audio[-size:], (max(0, size-len(audio)), 0))
    output = seg.run(None, {info.name: audio[None,None,:]})[0][0]
    labels = output.argmax(axis=-1)
    return np.sum(labels >= 4) >= max(18, .28*np.sum(labels > 0))



def unit(v):
    return v / max(np.linalg.norm(v), 1e-8)


def embedding(extractor, audio):
    # Remove quiet edges, retaining short internal pauses and low-energy consonants.
    frames = audio[:len(audio)//320*320].reshape(-1, 320)
    if not len(frames):
        return None
    rms = np.sqrt(np.mean(frames**2, axis=1))
    voiced = np.flatnonzero(rms > max(.002, np.percentile(rms, 90)*.10))
    if len(voiced) < 22 or voiced[-1] - voiced[0] < 27:
        return None
    stream = extractor.create_stream()
    stream.accept_waveform(16000, audio[max(0,voiced[0]-2)*320:(voiced[-1]+3)*320])
    stream.input_finished()
    if not extractor.is_ready(stream):
        return None
    return unit(np.asarray(extractor.compute(stream)))


class Voices:
    def __init__(self, extractor, ws, limit=8):
        self.limit = limit
        self.unknown = []
        self.extractor, self.seg = extractor
        self.ws = ws
        self.profiles = []
        self.frames = deque(maxlen=32)
        self.work = asyncio.Queue(maxsize=4)
        self.next_at = 0
        self.labels = {}
        self.change = None
        self.candidate = None
        self.turn = -1

    def feed(self, raw):
        self.frames.append(raw)

    def submit(self, seq, end, final):
        if end >= self.next_at or final:
            if self.work.full():
                self.work.get_nowait()
                self.work.task_done()
            self.work.put_nowait((seq, end, final, b''.join(self.frames)))
            self.next_at = end + .46
        if final:
            self.frames.clear()
            self.next_at = 0

    def match(self, vector):
        """Keep uncertain voices unassigned instead of forcing a nearest match."""
        scores = [float(profile @ vector) for profile in self.profiles]
        if not scores:
            return None, 0.
        best = int(np.argmax(scores))
        score = scores[best]
        runner_up = max((s for i,s in enumerate(scores) if i != best), default=0.)
        # When the room is full, allow moderate similarity only with a clear lead.
        cutoff = .35 if len(scores) == self.limit and score-runner_up >= .12 else .42
        return (best if score >= cutoff and score-runner_up >= .045 else None), score

    def enroll(self, vector):
        if len(self.profiles) >= self.limit:
            return None
        self.profiles.append(vector)
        return len(self.profiles)-1

    def identify(self, vector, end):
        known, score = self.match(vector)
        if known is not None or len(self.profiles) >= self.limit:
            self.unknown.clear()
            return known
        # Overlapping short windows are noisy. Require sustained, distinct
        # evidence, especially before adding a third or later identity.
        many = len(self.profiles) >= 2
        if score >= (.35 if many else .36):
            self.unknown.clear()
            return None
        if self.unknown and self.unknown[0][1] @ vector < .50:
            self.unknown.clear()
        self.unknown.append((end, vector))
        minimum = .85 if many else .38
        if end-self.unknown[0][0] < minimum:
            return None
        center = unit(np.mean([v for _,v in self.unknown],axis=0))
        self.unknown.clear()
        known, score = self.match(center)
        if score >= (.35 if many else .36):
            return known
        return self.enroll(center)

    def trim(self, duration):
        keep = max(1, round(duration/.08))
        while len(self.frames) > keep:
            self.frames.popleft()

    async def run(self):
        while True:
            seq, end, final, raw = await self.work.get()
            try:
                await self.process(seq, end, final, raw)
            finally:
                self.work.task_done()

    async def process(self, seq, end, final, raw):
        samples = np.frombuffer(raw, '<i2').astype(np.float32) / 32768
        if self.turn != seq:
            self.turn = seq
            self.unknown.clear()
            self.labels = {i:v for i,v in self.labels.items() if i >= seq-1}
            self.candidate = None
            self.change = None
        old = self.labels.get(seq)
        if old == -1:
            return
        if len(samples) >= 16000 and (final or end >= getattr(self, 'next_overlap', 0)):
            self.next_overlap = end + 1.2
            if await asyncio.to_thread(overlapping, self.seg, samples):
                self.change = None
                await self.assign(seq, -1)
                return
        window = samples if old is None or final else samples[-20480:]
        v = await asyncio.to_thread(embedding, self.extractor, window)
        if v is None:
            return
        if old is not None and not final:
            # A sustained new voice can split a continuous ASR segment.
            if self.profiles[old] @ v >= .36:
                self.candidate = None
                return
            if self.candidate is None or self.candidate[0] @ v < .48:
                self.candidate = (v, end)
                return
            center = unit(self.candidate[0] + v)
            who, score = self.match(center)
            can_add = len(self.profiles) < self.limit and score < (.30 if len(self.profiles) >= 2 else .36)
            if who != old and (who is not None or can_add):
                self.change = (seq, self.candidate[1] - .8, who, center)
            return
        who = self.identify(v, end) if old is None else self.match(v)[0]
        if who is None:
            return
        if final and self.profiles[who] @ v >= .55:
            self.profiles[who] = unit(.7*self.profiles[who] + .3*v)
        if who != old:
            await self.assign(seq, who)

    async def assign(self, seq, who):
        self.labels[seq] = who
        await self.ws.send_json({'id':seq, 'speaker':who})

    def boundary(self, seq, result, offset):
        if not self.change or self.change[0] != seq:
            return None
        _, when, who, center = self.change
        self.change = None
        # X-ASR timestamps reset per endpoint and lag the acoustic onset.
        times = [result.start_time + t - .4 for t in result.timestamps]
        candidates = [i for i in range(offset+1, min(len(times), len(result.tokens)))
                      if result.tokens[i].startswith(' ') and result.tokens[i].strip()
                      and not result.tokens[i].strip()[0] in '，。！？,.!?']
        if not candidates:
            return None
        # Prefer a nearby sentence boundary to splitting the first few words
        # of the next speaker off their sentence.
        punctuated = [i for i in candidates if result.tokens[i-1].strip() in
                      ('.', '?', '!', '。', '！', '？') and abs(times[i]-when) <= .65]
        i = min(punctuated or candidates, key=lambda i: abs(times[i]-when))
        if times[i] < times[offset]+.7 or abs(times[i]-when) > (.65 if punctuated else .42):
            return None
        # Never consume a letter for a proposed split that was rejected.
        if who is None:
            who = self.enroll(center)
        return (i, times[i], who) if who is not None else None
