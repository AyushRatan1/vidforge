"""Builds the 9:16 Short "Why does this giant bridge have only one tower?" (ch01.json), Building Secrets #7.

    python longform/danjiang_short/build.py

Facts (read 22 Dec 2026): Wikipedia / Focus Taiwan (opened 12 May 2026; 920 m; one 200 m pylon; longest span 450 m);
Yanko Design (450 m span west of the mast, 175 m east); Zaha Hadid Architects via Newsweek, Dezeen, e-architect (the
mast was kept as slender as possible so it would not impair views of the setting sun; fewer piers in the water;
world's longest single-mast asymmetric cable-stayed bridge; engineered for extreme weather and earthquakes);
Taiwan News (single tower chosen to protect Tamsui's sunset and the Bali wetland). Stylised, not to scale in detail.
"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
import os
import sys

sys.path.insert(0, os.path.dirname(HERE))
from kit import S, build  # noqa: E402
from explainer import SOUND, LOOK, CHIP, BIG, TAG, at, shots  # noqa: E402,F401

W3 = {"type": "world3d"}
ORDER = [f"s{k}" for k in range(1, 8)]
CAPTIONS = {"style": "clean", "y": 0.71, "size": 0.056, "max_words": 1, "width": 0.86, "uppercase": True,
            "box": "#15181d", "box_alpha": 0.82}


def big(text, word, color="#ffffff", y=0.16, size=0.064, until=None):
    return BIG(text, at_word=word, y=y, color=color, size=size, until_word=until, backed=True)


def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.34, ambient=0.13, exposure=1.0, envi=0.7):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome", "env_intensity": envi}


def finish(PLAN, SKY, OBJ, hits, far=9000):
    CAMERA, ENVS = [], []
    for k, sid in enumerate(ORDER):
        nxt = ORDER[k + 1] if k + 1 < len(ORDER) else None
        CAMERA.extend(shots(sid, PLAN[sid], nxt))
        if ENVS:
            ENVS.append({**ENVS[-1], "at": at(sid, 0, offset=-0.012)})
        ENVS.append({**SKY[sid], "at": at(sid, 0)})
    ENVS[0] = {**ENVS[0], "at": 0}
    CAMERA[0] = {**CAMERA[0], "at": 0}
    world = {"style": "overcast", "terrain": False, "far": far, "shadows": True,
             "look": {**LOOK, "post": {"bloom": {"strength": 0.3, "threshold": 0.9}}},
             "env": ENVS, "objects": OBJ, "camera": CAMERA}
    return {"language": "en", "voice": "bm_george", "speed": 1.06,
            "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
            "music": {"mood": "epic", "volume": 0.09}, "captions": CAPTIONS,
            "overlay": {"handle": "@Hypercurious-n9o", "progress_bar": False},
            "sound": {**SOUND, "first": "riser", "first_gain": 0.3, "hits": hits}, "world3d": world}

HOOK = "Why does this giant bridge have only one tower?"
SCENES = [
    dict(S(HOOK, W3, CHIP("Building Secrets #7", y=0.06), BIG(HOOK, at_time=0.0, y=0.2, size=0.044, backed=True)), id="s1"),
    dict(S("This is the Danjiang Bridge in Taiwan. It opened in May 2026: 920 metres long, hanging from a single mast 200 metres tall.",
           W3, CHIP("New Taipei, Taiwan"), big("920 m", "920"), big("200 m mast", "200", color="#ffd54a", y=0.24, size=0.05)), id="s2"),
    dict(S("And that mast isn't even in the middle. There's a 450 metre span on one side, and just 175 on the other.",
           W3, big("450 m", "450", color="#7fd0ff"), big("175 m", "175", color="#ffd54a", y=0.24, size=0.05)), id="s3"),
    dict(S("Why? This river mouth is famous for its sunsets. Two towers would frame the sun like a cage. One slender mast leaves the view open.",
           W3, CHIP("Tamsui River, looking out to sea")), id="s4"),
    dict(S("One tower also means fewer piers in the water, which protects the estuary and its wetland.", W3), id="s5"),
    dict(S("The result is the longest single-mast bridge of its kind in the world, built for typhoons and earthquakes.",
           W3, big("World's longest of its kind", "longest", color="#7dff9a", size=0.046)), id="s6"),
    dict(S("Next: why does this bridge dive into the sea? Follow so you don't miss it.",
           W3, big("Next: the bridge that dives", "Next:", color="#ff9a4a", size=0.05)), id="s7"),
]

BRIDGE = {"type": "danjiang", "id": "bridge", "pos": [0, 0, 0],
          "build": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0}, {"at": at("s2", 0.6), "v": 1}],
          "twin": [{"at": 0, "v": 0}, {"at": at("s4", word="Two", offset=-0.15), "v": 0}, {"at": at("s4", word="Two", offset=0.15), "v": 1},
                   {"at": at("s4", word="One", offset=-0.1), "v": 1}, {"at": at("s4", word="slender"), "v": 0}],
          "piers": [{"at": 0, "v": 0}, {"at": at("s5", 0), "v": 0}, {"at": at("s5", word="One", offset=0.3), "v": 1},
                    {"at": at("s5", word="fewer", offset=0.1), "v": 1}, {"at": at("s5", word="water,"), "v": 0}],
          "spans": [{"at": 0, "v": 0}, {"at": at("s3", word="450", offset=-0.2), "v": 0}, {"at": at("s3", word="450"), "v": 0.5},
                    {"at": at("s3", word="175", offset=-0.2), "v": 0.5}, {"at": at("s3", word="175"), "v": 1},
                    {"at": at("s4", 0, offset=-0.02), "v": 1}, {"at": at("s4", 0), "v": 0}],
          "sun": [{"at": 0, "v": 0}, {"at": at("s4", 0, offset=-0.02), "v": 0}, {"at": at("s4", 0), "v": 1},
                  {"at": at("s5", 0, offset=-0.02), "v": 1}, {"at": at("s5", 0), "v": 0},
                  {"at": at("s7", 0, offset=-0.02), "v": 0}, {"at": at("s7", 0), "v": 1}]}
OBJ = [{"type": "cityblocks", "area": [560, -1500, 2300, 1500], "clear": 0, "n": 420, "h": [12, 70], "seed": 31},
       {"type": "cityblocks", "area": [-1900, -1300, -640, 1300], "clear": 0, "n": 160, "h": [8, 36], "seed": 12},
       BRIDGE]

DAY = env("#3f7fcb", "#d6e6f1", 2.0, "#fff3e0", [-40, 60, 70], [2500, 11000])
SUNSET = env("#6d6fb4", "#ffb070", 0.4, "#ffb880", [-10, 9, -100], [2500, 11000], hdri="sunset", hemi=0.5, ambient=0.3, exposure=1.1, envi=0.45)
SKY = {**{s: DAY for s in ORDER}, "s4": SUNSET, "s7": SUNSET}
PLAN = {
    "s1": [(0, [-150, 30, 170], [0, 118, 0], [-128, 34, 190], [0, 122, 0], 62)],
    "s2": [(0, [-760, 150, 330], [-60, 85, 0], [-700, 170, 400], [-60, 90, 0], 50)],
    "s3": [(0, [-760, 300, 640], [-150, 40, 0], [-720, 320, 690], [-150, 40, 0], 50)],
    "s4": [(0, [-130, 9, 900], [-130, 125, 0], [-134, 11, 870], [-130, 127, 0], 52)],
    "s5": [(0, [-620, 210, 520], [-190, 0, 0], [-580, 230, 560], [-190, 0, 0], 50)],
    "s6": [(0, [330, 80, -470], [-70, 95, 0], [400, 95, -400], [-70, 98, 0], 52)],
    "s7": [(0, [-150, 12, 880], [-125, 122, 0], [-135, 14, 850], [-125, 124, 0], 52)],
}
HITS = [{"at": at("s2", word="920"), "kind": "hit", "gain": 0.4}, {"at": at("s2", word="200"), "kind": "hit", "gain": 0.4},
        {"at": at("s3", word="450"), "kind": "hit", "gain": 0.4}, {"at": at("s4", word="One"), "kind": "boom", "gain": 0.4},
        {"at": at("s6", word="longest"), "kind": "hit", "gain": 0.4}]

if __name__ == "__main__":
    build(HERE, [("ch01", "Danjiang Bridge", SCENES)], finish(PLAN, SKY, OBJ, HITS, far=14000), HOOK, seed=1223)
