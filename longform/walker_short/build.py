"""Builds the ~52-second 9:16 Short "Why did this building get up and walk?" (ch01.json), Building Secrets #5: Shanghai's
Lagena Primary School walking on 198 hydraulic legs, in the build-it-in-3D style (one word on screen at a time).

    python longform/walker_short/build.py

Facts (read 18 Dec 2026): CNN via Boing Boing (built 1935, five storeys; moved about 62 m and rotated 21 degrees to make
room for a new commercial and office complex; engineers dug around the base and installed 198 mobile supports that act
like robotic legs; 18 days; Shanghai Evolution Shift developed the method in 2018; first use for historical
preservation); Domus (Huangpu district; the supports are split into two groups that rise and fall alternately like
steps; 18 days, 21 degrees, 62 m); Interesting Engineering and Hackaday (October 2020; 7,600 tonnes; the T shape and
a curved route ruled out rails or flatbeds). The model is stylised and not to scale in its details; the legs are drawn
taller than the real ones so you can see them.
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


HOOK = "Why did this building get up and walk?"
SCENES = [
    dict(S(HOOK, W3, CHIP("Building Secrets #5", y=0.06), BIG(HOOK, at_time=0.0, y=0.2, size=0.05, backed=True)), id="s1"),
    dict(S("This is the Lagena Primary School in Shanghai. Five storeys, built in 1935, and it weighs 7,600 tonnes.",
           W3, CHIP("Shanghai, China"), big("7,600 tonnes", "7,600")), id="s2"),
    dict(S("In 2020, it stood right where a new office complex had to go. The city wanted to keep it, so it had to move.",
           W3, CHIP("October 2020")), id="s3"),
    dict(S("But it's shaped like a T, and the route curved, so the usual rails and trailers wouldn't work.", W3), id="s4"),
    dict(S("So engineers dug around the base and slid 198 hydraulic legs underneath. Half of them lift and step forward, then the other half. Left, right, like walking.",
           W3, big("198 legs", "198", color="#ffd54a"), CHIP("Legs drawn taller than real", y=0.06)), id="s5"),
    dict(S("Step by step, it walked 62 metres and turned 21 degrees. The whole trip took 18 days.",
           W3, big("62 m", "62", color="#7dff9a"), big("21°", "21", color="#7fd0ff", y=0.24, size=0.05),
           big("18 days", "18", color="#ffd54a", y=0.31, size=0.05)), id="s6"),
    dict(S("Next: why did Sweden move a whole church 5 kilometres? Follow so you don't miss it.",
           W3, big("Next: Kiruna Church", "Next:", color="#ff9a4a", size=0.056)), id="s7"),
]

GEO = {"p0": [0, 0], "ctrl": [-32, -6], "p1": [-55, 28], "rot0": 0, "turn": 21}

SCHOOL = {"type": "walkingschool", "id": "school", **GEO, "steps": 40, "lift": 3.0,
          "walk": [{"at": 0, "v": 0.3}, {"at": at("s1", 0.99), "v": 0.335}, {"at": at("s2", 0), "v": 0},
                   {"at": at("s5", word="Half", offset=-0.1), "v": 0}, {"at": at("s5", 0.99), "v": 0.07},
                   {"at": at("s6", word="Step"), "v": 0.07}, {"at": at("s6", word="degrees."), "v": 1}],
          "build": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0}, {"at": at("s2", 0.55), "v": 1}],
          "highlight": [{"at": 0, "v": 0}, {"at": at("s5", word="Half", offset=-0.1), "v": 0}, {"at": at("s5", word="Half"), "v": 1},
                        {"at": at("s6", 0, offset=-0.05), "v": 1}, {"at": at("s6", 0), "v": 0}],
          "tglow": [{"at": 0, "v": 0}, {"at": at("s4", word="T,", offset=-0.2), "v": 0}, {"at": at("s4", word="T,"), "v": 1},
                    {"at": at("s4", word="route", offset=0.2), "v": 1}, {"at": at("s4", word="so"), "v": 0}]}

HIDE5 = [{"at": at("s5", 0, offset=-0.02), "v": 1}, {"at": at("s5", 0), "v": 0},          # off under the building in s5
         {"at": at("s6", 0, offset=-0.02), "v": 0}, {"at": at("s6", 0), "v": 1}]
SITE = {"type": "schoolsite", **GEO,
        "ghost": [{"at": 0, "v": 0}, {"at": at("s3", word="office", offset=-0.2), "v": 0}, {"at": at("s3", word="complex"), "v": 1},
                  {"at": at("s3", word="keep", offset=-0.1), "v": 1}, {"at": at("s3", word="move."), "v": 0}],
        "route": [{"at": 0, "v": 0}, {"at": at("s3", word="move.", offset=-0.1), "v": 0}, {"at": at("s3", 0.99), "v": 1}, *HIDE5],
        "from_op": [{"at": 0, "v": 0}, {"at": at("s3", word="move.", offset=-0.1), "v": 0}, {"at": at("s3", 0.99), "v": 1}, *HIDE5],
        "to_op": [{"at": 0, "v": 0}, {"at": at("s3", word="move.", offset=-0.1), "v": 0}, {"at": at("s3", 0.99), "v": 1}, *HIDE5]}

OBJ = [
    {"type": "box", "pos": [0, -1, 0], "w": 6000, "h": 1, "d": 6000, "color": "#7c8186"},
    {"type": "cityblocks", "area": [-1500, -1500, 1500, 1500], "clear": 190, "n": 760, "h": [14, 90], "seed": 21},
    {"type": "lujiazui", "swfc": [-1350, 1250], "jinmao": [-1550, 1150], "pearl": [-1250, 1500], "river": [-1000, 900, 40]},
    SITE, SCHOOL,
]


def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.34, ambient=0.13, exposure=1.0, envi=0.7):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome", "env_intensity": envi}


DAY = env("#4a83c9", "#d8e4ec", 1.9, "#fff2de", [-40, 60, -55], [1400, 7000])
DUSK = env("#1d3a7a", "#f2a878", 1.2, "#ffb07a", [-80, 14, -50], [1400, 7000], hdri="sunset", hemi=0.3, envi=0.5)
SKY = {**{s: DAY for s in ORDER}, "s7": DUSK}

import math


def pose(u):
    """The school's centre and heading at walk progress u, as in the walkingschool kit."""
    (x0, z0), (cx, cz), (x1, z1) = GEO["p0"], GEO["ctrl"], GEO["p1"]
    a, b, c = (1 - u) ** 2, 2 * (1 - u) * u, u * u
    return a * x0 + b * cx + c * x1, a * z0 + b * cz + c * z1, math.radians(GEO["rot0"] + GEO["turn"] * u)


def L(local, u):
    """A point given in the school's own frame, in the world, at walk progress u."""
    px, pz, h = pose(u)
    lx, ly, lz = local
    return [round(px + lx * math.cos(h) + lz * math.sin(h), 2), ly, round(pz - lx * math.sin(h) + lz * math.cos(h), 2)]


PLAN = {
    "s1": [(0, L([46, 1.6, -31], 0.3), L([2, 8.5, 0], 0.3), L([42, 1.8, -29], 0.335), L([2, 9, 0], 0.335), 60)],
    "s2": [(0, [115, 70, -130], [0, 9, 6], [145, 82, -98], [0, 10, 6], 46)],
    "s3": [(0, [175, 135, -175], [-18, 22, 10], [190, 145, -150], [-18, 24, 10], 50)],
    "s4": [(0, [-22, 235, -40], [-26, 0, 12], [-24, 228, -34], [-26, 0, 12], 50)],
    "s5": [(0, L([6, 1.0, -15], 0), L([0, 1.6, 4], 0), L([4, 1.0, -13.5], 0), L([0, 1.6, 4], 0), 62),
           ("Half", L([9, 0.9, -10.5], 0.0), L([3, 1.1, -4], 0.0), L([8.4, 0.9, -10], 0.07), L([3, 1.1, -4], 0.07), 52)],
    "s6": [(0, [45, 120, -150], [-28, 4, 14], [30, 125, -158], [-28, 4, 14], 52)],
    "s7": [(0, [10, 28, -55], [-55, 9, 28], [0, 32, -60], [-55, 10, 28], 50)],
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
    "style": "overcast", "terrain": False, "far": 9000, "shadows": True,
    "look": {**LOOK, "post": {"bloom": {"strength": 0.3, "threshold": 0.9}}},
    "env": ENVS, "objects": OBJ, "camera": CAMERA,
}

BASE = {
    "language": "en", "voice": "bm_george", "speed": 1.06,
    "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
    "music": {"mood": "epic", "volume": 0.09},
    "captions": CAPTIONS,
    "overlay": {"handle": "@Hypercurious-n9o", "progress_bar": False},
    "sound": {**SOUND, "first": "riser", "first_gain": 0.3,
              "hits": [{"at": at("s2", word="7,600"), "kind": "hit", "gain": 0.4},
                       {"at": at("s3", word="move."), "kind": "hit", "gain": 0.35},
                       {"at": at("s5", word="198"), "kind": "boom", "gain": 0.45},
                       {"at": at("s6", word="62"), "kind": "hit", "gain": 0.4},
                       {"at": at("s6", word="18"), "kind": "hit", "gain": 0.4}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    build(HERE, [("ch01", "Walking school", SCENES)], BASE, HOOK, seed=1218)
