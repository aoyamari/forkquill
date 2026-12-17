# Checks the voice-over: transcribes each wav (faster-whisper, local) so the spoken words can be compared
# with the script. Usage: demo/.asr-venv/bin/python demo/asr-check.py file.wav [...]
import sys, json, subprocess
import numpy as np
from faster_whisper import WhisperModel

def load(f):  # 16 kHz mono float32 via ffmpeg (no PyAV)
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', f, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)
m = WhisperModel('small.en', device='cpu', compute_type='int8')
for f in sys.argv[1:]:
    segs, _ = m.transcribe(load(f), beam_size=5)
    print(json.dumps({'file': f.split('/')[-1], 'text': ' '.join(s.text.strip() for s in segs)}))
