#!/usr/bin/env python3
"""Working tools for 3D Shorts: time a script, look at frames, and render the 3D clips in parallel shards.

  python tools/vf.py prep   SPEC OUT              voice + timeline (cached in OUT/voices.pkl), prints scene starts
  python tools/vf.py stills SPEC OUT t1 t2 ...    3D-only stills at those times (OUT/p012.50.jpg), no captions
  python tools/vf.py shard  SPEC OUT k n          render the 3D clips of scenes i with i % n == k into OUT/work
  python tools/vf.py rekey  SPEC OUT              re-label finished clips after a runtime change (same timings)

The clip names match engine/world3d.resolve_world3d exactly, so `run.py render SPEC --out OUT` afterwards finds
every clip already made and only composes. tools/render.sh runs two shards side by side and then composes.
"""
from __future__ import annotations

import hashlib
import json
import os
import pickle
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from engine import audio as A  # noqa: E402
from engine import pipeline as P  # noqa: E402
from engine import world3d as W3  # noqa: E402


def load(spec_path: str, out: str):
    spec = P.normalize(json.load(open(spec_path)))
    os.makedirs(os.path.join(out, "work"), exist_ok=True)
    cache_path = os.path.join(out, "voices.pkl")
    cache = pickle.load(open(cache_path, "rb")) if os.path.exists(cache_path) else {}
    voices, changed = [], False
    for sc in spec["scenes"]:
        args = (sc.get("narration", ""), sc.get("voice", spec["voice"]), float(sc.get("speed", spec["speed"])), sc.get("lang", spec.get("lang")))
        key = hashlib.sha1(json.dumps(args).encode()).hexdigest()
        if key not in cache:
            cache[key] = A.tts(*args)
            changed = True
        voices.append(cache[key])
    if changed:
        pickle.dump(cache, open(cache_path, "wb"))
    tl = P.build_timeline(spec, voices)
    P.resolve_word_cues(spec, tl)
    return spec, tl


def key_base(spec, tl) -> tuple[dict, str]:
    world = W3.prepare_world(spec, tl)
    blob = json.dumps([world, spec["_W"], spec["_H"], W3.runtime_version(), os.environ.get("VIDFORGE_3D_SCALE", "1.0")], sort_keys=True)
    return world, hashlib.sha1(blob.encode()).hexdigest()[:10]


def clip_name(i, kb, fps, seg):
    return f"world_{i + 1:02d}_{kb}_{fps}_{seg['start']:.2f}_{seg['dur']:.2f}.mp4"


def cmd_prep(spec_path, out):
    spec, tl = load(spec_path, out)
    for i, seg in enumerate(tl):
        sid = spec["scenes"][i].get("id", i + 1)
        print(f"  {sid}: start {seg['start']:.2f}  dur {seg['dur']:.2f}")
    end = tl[-1]["start"] + tl[-1]["dur"]
    print(f"total {end:.1f} s")


def cmd_stills(spec_path, out, times):
    spec, tl = load(spec_path, out)
    world, _ = key_base(spec, tl)
    with W3.World3DRenderer(spec["_W"], spec["_H"]) as r:
        r.setup(world)
        for t in times:
            path = os.path.join(out, f"p{float(t):06.2f}.jpg")
            r.still(float(t), path)
            print(path, flush=True)


def cmd_shard(spec_path, out, k, n):
    spec, tl = load(spec_path, out)
    world, kb = key_base(spec, tl)
    fps = spec["fps"]
    mine = [i for i in range(len(tl)) if i % n == k]
    todo = [i for i in mine if not os.path.exists(os.path.join(out, "work", clip_name(i, kb, fps, tl[i])))]
    print(f"key {kb}: scenes {[i + 1 for i in mine]}, to render {[i + 1 for i in todo]}", flush=True)
    if not todo:
        return
    with W3.World3DRenderer(spec["_W"], spec["_H"]) as r:
        r.setup(world)
        for i in todo:
            seg = tl[i]
            r.render_range(seg["start"], seg["dur"] + 0.5, fps, os.path.join(out, "work", clip_name(i, kb, fps, seg)))
            print(f"done {i + 1}", flush=True)


def cmd_rekey(spec_path, out):
    spec, tl = load(spec_path, out)
    _, kb = key_base(spec, tl)
    work = os.path.join(out, "work")
    pat = re.compile(r"^world_(\d\d)_([0-9a-f]{10})_(\d+)_([\d.]+)_([\d.]+)\.mp4$")
    for f in sorted(os.listdir(work)):
        m = pat.match(f)
        if not m or m.group(2) == kb:
            continue
        new = f"world_{m.group(1)}_{kb}_{m.group(3)}_{m.group(4)}_{m.group(5)}.mp4"
        if not os.path.exists(os.path.join(work, new)):
            os.replace(os.path.join(work, f), os.path.join(work, new))
            print("rekeyed", f)


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) < 3:
        print(__doc__)
        sys.exit(1)
    cmd, spec_path, out = a[0], os.path.abspath(a[1]), os.path.abspath(a[2])
    if cmd == "prep":
        cmd_prep(spec_path, out)
    elif cmd == "stills":
        cmd_stills(spec_path, out, a[3:])
    elif cmd == "shard":
        cmd_shard(spec_path, out, int(a[3]), int(a[4]))
    elif cmd == "rekey":
        cmd_rekey(spec_path, out)
    else:
        print(__doc__)
        sys.exit(1)
