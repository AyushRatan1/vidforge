"""Builds the 9:16 Short "Why did Sweden move a whole church 5 km?" (ch01.json), Building Secrets #6.

    python longform/kiruna_short/build.py

Facts (read 22 Dec 2026): LKAB (672.4 t, 40 m wide, moved whole 19 to 20 Aug 2025 along a 5 km route; mining affects the
old centre); AFP via Khaleej Times, RTE, Malay Mail (red wooden church from 1912; remote-controlled flatbed trailers,
224 wheels, half a kilometre an hour over two days; the mine has weakened the ground; Europe's largest underground
mine); Euronews / AP (a road widened from 9 m to 24 m); Gulf News (steel beam system, two rows of trailers).
The model is stylised and not to scale; the route is drawn much shorter than 5 km.
"""
import math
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

HOOK = "Why did Sweden move a whole church 5 kilometres?"
SCENES = [
    dict(S(HOOK, W3, CHIP("Building Secrets #6", y=0.06), BIG("Why did Sweden move a whole church 5 km?", at_time=0.0, y=0.2, size=0.046, backed=True)), id="s1"),
    dict(S("This is Kiruna Church, in Sweden's Arctic. Built of wood in 1912, it's 40 metres wide and weighs 672 tonnes.",
           W3, CHIP("Kiruna, Sweden"), big("672 tonnes", "672")), id="s2"),
    dict(S("The problem is underneath. Kiruna sits beside Europe's biggest underground mine, and as it digs deeper, the ground under the town cracks and sinks.",
           W3, CHIP("LKAB iron ore mine")), id="s3"),
    dict(S("So engineers slid steel beams under the church, then rolled in remote-controlled trailers with 224 wheels.",
           W3, big("224 wheels", "224", color="#ffd54a")), id="s4"),
    dict(S("A road was widened from 9 metres to 24 to fit it. Then it rolled at half a kilometre an hour, slower than walking.",
           W3, big("9 m to 24 m", "9", color="#ffd54a", size=0.056, until="Then"), big("0.5 km/h", "half", color="#7fd0ff")), id="s5"),
    dict(S("Two days later, in August 2025, it reached its new home, 5 kilometres away, in one piece.",
           W3, CHIP("20 August 2025"), big("5 km", "5", color="#7dff9a")), id="s6"),
    dict(S("Next: why does this giant bridge have only one tower? Follow so you don't miss it.",
           W3, big("Next: the one-tower bridge", "Next:", color="#ff9a4a", size=0.05)), id="s7"),
]

GEO = {"p0": [0, 0], "ctrl": [600, 160], "p1": [1250, -220]}


def pose(u):
    (x0, z0), (cx, cz), (x1, z1) = GEO["p0"], GEO["ctrl"], GEO["p1"]
    a, b, c = (1 - u) ** 2, 2 * (1 - u) * u, u * u
    dx, dz = 2 * (1 - u) * (cx - x0) + 2 * u * (x1 - cx), 2 * (1 - u) * (cz - z0) + 2 * u * (z1 - cz)
    return a * x0 + b * cx + c * x1, a * z0 + b * cz + c * z1, -math.atan2(dz, dx)


def L(local, u):
    px, pz, h = pose(u)
    lx, ly, lz = local
    return [round(px + lx * math.cos(h) + lz * math.sin(h), 2), ly, round(pz - lx * math.sin(h) + lz * math.cos(h), 2)]


CHURCH = {"type": "kirunachurch", "id": "church", **GEO,
          "move": [{"at": 0, "v": 0.3}, {"at": at("s1", 0.99), "v": 0.325}, {"at": at("s2", 0), "v": 0},
                   {"at": at("s5", word="Then", offset=-0.1), "v": 0}, {"at": at("s5", 0.99), "v": 0.42},
                   {"at": at("s6", 0), "v": 0.93}, {"at": at("s6", word="kilometres"), "v": 1}],
          "rig": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                  {"at": at("s4", word="slid", offset=-0.2), "v": 0}, {"at": at("s4", 0.97), "v": 1}],
          "build": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0}, {"at": at("s2", 0.4), "v": 1}]}
SITE = {"type": "kirunasite", **GEO,
        "crack": [{"at": 0, "v": 0}, {"at": at("s3", word="digs", offset=-0.2), "v": 0}, {"at": at("s3", 0.98), "v": 0.93},
                 {"at": at("s4", 0, offset=-0.02), "v": 0.93}, {"at": at("s4", 0), "v": 0}],
        "widen": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0},
                  {"at": at("s5", word="widened", offset=-0.1), "v": 0}, {"at": at("s5", word="fit"), "v": 1}],
        "edges": [{"at": 0, "v": 0}, {"at": at("s5", 0), "v": 0}, {"at": at("s5", word="widened"), "v": 1},
                  {"at": at("s5", word="Then"), "v": 1}, {"at": at("s5", word="rolled"), "v": 0}],
        "plot": [{"at": 0, "v": 0}, {"at": at("s6", 0, offset=-0.02), "v": 0}, {"at": at("s6", 0), "v": 1}, {"at": at("s7", 0), "v": 0}]}
OBJ = [{"type": "box", "pos": [0, -1, 0], "w": 9000, "h": 1, "d": 9000, "color": "#7f8c62"}, SITE, CHURCH]

DAY = env("#4a86cc", "#dbe7ee", 1.9, "#fff3e0", [40, 55, -60], [1800, 8000])
DUSK = env("#1d3a7a", "#f2a878", 1.2, "#ffb07a", [80, 14, -50], [1800, 8000], hdri="sunset", hemi=0.3, envi=0.5)
SKY = {s: DAY for s in ORDER}
PLAN = {
    "s1": [(0, L([74, 2.2, -40], 0.3), L([0, 15, 0], 0.3), L([70, 2.6, -37], 0.325), L([0, 15.5, 0], 0.325), 58)],
    "s2": [(0, [105, 38, -110], [0, 15, 0], [125, 46, -85], [0, 16, 0], 46)],
    "s3": [(0, [330, 300, 470], [-330, 0, 90], [300, 330, 430], [-330, 0, 90], 54)],
    "s4": [(0, [50, 2.4, -46], [4, 6, -4], [44, 2.6, -41], [4, 6.5, -4], 62)],
    "s5": [(0, L([210, 58, -70], 0.12), L([60, 4, 0], 0.12), L([230, 66, -60], 0.12), L([60, 4, 0], 0.12), 50),
           ("Then", L([110, 14, -60], 0.1), L([0, 14, 0], 0.1), L([110, 16, -60], 0.42), L([0, 14, 0], 0.42), 52)],
    "s6": [(0, L([-10, 60, -190], 1.0), L([-45, 10, 0], 1.0), L([20, 66, -180], 1.0), L([-30, 10, 0], 1.0), 52)],
    "s7": [(0, L([80, 12, -62], 1.0), L([0, 17, 0], 1.0), L([92, 15, -50], 1.0), L([0, 18, 0], 1.0), 52)],
}
HITS = [{"at": at("s2", word="672"), "kind": "hit", "gain": 0.4}, {"at": at("s3", word="cracks"), "kind": "boom", "gain": 0.4},
        {"at": at("s4", word="224"), "kind": "hit", "gain": 0.4}, {"at": at("s5", word="half"), "kind": "hit", "gain": 0.35},
        {"at": at("s6", word="5"), "kind": "hit", "gain": 0.4}]

if __name__ == "__main__":
    build(HERE, [("ch01", "Kiruna Church", SCENES)], finish(PLAN, SKY, OBJ, HITS), HOOK, seed=1222)
