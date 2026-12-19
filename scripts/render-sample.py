#!/usr/bin/env python3
"""Render the original Focal Arc campaign with Pillow, local Piper and FFmpeg.

Note: This offline authoring script rasterizes sample frames into pixels and
never bundles or redistributes any font binaries. Open-source font families
(Inter / Liberation / DejaVu / Newsreader) are preferred when present.
"""
import argparse
import json
import math
from pathlib import Path
import subprocess
import tempfile
import zipfile

import numpy as np
from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 1280, 720
SCENE_SECONDS = 5
DIALOGUE = [
    "Make space for the work that matters.",
    "Focal Arc gives your next focus session a clear beginning.",
    "Set a timer. Find your rhythm. Start with one session.",
]
TITLES = [
    ("Make space", "for deep work."),
    ("Find your", "own rhythm."),
    ("Start with", "one session."),
]
DETAILS = ["A quiet place to focus.", "A timer that gets out of your way.", "Choose a task and press start."]
THEMES = [(185, 102, 58), (130, 94, 207), (58, 147, 116)]
VOICE_DELAY = 0.32


def run(*args, **options):
    subprocess.run([str(arg) for arg in args], check=True, **options)


def ffmpeg(*args):
    run("ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args)


def duration(path):
    raw = subprocess.check_output(["ffprobe", "-v", "error", "-show_format", "-of", "json", str(path)])
    return float(json.loads(raw)["format"]["duration"])


def resolve_font(font_dir, candidates):
    for name in candidates:
        candidate = font_dir / name
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"None of {candidates} found in {font_dir}")


def make_scene(index, font_dir, destination, stamp=False):
    color = np.array(THEMES[index])
    x, y = np.meshgrid(np.arange(WIDTH), np.arange(HEIGHT))
    light = np.exp(-(((x - 906) / 500) ** 2 + ((y - 346) / 334) ** 2))
    ambient = np.array([20, 18, 29])
    grain = np.random.default_rng(919 + index).normal(0, 1.3, (HEIGHT, WIDTH))
    rgb = ambient + light[:, :, None] * color * 0.39 + grain[:, :, None]
    image = Image.fromarray(np.uint8(np.clip(rgb, 0, 255)), "RGB")
    draw = ImageDraw.Draw(image, "RGBA")
    sans = resolve_font(font_dir, ["Inter-Regular.ttf", "LiberationSans-Regular.ttf", "DejaVuSans.ttf", "NotoSans-Regular.ttf"])
    bold = resolve_font(font_dir, ["Inter-Bold.ttf", "LiberationSans-Bold.ttf", "DejaVuSans-Bold.ttf", "NotoSans-Bold.ttf"])
    serif = resolve_font(font_dir, ["Newsreader-Regular.ttf", "LiberationSerif-Regular.ttf", "DejaVuSerif.ttf", "NotoSerif-Regular.ttf"])
    hair = (251, 233, 217, 32)
    cream = (255, 246, 230, 255)
    pale = (255, 238, 223, 188)

    for line in range(44, WIDTH, 62):
        draw.line((line, 50, line, HEIGHT - 48), fill=(*cream[:3], 10))
    for line in range(50, HEIGHT, 62):
        draw.line((42, line, WIDTH - 42, line), fill=(*cream[:3], 10))
    draw.rectangle((41, 42, WIDTH - 42, HEIGHT - 42), outline=hair)
    draw.line((75, 143, 555, 143), fill=hair)
    draw.line((75, 553, 555, 553), fill=hair)
    draw.ellipse((75, 84, 101, 110), outline=cream, width=2)
    draw.arc((79, 88, 97, 106), 245, 100, fill=cream, width=3)
    draw.text((113, 86), "FOCAL ARC", font=ImageFont.truetype(bold, 22), fill=cream)
    draw.text((75, 573), "01 / THE FOCUS COLLECTION" if stamp else f"0{index + 1} / 03", font=ImageFont.truetype(bold, 15), fill=pale)

    for idx, line in enumerate(TITLES[index]):
        draw.text((70, 194 + idx * 90), line, font=ImageFont.truetype(serif, 75), fill=cream)
    draw.text((76, 422), DETAILS[index], font=ImageFont.truetype(sans, 23), fill=pale)

    cx, cy = 908, 351
    for radius, alpha in [(240, 25), (215, 42), (186, 97), (148, 30), (133, 29)]:
        draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), outline=(255, 238, 219, alpha))
    for mark in range(60):
        angle = mark * math.tau / 60
        start = 193 if mark % 5 else 188
        draw.line((cx + start * math.sin(angle), cy + start * math.cos(angle),
                   cx + 204 * math.sin(angle), cy + 204 * math.cos(angle)),
                  fill=(255, 225, 191, 165 if mark % 5 == 0 else 65), width=2)

    for radius in range(176, 0, -1):
        fraction = radius / 176
        shade = (1 - fraction) ** 0.7
        center = (cx - 15 * shade, cy - 37 * shade)
        tone = tuple(int(max(0, min(255, component * (0.80 + 0.98 * shade)))) for component in color)
        draw.ellipse((center[0] - radius, center[1] - radius, center[0] + radius, center[1] + radius), fill=(*tone, 255))
    draw.arc((cx - 176, cy - 176, cx + 176, cy + 176), 204, 315, fill=(255, 233, 195, 232), width=3)

    draw.ellipse((cx - 115, cy - 115, cx + 115, cy + 115), fill=(29, 25, 40, 239), outline=(255, 234, 212, 129), width=2)
    draw.arc((cx - 101, cy - 101, cx + 101, cy + 101), -90, -90 + [268, 155, 346][index],
             fill=(255, 238, 205, 255), width=4)
    draw.text((cx, cy - 8), ["25:00", "12:48", "00:00"][index], anchor="mm", font=ImageFont.truetype(sans, 55), fill=cream)
    draw.text((cx, cy + 40), ["FOCUS", "IN FLOW", "TO BEGIN"][index], anchor="mm", font=ImageFont.truetype(bold, 13), fill=pale)

    draw.text((1203, 565), "FOCUS TIMER", anchor="ra", font=ImageFont.truetype(bold, 13), fill=pale)
    image.save(destination, quality=95)


def make_music(path):
    rate = 48000
    time = np.arange(15 * rate) / rate
    signal = np.zeros_like(time)
    for start, notes in [(0, [48, 55, 59, 64]), (5, [45, 52, 55, 62]), (10, [53, 60, 64, 67])]:
        for number, midi in enumerate(notes):
            local = time - (start + 0.18 * number)
            frequency = 440 * 2 ** ((midi - 69) / 12)
            attack = np.clip(local / 0.12, 0, 1)
            decay = np.exp(-np.maximum(local, 0) * 0.68)
            signal += 0.043 * attack * decay * (np.sin(local * math.tau * frequency) + 0.21 * np.sin(local * math.tau * frequency * 2))
    faded = signal * np.clip((15 - time) / 1.0, 0, 1)
    run(
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", rate,
        "-ac", 1, "-i", "-", path, input=faded.astype("<f4").tobytes(),
    )


def vtt_time(seconds):
    ms = round(seconds * 1000)
    return f"00:{ms // 60000:02}:{ms // 1000 % 60:02}.{ms % 1000:03}"


def render(model, font_dir, output):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        clips = []
        voice_parts = []
        cues = []
        make_scene(0, font_dir, output / "poster.jpg", stamp=True)
        for index, line in enumerate(DIALOGUE):
            shot, raw, clean, padded = [work / f"{index}-{name}" for name in ["shot.jpg", "raw.wav", "clean.wav", "padded.wav"]]
            make_scene(index, font_dir, shot)
            run("piper", "-m", model, "-f", raw, input=(line + "\n").encode())
            ffmpeg("-i", raw, "-af", "silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.16:stop_threshold=-45dB,alimiter=limit=0.89", clean)
            spoken = duration(clean)
            if spoken + VOICE_DELAY >= SCENE_SECONDS:
                ffmpeg("-i", clean, "-af", f"atempo={spoken / 4.32:.4f}", raw)
                clean = raw
                spoken = duration(clean)
            at = SCENE_SECONDS * index + VOICE_DELAY
            cues.append((at, at + spoken + 0.08, line))
            ffmpeg("-i", clean, "-af", f"adelay={int(VOICE_DELAY * 1000)},apad", "-t", SCENE_SECONDS, "-ar", 48000, "-ac", 1, padded)
            voice_parts.append(padded)
            clip = work / f"shot-{index}.mp4"
            ffmpeg("-i", shot, "-vf", "scale=2560:-1,zoompan=z='1.01+on*0.00035':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=120:s=1280x720:fps=24,format=yuv420p",
                   "-t", SCENE_SECONDS, "-c:v", "libx264", "-preset", "fast", "-crf", 20, clip)
            clips.append(clip)
        captions = "WEBVTT\n\n" + "\n".join(f"{vtt_time(start)} --> {vtt_time(end)}\n{line}\n" for start, end, line in cues)
        (output / "captions.vtt").write_text(captions, encoding="utf8")
        voice_concat = work / "voice-concat.txt"
        video_concat = work / "video-concat.txt"
        for concat, paths in [(voice_concat, voice_parts), (video_concat, clips)]:
            concat.write_text("".join(f"file '{path.as_posix()}'\n" for path in paths), encoding="utf8")
        narrator = work / "voice.wav"
        ffmpeg("-f", "concat", "-safe", 0, "-i", voice_concat, "-af", "loudnorm=I=-16:TP=-1.8:LRA=7", "-ar", 48000, narrator)
        ffmpeg("-i", narrator, "-c:a", "libmp3lame", "-b:a", "128k", output / "voiceover.mp3")
        music = work / "music.wav"
        make_music(music)
        picture = work / "picture.mp4"
        # Move local paths out of the filter string so spaces in the checkout work.
        (work / "captions.vtt").write_text(captions, encoding="utf8")
        subtitles = "subtitles=captions.vtt:force_style='FontName=DejaVu Sans,FontSize=16,MarginV=34,BorderStyle=3,OutlineColour=&H5017100D,Outline=3,Shadow=0,Alignment=2'"
        run("ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", 0, "-i", video_concat,
            "-vf", subtitles, "-c:v", "libx264", "-preset", "fast", "-crf", 20, picture, cwd=work)
        ffmpeg("-i", picture, "-i", narrator, "-i", music,
               "-filter_complex", "[1:a][2:a]amix=inputs=2:normalize=0,alimiter=limit=0.93[a]",
               "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-t", 15,
               "-movflags", "+faststart", output / "launch-film.mp4")
        ffmpeg("-i", picture, "-i", narrator, "-map", "0:v", "-map", "1:a",
               "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-t", 15, "-movflags", "+faststart",
               output / "launch-film-no-music.mp4")
    (output / "launch-copy.txt").write_text(
        "FOCAL ARC\n\nMake space for deep work.\n\n"
        "Focal Arc gives your next focus session a clear beginning. "
        "Set a timer, choose one task and give it your full attention.\n\n"
        "Start with one session.\n", encoding="utf8",
    )
    files = ["poster.jpg", "launch-copy.txt", "voiceover.mp3", "captions.vtt", "launch-film.mp4", "launch-film-no-music.mp4", "MEDIA-LICENSE.txt"]
    with zipfile.ZipFile(output / "launch-kit.zip", "w", zipfile.ZIP_DEFLATED) as bundle:
        for name in files:
            file = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            bundle.writestr(file, (output / name).read_bytes(), compress_type=zipfile.ZIP_DEFLATED)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--fonts", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("template/public/sample"))
    args = parser.parse_args()
    render(args.model.resolve(), args.fonts.resolve(), args.output.resolve())
