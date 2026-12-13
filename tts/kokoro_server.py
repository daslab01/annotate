#!/usr/bin/env python3
"""Kokoro speech sidecar for Annotate.

Reads one JSON request per line on stdin, writes one JSON response per line on
stdout. Stays resident so the ~325 MB model is loaded once rather than per
sentence. All logging goes to stderr so stdout stays a clean protocol channel.

Requests
    {"id": 1, "op": "voices"}
    {"id": 2, "op": "synth", "text": "...", "voice": "af_heart", "speed": 1.0, "gen": 3}

Requests carry a generation number. When the reader skips to a new passage it
bumps the generation, and any queued work from the old one is dropped unspoken
rather than made to finish first — otherwise a skip waits behind seconds of
synthesis nobody is going to hear.

Responses
    {"id": 1, "voices": ["af_alloy", ...]}
    {"id": 2, "wav": "<base64 16-bit PCM WAV>", "seconds": 3.2}
    {"id": 2, "error": "..."}
"""

import base64
import io
import json
import os
import queue
import struct
import sys
import threading
from collections import deque

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HERE, "models", "kokoro-v1.0.onnx")
VOICES = os.path.join(HERE, "models", "voices-v1.0.bin")
MAX_TEXT = 2000        # characters per request; the app sends at most ~200
MAX_LINE = 64 * 1024   # bytes per request line


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def wav_bytes(samples, rate):
    """Float samples in [-1, 1] to a 16-bit PCM WAV container.

    Hand-rolled rather than pulling in soundfile: it is a 44-byte header and
    keeps the sidecar's dependencies down to what Kokoro itself needs.
    """
    import numpy as np

    pcm = np.clip(np.asarray(samples, dtype="float32"), -1.0, 1.0)
    pcm = (pcm * 32767.0).astype("<i2").tobytes()

    buf = io.BytesIO()
    buf.write(b"RIFF")
    buf.write(struct.pack("<I", 36 + len(pcm)))
    buf.write(b"WAVEfmt ")
    buf.write(struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16))
    buf.write(b"data")
    buf.write(struct.pack("<I", len(pcm)))
    buf.write(pcm)
    return buf.getvalue()


def main():
    for path in (MODEL, VOICES):
        if not os.path.exists(path):
            print(json.dumps({"fatal": f"missing model file: {path}"}), flush=True)
            return 1

    from kokoro_onnx import Kokoro
    from onnxruntime import disable_telemetry_events

    disable_telemetry_events()

    log("loading kokoro...")
    kokoro = Kokoro(MODEL, VOICES)
    available = sorted(kokoro.get_voices())
    log(f"ready, {len(available)} voices")
    print(json.dumps({"ready": True, "voices": available}), flush=True)

    # A reader thread moves requests into a queue as they arrive. (select() on
    # sys.stdin cannot see lines already sitting in Python's read buffer, so a
    # skip could still wait behind stale sentences.)
    inbox = queue.Queue()

    def reader():
        for line in sys.stdin:
            line = line.strip()[:MAX_LINE]
            if not line:
                continue
            try:
                req = json.loads(line)
            except ValueError:
                continue
            # Only well-formed requests are queued; anything else is ignored.
            if isinstance(req, dict) and isinstance(req.get("gen", 0), int):
                inbox.put(req)
        inbox.put(None)  # EOF: the app has gone

    threading.Thread(target=reader, daemon=True).start()

    pending = deque()
    generation = 0
    eof = False

    while not eof:
        if not pending:
            item = inbox.get()
            if item is None:
                break
            pending.append(item)
        # Drain whatever else has arrived before committing to any of it.
        while True:
            try:
                item = inbox.get_nowait()
            except queue.Empty:
                break
            if item is None:
                eof = True
                break
            pending.append(item)

        newest = max((r.get("gen", 0) for r in pending), default=generation)
        generation = max(generation, newest)
        while pending and pending[0].get("gen", 0) < generation:
            pending.popleft()
        if not pending:
            continue

        req = pending.popleft()
        rid = req.get("id") if isinstance(req.get("id"), int) else 0
        op = req.get("op")

        if op == "quit":
            return 0

        if op == "voices":
            print(json.dumps({"id": rid, "voices": available}), flush=True)
            continue

        if op != "synth":
            continue

        try:
            text = req.get("text", "")
            if not isinstance(text, str) or not text.strip():
                continue
            text = text[:MAX_TEXT]
            voice = req.get("voice") or "af_heart"
            if voice not in available:
                voice = "af_heart"
            # Kokoro's own speed control changes pacing without pitch artefacts,
            # so resampling on our side is unnecessary.
            speed = float(req.get("speed") or 1.0)
            speed = max(0.5, min(2.0, speed)) if speed == speed else 1.0  # NaN-safe

            samples, rate = kokoro.create(text, voice=voice, speed=speed, lang="en-us")
            data = wav_bytes(samples, rate)
            print(json.dumps({
                "id": rid,
                "wav": base64.b64encode(data).decode("ascii"),
                "seconds": round(len(samples) / rate, 3),
            }), flush=True)
        except Exception as exc:  # a bad sentence must not take the server down
            log(f"synth failed: {exc}")
            print(json.dumps({"id": rid, "error": str(exc)}), flush=True)

    return 0


if __name__ == "__main__":
    sys.exit(main())
