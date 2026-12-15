"""Builds the ~55-second 9:16 Short "Why did this skyscraper melt a car?" (ch01.json): London's Walkie-Talkie
(20 Fenchurch Street) and its 2013 "death ray", in the build-it-in-3D style (one word on screen at a time).

    python longform/walkie_short/build.py

Facts: Wikipedia / Rafael Vinoly Architects (160 m, 37 floors plus the sky garden, completed 2014, wider at the top);
National Geographic (concave south face, 33,000 m2 of reflective glass); PopSci, UPI, Global News, Reuters (Martin
Lindsay's Jaguar XJ parked about an hour across the street; wing mirror, panels and badge melted; TV crews fried an egg
in the beam); Imperial College London 2018 study (up to 15 times more radiation than a normal London street);
Architectural Record, Construction Enquirer (the fix: horizontal aluminium fins, a brise soleil, across the south face,
2014). The model is stylised and not to scale in its details.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from kit import S, build  # noqa: E402
from explainer import SOUND, LOOK, CHIP, BIG, TAG, at, shots  # noqa: E402

W3 = {"type": "world3d"}
ORDER = [f"s{k}" for k in range(1, 8)]
CAPTIONS = {"style": "clean", "y": 0.71, "size": 0.056, "max_words": 1, "width": 0.86, "uppercase": True,
            "box": "#15181d", "box_alpha": 0.82}


def big(text, word, color="#ffffff", y=0.16, size=0.064, until=None):
    return BIG(text, at_word=word, y=y, color=color, size=size, until_word=until, backed=True)


SCENES = [
    dict(S("Why did this skyscraper melt a car?", W3), id="s1"),
    dict(S("This is the Walkie-Talkie in London. 160 metres tall, and it gets wider as it goes up.",
           W3, CHIP("20 Fenchurch Street, London"), big("160 m", "160")), id="s2"),
    dict(S("Its south side curves inwards, like a giant spoon made of glass. And a curved mirror focuses light.", W3), id="s3"),
    dict(S("In 2013, the sun hit that curve, and the glass bounced it into one spot on the street. Up to 15 times more sunlight than a normal London street.",
           W3, CHIP("Summer 2013"), big("15× more sunlight", "15", color="#ffd54a", size=0.058)), id="s4"),
    dict(S("A man parked his Jaguar there for an hour. He came back to a melted wing mirror, warped panels and a melted badge. TV crews fried an egg in the beam.",
           W3), id="s5"),
    dict(S("The fix: rows of aluminium fins across the whole south face, which block the light before it can focus.",
           W3, CHIP("Sunshade fins, 2014")), id="s6"),
    dict(S("Londoners nicknamed it the Walkie-Scorchie. Follow for more.",
           W3, big("Walkie-Scorchie", "Walkie-Scorchie.", color="#ff9a4a", size=0.066)), id="s7"),
]

CAR = [4.0, 0, -65.5]
FOCUS = [4.4, 1.0, -64.5]
EGG = [1.5, 0.21, -62.4]
SUN = [0.15, 0.62, -0.77]

WT = {"type": "walkietalkie", "id": "wt", "pos": [0, 0, 0], "sun": SUN, "focus": FOCUS,
      "build": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0}, {"at": at("s2", 0.5), "v": 1}],
      "curve": [{"at": 0, "v": 0}, {"at": at("s3", word="curves", offset=-0.1), "v": 0}, {"at": at("s3", word="inwards,"), "v": 1},
                {"at": at("s3", word="mirror", offset=-0.2), "v": 1}, {"at": at("s3", word="mirror"), "v": 0}],
      "glare": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                {"at": at("s3", word="mirror"), "v": 0}, {"at": at("s3", word="focuses"), "v": 1}],
      "rays_in": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                  {"at": at("s4", word="sun", offset=-0.1), "v": 0}, {"at": at("s4", word="curve,"), "v": 1},
                  {"at": at("s6", 0.9), "v": 1}, {"at": at("s7", 0), "v": 0}],
      "rays_out": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                   {"at": at("s4", word="bounced", offset=-0.1), "v": 0}, {"at": at("s4", word="spot"), "v": 1},
                   {"at": at("s6", 0.9), "v": 1}, {"at": at("s7", 0), "v": 0}],
      "hot": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
              {"at": at("s4", word="spot", offset=-0.1), "v": 0}, {"at": at("s4", word="street."), "v": 1}],
      "fins": [{"at": 0, "v": 0}, {"at": at("s6", word="rows", offset=-0.1), "v": 0}, {"at": at("s6", word="block"), "v": 1}]}

CARO = {"type": "sedan", "id": "car", "pos": CAR,
        "heat": [{"at": 0, "v": 0.9}, {"at": at("s2", 0, offset=-0.02), "v": 0.9}, {"at": at("s2", 0), "v": 0},
                 {"at": at("s5", word="hour."), "v": 0}, {"at": at("s5", word="mirror,"), "v": 0.9}, {"at": at("s6", word="block"), "v": 0}],
        "melt": [{"at": 0, "v": 0.6}, {"at": at("s2", 0, offset=-0.02), "v": 0.6}, {"at": at("s2", 0), "v": 0},
                 {"at": at("s5", word="melted"), "v": 0}, {"at": at("s5", word="panels"), "v": 1}],
        "badge": [{"at": 0, "v": 0}, {"at": at("s5", word="badge.", offset=-0.3), "v": 0}, {"at": at("s5", word="TV"), "v": 1}],
        "smoke": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                  {"at": at("s5", word="came"), "v": 0}, {"at": at("s5", word="mirror,"), "v": 1}, {"at": at("s6", word="block"), "v": 0}]}

OBJ = [
    {"type": "box", "pos": [0, -1, 0], "w": 6000, "h": 1, "d": 6000, "color": "#80858b"},
    {"type": "cityblocks", "area": [-1600, -1600, 1600, 1600], "clear": 235, "n": 700, "h": [12, 70], "seed": 11},
    {"type": "gherkin", "pos": [150, 0, 160]},
    {"type": "cheesegrater", "pos": [40, 0, 175]},
    WT, CARO,
    {"type": "egg", "pos": EGG, "scale": 1.0, "fry": [{"at": 0, "v": 0}, {"at": at("s5", word="egg"), "v": 0}, {"at": at("s5", 0.99), "v": 1}]},
    TAG("Jaguar XJ", pos=[CAR[0], 2.4, CAR[2]], show=[{"from": at("s5", word="Jaguar"), "to": at("s5", word="He")}]),
]


def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.32, ambient=0.12, exposure=1.0, envi=0.7):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome", "env_intensity": envi}


DAY = env("#3f7cc9", "#d3e4f1", 1.8, "#fff1da", [15, 62, -77], [1500, 8000], exposure=0.95)
DUSK = env("#1d3a7a", "#f0a070", 1.1, "#ffb07a", [-80, 12, -40], [1500, 8000], hdri="sunset", hemi=0.3, envi=0.5)
SKY = {**{s: DAY for s in ORDER}, "s7": DUSK}

PLAN = {
    "s1": [(0, [4.6, 1.7, -72.4], [3.5, 15, -30], [4.4, 1.9, -71.6], [3.5, 16, -30], 70)],
    "s2": [(0, [-250, 120, -330], [0, 75, 0], [-175, 140, -370], [0, 80, 0], 46)],
    "s3": [(0, [235, 70, -45], [0, 80, -27], [220, 78, -72], [0, 80, -27], 46),
           ("mirror", [0, 22, -235], [0, 85, -25], [10, 26, -225], [0, 86, -25], 46)],
    "s4": [(0, [175, 45, -180], [0, 55, -45], [155, 52, -192], [0, 55, -45], 56),
           ("Up", [-22, 6, -71], [4, 10, -50], [-20, 5.5, -70], [4, 10, -50], 62)],
    "s5": [(0, [9, 2.1, -58.2], [4, 0.9, -65], [8, 1.8, -59.4], [4, 0.9, -65], 50),
           ("mirror,", [6.3, 1.45, -62.4], [4.95, 1.1, -64.6], [6.0, 1.35, -62.8], [4.95, 1.05, -64.6], 44),
           ("badge.", [-0.7, 1.25, -64.4], [1.43, 0.9, -65.5], [-0.5, 1.15, -64.6], [1.43, 0.88, -65.5], 40),
           ("TV", [2.4, 1.15, -61.6], [1.5, 0.21, -62.4], [2.3, 1.05, -61.7], [1.5, 0.21, -62.4], 16)],
    "s6": [(0, [95, 45, -150], [0, 78, -30], [75, 55, -162], [0, 80, -30], 46),
           ("block", [-22, 6, -71], [4, 14, -45], [-20, 6, -70], [4, 14, -45], 62)],
    "s7": [(0, [-230, 85, -265], [0, 80, 0], [-262, 105, -222], [0, 82, 0], 48)],
}
CAMERA, ENVS = [], []
for k, sid in enumerate(ORDER):
    nxt = ORDER[k + 1] if k + 1 < len(ORDER) else None
    CAMERA += shots(sid, PLAN[sid], nxt)
    if ENVS:
        ENVS.append({**ENVS[-1], "at": at(sid, 0, offset=-0.012)})
    ENVS.append({**SKY[sid], "at": at(sid, 0)})
ENVS[0] = {**ENVS[0], "at": 0}
CAMERA[0] = {**CAMERA[0], "at": 0}

WORLD = {
    "style": "overcast", "terrain": False, "far": 12000, "shadows": True,
    "look": {**LOOK, "post": {"bloom": {"strength": 0.28, "threshold": 0.92}}},
    "env": ENVS, "objects": OBJ, "camera": CAMERA,
}

BASE = {
    "language": "en", "voice": "bm_george", "speed": 1.06,
    "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
    "music": {"mood": "epic", "volume": 0.09},
    "captions": CAPTIONS,
    "overlay": {"handle": "@Hypercurious-n9o", "progress_bar": False},
    "sound": {**SOUND, "first": "riser", "first_gain": 0.3,
              "hits": [{"at": at("s2", word="160"), "kind": "hit", "gain": 0.4},
                       {"at": at("s4", word="spot"), "kind": "boom", "gain": 0.45},
                       {"at": at("s4", word="15"), "kind": "hit", "gain": 0.4},
                       {"at": at("s5", word="melted"), "kind": "hit", "gain": 0.4},
                       {"at": at("s6", word="fix:"), "kind": "hit", "gain": 0.35},
                       {"at": at("s7", word="Walkie-Scorchie."), "kind": "boom", "gain": 0.45}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    build(HERE, [("ch01", "Walkie-Talkie death ray", SCENES)], BASE, "Why did this skyscraper melt a car?", seed=1215)
