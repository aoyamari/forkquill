# Local AI voice-over (Kokoro ONNX, runs on this machine; no human voice).
# Usage: demo/.venv/bin/python demo/tts.py cues.json outDir [voice]
# cues.json: [{"id": "b1", "say": "text for the voice", "speed": 1.0}] -> outDir/<id>.wav + durations.json
import json, sys
import soundfile as sf
from kokoro_onnx import Kokoro

k = Kokoro('demo/models/kokoro-v1.0.fp16.onnx', 'demo/models/voices-v1.0.bin')
cues = json.load(open(sys.argv[1]))
out = sys.argv[2]
voice = sys.argv[3] if len(sys.argv) > 3 else 'af_heart'
res = []
for c in cues:
    samples, sr = k.create(c['say'], voice=voice, speed=c.get('speed', 1.0), lang='en-us')
    sf.write(f"{out}/{c['id']}.wav", samples, sr)
    res.append({'id': c['id'], 'sec': round(len(samples) / sr, 3), 'sr': sr})
json.dump(res, open(f"{out}/durations.json", 'w'), indent=1)
print(json.dumps(res))
