# Optional read aloud

- Install Python 3.13. From this directory, run `python3.13 -m venv venv` and `venv/bin/python -m pip install kokoro-onnx==0.6.1`.
- Download `kokoro-v1.0.onnx` and `voices-v1.0.bin` from the [Kokoro ONNX model release](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0). Put both files in `tts/models/`.
- Rebuild from the project root with `bash mac/build_app.sh`. Rebuild again if you move the source folder or change the speech server.
- Press **R** to read, **Space** to pause, and **Esc** to stop. Speech processing is local.
