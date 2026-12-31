"""Make a repeatable synthetic meeting microphone on macOS."""
import subprocess
import wave
from pathlib import Path

script = [
    ('Tingting', '大家好，今天我们来讨论新产品的发布计划。'),
    ('Samantha', 'We need to finish the design by Friday.'),
    ('Tingting', '下一次会议定在明天下午三点。'),
    ('Samantha', 'Thank you for joining the meeting today.'),
]
folder = Path('.local')
folder.mkdir(exist_ok=True)
with wave.open(str(folder / 'mic.wav'), 'wb') as mic:
    mic.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
    mic.writeframes(bytes(32000))
    for voice, text in script:
        file = str(folder / 'sentence.wav')
        subprocess.run(['say', '-v', voice, '-r', '160', '-o', file,
                        '--file-format=WAVE', '--data-format=LEI16@16000', text], check=True)
        with wave.open(file, 'rb') as source:
            assert source.getparams()[:3] == (1, 2, 16000)
            print(text, 'end', mic.getnframes() / 16000 + source.getnframes() / 16000)
            mic.writeframes(source.readframes(source.getnframes()))
        mic.writeframes(bytes(64000))
