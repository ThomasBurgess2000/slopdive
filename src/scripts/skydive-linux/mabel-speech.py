"""One local synthesizer per process. Input is one JSON string per line.

Only generated mono 24 kHz s16 audio and fixed status codes go to stdout.
The Qwen process runs in the offline image. The host process uses Phonon.
"""
import base64
import json
import sys
from pathlib import Path


def phonon(folder):
    import numpy as np
    sys.path.insert(0, str(folder / "lib"))
    import ptts
    ptts.set_num_threads(3)
    model = ptts.TTS(str(folder / "phonon"), lang="en", device="cpu", quant="q8")
    model.add_voice("Mabel", str(folder / "voice.safetensors"))
    if model.sample_rate != 24000:
        raise ValueError("Unexpected Phonon sample rate")

    def generate(text):
        samples = 0
        with model.stream(text, voice="Mabel", temperature=.48) as stream:
            for chunk in stream:
                x = chunk.ravel()
                samples += len(x)
                if not np.isfinite(x).all() or samples > 24000 * 30:
                    raise ValueError("Invalid audio")
                # Constant gain across chunks avoids an audible jump at
                # each boundary. Never normalize quiet frames in isolation.
                yield base64.b64encode(np.clip(x*49000, -32767, 32767).astype("<i2").tobytes()).decode("ascii")
    return generate


def qwen():
    import torch
    import soundfile as sf
    from qwen_tts import Qwen3TTSModel
    if not torch.cuda.is_available() or torch.cuda.mem_get_info()[0] < 6200 * 2**20:
        raise RuntimeError("Insufficient free GPU memory")
    torch.set_num_threads(3)
    model = Qwen3TTSModel.from_pretrained(
        "/models/snapshots/fd4b254389122332181a7c3db7f27e918eec64e3",
        device_map="cuda:0", dtype=torch.float16, attn_implementation="sdpa",
        low_cpu_mem_usage=True, local_files_only=True)
    audio, sr = sf.read("/reference.wav", dtype="float32")
    transcript = Path("/reference.txt").read_text().strip()
    prompt = model.create_voice_clone_prompt(ref_audio=(audio, sr), ref_text=transcript,
                                             x_vector_only_mode=False)

    def generate(text):
        waves, rate = model.generate_voice_clone(
            text=text, language="English", voice_clone_prompt=prompt, non_streaming_mode=True,
            temperature=.83, do_sample=True, top_p=.96, top_k=50, max_new_tokens=200)
        if rate != 24000:
            raise ValueError("Unexpected Qwen sample rate")
        return waves[0]
    return generate


def encode(raw):
    import numpy as np
    x = np.asarray(raw).ravel()
    if not 0 < len(x) <= 30 * 24000 or not np.isfinite(x).all() or abs(x).max() <= .001:
        raise ValueError("Invalid audio")
    # Leave room for the initial consonant and for breath at either end.
    active = np.flatnonzero(abs(x) > .008 * abs(x).max())
    x = x[max(0, active[0] - 2400):active[-1] + 2401]
    return base64.b64encode((x * (24400 / abs(x).max())).astype("<i2").tobytes()).decode("ascii")


def main():
    from contextlib import redirect_stdout
    output = sys.stdout
    with redirect_stdout(sys.stderr):
        expressive = sys.argv[1] == "expressive"
        generate = qwen() if expressive else phonon(Path(sys.argv[1]))
        print("ready", file=output, flush=True)
        for line in sys.stdin:
            try:
                text = json.loads(line)
                if not isinstance(text, str) or not 0 < len(text) <= 1200:
                    raise ValueError("Invalid phrase")
                if expressive:
                    result = encode(generate(text))
                else:
                    for data in generate(text):
                        if data:
                            print("+" + data, file=output, flush=True)
                    result = "end"
            except Exception as error:
                result = "error " + type(error).__name__
            print(result, file=output, flush=True)


if __name__ == "__main__":
    main()
