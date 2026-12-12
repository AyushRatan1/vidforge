"""Builds the ~55-second 9:16 Short "Why is China's tallest skyscraper twisted?" (ch01.json): the Shanghai Tower and the
wind, in the build-it-in-3D style (one word on screen at a time).

    python longform/shanghai_short/build.py

Facts: Architectural Record / Gensler (twists 120 degrees as it rises; the shape reduces wind loads by 24 percent
compared with a standard rectangular tower, which allowed a lighter structure and saved $58 million in materials;
a V-shaped notch runs up the tower; concrete core and eight super columns); designboom / Gensler (asymmetric form,
tapered profile, rounded corners); ICE (632 m, 2015); CTBUH 2026 ranking via Wikipedia (third tallest building after
Burj Khalifa and Merdeka 118; China's tallest); China Daily 2017 and Motioneering (1,000-tonne eddy-current tuned mass
damper near the top, hung on 12 cables, magnets over a copper plate); CGTN Aug 2026 (it swung during Typhoon Dolphin).
The model is stylised and not to scale in its details.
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
    dict(S("Why is China's tallest skyscraper twisted?", W3), id="s1"),
    dict(S("This is the Shanghai Tower. 632 metres, the third tallest building on Earth. And from bottom to top, its glass skin turns 120 degrees.",
           W3, CHIP("Shanghai Tower, China"), big("632 m", "632"), big("3rd tallest on Earth", "third", color="#ffd54a", y=0.24, size=0.044),
           big("120°", "120", color="#7fd0ff")), id="s2"),
    dict(S("It's not for looks. It's for the wind. When wind hits a normal square tower, it peels off the corners in swirls, first one side, then the other.",
           W3), id="s3"),
    dict(S("Every swirl shoves the tower sideways. Left, right, left. Up high, those shoves line up, and the whole building starts to rock.",
           W3), id="s4"),
    dict(S("Now round the corners, taper it, and twist it. Every floor meets the wind at a different angle, so the swirls never line up.",
           W3), id="s5"),
    dict(S("The architects, Gensler, say this shape cuts the wind load by 24 percent. A lighter frame needed less material, saving 58 million dollars.",
           W3, CHIP("Gensler, wind tunnel tests"), big("−24% wind load", "24", color="#7fe0a0", size=0.056),
           big("$58 million saved", "58", color="#ffd54a", y=0.24, size=0.05)), id="s6"),
    dict(S("And for typhoons, there's a 1,000-tonne damper near the top, slowed down by magnets. Follow for more.",
           W3, big("1,000 tonnes", "1,000-tonne", color="#7fd0ff")), id="s7"),
]

# ---------------------------------------------------------------- the world
TOWER = {"type": "twisttower", "id": "st", "pos": [0, 0, 0],
         "build": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0}, {"at": at("s2", 0.5), "v": 1}],
         "twist": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                   {"at": at("s2", word="turns"), "v": 0}, {"at": at("s2", 0.97), "v": 1},
                   {"at": at("s3", word="normal"), "v": 1}, {"at": at("s3", word="square"), "v": 0},
                   {"at": at("s5", word="twist"), "v": 0}, {"at": at("s5", word="Every", offset=-0.1), "v": 1}],
         "round": [{"at": 0, "v": 1}, {"at": at("s3", word="normal"), "v": 1}, {"at": at("s3", word="square"), "v": 0},
                   {"at": at("s5", word="round"), "v": 0}, {"at": at("s5", word="corners,"), "v": 1}],
         "taper": [{"at": 0, "v": 1}, {"at": at("s3", word="normal"), "v": 1}, {"at": at("s3", word="square"), "v": 0},
                   {"at": at("s5", word="taper"), "v": 0}, {"at": at("s5", word="and"), "v": 1}],
         "sway": [{"at": 0, "v": 0}, {"at": at("s4", 0.05), "v": 0}, {"at": at("s4", 0.35), "v": 1.2}, {"at": at("s4", word="rock."), "v": 2.0},
                  {"at": at("s5", 0.1), "v": 1.2}, {"at": at("s5", word="Every"), "v": 0.15}, {"at": at("s6", 0), "v": 0}],
         "period": 3.0,
         "cut": [{"at": 0, "v": 0}, {"at": at("s6", word="lighter", offset=-0.2), "v": 0}, {"at": at("s6", word="frame"), "v": 1},
                 {"at": at("s7", word="Follow", offset=-0.05), "v": 1}, {"at": at("s7", word="Follow"), "v": 0}],
         "swing": [{"at": 0, "v": 0}, {"at": at("s7", 0), "v": 0}, {"at": at("s7", 0.25), "v": 1.4}]}

WIND = {"type": "windwake", "r": 30, "x0": -320, "x1": 640, "y0": 360, "y1": 560, "levels": 3, "lanes": 10, "per": 3.0,
        "width": 1.5, "len": 150, "speed": 130, "seed": 3, "per_lane": 2, "gain": 0.42,
        "op": [{"at": 0, "v": 0}, {"at": at("s3", word="peels", offset=-0.3), "v": 0}, {"at": at("s3", word="peels"), "v": 1},
               {"at": at("s4", word="Up", offset=-0.1), "v": 1}, {"at": at("s4", word="Up"), "v": 0},
               {"at": at("s5", word="Every", offset=-0.1), "v": 0}, {"at": at("s5", word="Every"), "v": 1},
               {"at": at("s6", 0, offset=-0.05), "v": 1}, {"at": at("s6", 0), "v": 0}],
        "wake": [{"at": 0, "v": 46}, {"at": at("s5", 0), "v": 46}, {"at": at("s5", word="Every"), "v": 14}],
        "mix": [{"at": 0, "v": 0}, {"at": at("s5", 0), "v": 0}, {"at": at("s5", word="Every"), "v": 1}]}

OBJ = [
    {"type": "box", "pos": [0, -1, 0], "w": 6000, "h": 1, "d": 6000, "color": "#7d8288"},
    {"type": "box", "pos": [0, 0, 0], "w": 520, "h": 0.3, "d": 520, "color": "#7f9a6e"},
    {"type": "box", "pos": [0, 0.2, 0], "w": 120, "h": 0.4, "d": 120, "color": "#a7a49a"},
    {"type": "cityblocks", "area": [-1800, -1800, 1800, 1800], "clear": 300, "n": 620, "h": [14, 170], "seed": 9},
    {"type": "lujiazui", "swfc": [170, -60], "jinmao": [-60, 180], "pearl": [-330, -220], "river": [-760, 0, 25],
     "away": [{"from": at("s3", word="peels", offset=-0.012), "to": at("s6", 0, offset=-0.012)}]},
    TOWER,
    WIND,
    TAG("Damper: 1,000 tonnes", pos=[0, 568, 0], show=[{"from": at("s7", word="damper"), "to": at("s7", word="Follow", offset=-0.1)}]),
]


def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.32, ambient=0.12, exposure=1.0, envi=0.7):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome", "env_intensity": envi}


DAY = env("#3d78c8", "#cfe2f2", 2.0, "#fff3e2", [60, 55, 70], [1800, 9500])
DUSK = env("#1d3a7a", "#f0a070", 1.1, "#ffb07a", [80, 12, 60], [1800, 9500], hdri="sunset", hemi=0.3, exposure=1.0, envi=0.5)
SKY = {"s1": DAY, "s2": DAY, "s3": DAY, "s4": DAY, "s5": DAY, "s6": DAY, "s7": DUSK}

TOPV = ([-300, 1060, 20], [190, 470, 0])          # looking down the wind: downstream is up the screen
PLAN = {
    "s1": [(0, [150, 14, 118], [0, 380, 0], [168, 42, 140], [0, 390, 0], 62)],
    "s2": [(0, [760, 260, 860], [0, 290, 0], [880, 300, 640], [0, 300, 0], 45)],
    "s3": [(0, [600, 330, 620], [0, 340, 0], [540, 350, 660], [0, 345, 0], 46),
           ("peels", TOPV[0], TOPV[1], [-280, 1040, -20], [200, 470, 0], 50)],
    "s4": [(0, [-280, 1040, -20], [200, 470, 0], [-260, 1020, -40], [200, 470, 0], 50),
           ("Up", [-950, 380, 30], [0, 360, 0], [-930, 385, 60], [0, 362, 0], 46)],
    "s5": [(0, [-880, 395, 90], [0, 360, 0], [-800, 410, 150], [0, 360, 0], 47),
           ("Every", TOPV[0], TOPV[1], [-280, 1040, -20], [200, 470, 0], 50)],
    "s6": [(0, [-300, 110, 400], [0, 340, 0], [-380, 150, 300], [0, 350, 0], 55),
           ("lighter", [560, 300, 470], [0, 300, 0], [500, 320, 520], [0, 310, 0], 50)],
    "s7": [(0, [16, 563.5, 11], [0, 562, 0], [13.5, 564.5, 13.5], [0, 562, 0], 62),
           ("Follow", [900, 210, 720], [0, 330, 0], [960, 230, 620], [0, 335, 0], 45)],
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
    "style": "overcast", "terrain": False, "far": 14000, "shadows": True,
    "look": {**LOOK, "post": {"bloom": {"strength": 0.35, "threshold": 0.88}}},
    "env": ENVS,
    "objects": OBJ,
    "camera": CAMERA,
}

BASE = {
    "language": "en", "voice": "bm_george", "speed": 1.06,
    "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
    "music": {"mood": "epic", "volume": 0.09},
    "captions": CAPTIONS,
    "overlay": {"handle": "@Hypercurious-n9o", "progress_bar": False},
    "sound": {**SOUND, "first": "riser", "first_gain": 0.3,
              "hits": [{"at": at("s2", word="632"), "kind": "hit", "gain": 0.4},
                       {"at": at("s2", word="120"), "kind": "hit", "gain": 0.4},
                       {"at": at("s4", word="rock."), "kind": "boom", "gain": 0.45},
                       {"at": at("s6", word="24"), "kind": "hit", "gain": 0.4},
                       {"at": at("s6", word="58"), "kind": "hit", "gain": 0.4},
                       {"at": at("s7", word="1,000-tonne"), "kind": "boom", "gain": 0.5}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    build(HERE, [("ch01", "Shanghai Tower twist", SCENES)], BASE, "Why is China's tallest skyscraper twisted?", seed=1212)
