"""Builds the 9:16 Short "Why doesn't the Leaning Tower of Pisa fall?" (ch01.json), Building Secrets #4, in the
build-it-in-3D style (one word on screen at a time).

    python longform/pisa_short/build.py

Facts (all read 16 Dec 2026): Ingenia, Royal Academy of Engineering, "The stabilisation of the Leaning Tower of Pisa"
(14,500 tonnes; foundation 19.6 m wide, up to 5.5 m deep; begun August 1173, stopped about 1178, resumed about 1272; soft
silt over 30 m of soft marine clay, average settlement about 3 m; the clay gained strength during the pauses, otherwise
it would have fallen; in 1990 the seventh floor overhung by about 4.5 m; 41 extraction holes on the north side);
Institution of Civil Engineers (it started tilting five years after 1173; closed 1990, reopened 2001); history.com (a war
between Pisa and Genoa halted the work for nearly a century; the pause likely prevented a collapse); Imperial College
London, 2011 (close to collapse; about 38 cubic metres of soil removed from under the raised end, straightened by 45 cm;
in May 2008 engineers announced it had stopped moving for the first time in its history).
The model is stylised; the movement in s1, s4 and s6 is exaggerated (s6 says so on screen).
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


HOOK = "Why doesn't the Leaning Tower of Pisa fall?"
SCENES = [
    dict(S(HOOK, W3, CHIP("Building Secrets #4", at_time=0), BIG(HOOK, at_time=0, y=0.2, size=0.05, backed=True)), id="s1"),
    dict(S("This Italian bell tower weighs 14,500 tonnes. Begun in 1173, within five years it was leaning.",
           W3, CHIP("Pisa, Italy"), big("14,500 tonnes", "14,500", until="Begun"), big("1173", "1173,", color="#ffd54a")), id="s2"),
    dict(S("Its problem is underneath: clay so soft that the tower has sunk about 3 metres.",
           W3, CHIP("Simplified, not to scale"), big("Sunk 3 m", "3", color="#ff9a4a")), id="s3"),
    dict(S("But war stopped the work for almost a century. Meanwhile, the weight squeezed the clay firmer. Without that break, it would have toppled.",
           W3, CHIP("Work stopped about 1178 to 1272"), big("Almost 100 years", "century.", color="#ffd54a", size=0.056, until="Without")), id="s4"),
    dict(S("Still, the lean kept growing. By 1990 it hung 4.5 metres out, close to collapse.",
           W3, big("1990", "1990", until="4.5"), big("4.5 m overhang", "4.5", color="#ff6a5a", size=0.058)), id="s5"),
    dict(S("The fix sounds crazy: dig under the high side. Engineers pulled out 38 cubic metres of soil, and the tower tipped back 45 centimetres. In 2008, it stopped moving.",
           W3, CHIP("Movement exaggerated", until_word="2008,"), big("38 m³ of soil", "38", until="45"), big("45 cm straighter", "45", color="#7fe0a0", size=0.056, until="2008,"),
           big("2008: stopped moving", "2008,", color="#7fe0a0", size=0.05)), id="s6"),
    dict(S("It still leans, just not enough to fall. Tomorrow: why does Marina Bay Sands have a ship on top? Follow so you don't miss it.",
           W3, big("Tomorrow: Marina Bay Sands", "Tomorrow:", color="#ffd54a", size=0.046)), id="s7"),
]

E = -0.02   # just before a scene's first frame


def hold(*pairs):
    """Step-and-move keys: (time ref, value) pairs."""
    return [{"at": a, "v": v} for a, v in pairs]


def cutkeys(*spans):
    k = [{"at": 0, "v": 0}]
    for a, b in spans:
        k += [{"at": {**a, "offset": -0.011}, "v": 0}, {"at": {**a, "offset": -0.01}, "v": 1}]
        if b:
            k += [{"at": {**b, "offset": -0.011}, "v": 1}, {"at": {**b, "offset": -0.01}, "v": 0}]
    return k


TOP = [[-9, 0, 34, "#3f8fd2"], [-13, 0, 30, "#f2c14e"], [10, 0, 26, "#e2574c"], [16, 0, 40, "#ffffff"], [-18, 0, 48, "#7bb661"],
       [7, 0, 52, "#8e6bbf"], [-4, 0, 24, "#f08a4b"], [20, 0, 60, "#3f8fd2"]]
PEOPLE = [{"pos": p[:3], "top": p[3], "rot": i * 1.1, "skin": ["#c98f6a", "#8a5a3a", "#e3b491"][i % 3]} for i, p in enumerate(TOP)]
PUSH = [-3.15, 0, 70]
PEOPLE.append({"pos": PUSH, "pose": "push", "top": "#e2574c", "rot": 0.25})

TOWER = {"type": "pisatower", "id": "pisa", "pos": [0, 0, 0], "front_people": PEOPLE, "mark_lean": 9.0,
         "storeys": hold((0, 8), (at("s2", 0, offset=E), 8), (at("s2", 0), 0.6), (at("s2", word="five"), 3.0), (at("s2", 1.0), 3.0),
                       (at("s4", word="Without", offset=E), 3.0), (at("s4", word="Without"), 8)),
         "lean": hold((0, 5.5), (at("s1", 0.5), 15), (at("s1", 0.98), 7), (at("s2", 0, offset=E), 7), (at("s2", 0), 0),
                      (at("s2", word="five"), 0), (at("s2", word="leaning."), 5), (at("s3", 0, offset=E), 5), (at("s3", 0), 0.5), (at("s3", 1.0), 3.5),
                      (at("s4", word="Without", offset=E), 3.5), (at("s4", word="Without"), 5), (at("s4", word="toppled.", offset=-0.35), 12), (at("s4", 0.995), 58),
                      (at("s5", 0, offset=E), 58), (at("s5", 0), 3), (at("s5", word="1990"), 5.5),
                      (at("s6", 0, offset=E), 5.5), (at("s6", 0), 9), (at("s6", word="soil,"), 9), (at("s6", word="centimetres."), 5.2)),
         "sink": hold((0, 0), (at("s3", 0, offset=E), 0), (at("s3", 0), 3), (at("s3", word="sunk", offset=-0.2), 3), (at("s3", 0.97), 0)),
         "sag": hold((0, 0), (at("s3", word="sunk", offset=-0.2), 0), (at("s3", 0.97), 3)),
         "cut": cutkeys((at("s3", 0), at("s4", 0)), (at("s4", word="Meanwhile,"), at("s4", word="Without")), (at("s6", word="dig"), at("s6", word="2008,"))),
         "squeeze": hold((0, 0), (at("s4", word="Meanwhile,", offset=E), 0), (at("s4", word="Meanwhile,"), 0.03), (at("s4", word="firmer."), 0.95), (at("s4", word="Without"), 0.99)),
         "people": hold((0, 1), (at("s2", 0, offset=E), 1), (at("s2", 0), 0), (at("s5", 0, offset=E), 0), (at("s5", 0), 1)),
         "plumb": hold((0, 0), (at("s5", word="1990"), 0), (at("s5", word="metres"), 1), (at("s6", 0, offset=E), 1), (at("s6", 0), 0)),
         "drill": hold((0, 0), (at("s6", 0.02), 0), (at("s6", word="Engineers"), 1), (at("s6", word="2008,", offset=E), 1), (at("s6", word="2008,"), 0)),
         "soil": hold((0, 0), (at("s6", word="high"), 0), (at("s6", word="tipped"), 0.97), (at("s6", word="2008,", offset=E), 0.97), (at("s6", word="2008,"), 0)),
         "mark": cutkeys((at("s6", word="Engineers"), at("s6", word="2008,")))}

MB = [6000, 0, 0]
OBJ = [
    TOWER,
    {"type": "pisasquare", "pos": [0, 0, 0]},
    {"type": "massif", "pos": [0, -10, -3200], "size": [8000, 2200], "n": 140, "palette": "forest", "amp": 30,
     "peaks": [[-1500, 0, 420, 1000, 1.6], [700, -200, 520, 1100, 1.5], [2300, 100, 380, 900, 1.7]], "seed": 6},
    {"type": "trees", "area": [-75, -130, -34, -30], "count": 14, "scale": 2.6, "seed": 3, "color": "#4c7f37"},
    {"type": "box", "pos": [6000, -1.2, 0], "w": 5000, "h": 1, "d": 5000, "color": "#2f86a6"},
    {"type": "box", "pos": [6000, -0.6, -60], "w": 700, "h": 1, "d": 220, "color": "#b8b4a6"},
    {"type": "marinabay", "pos": MB},
    TAG("Soft clay", pos=[-8, -24, 1], show=[{"from": at("s3", word="clay"), "to": at("s3", 1.0)}]),
    TAG("Water squeezed out", pos=[0, -33, 1], show=[{"from": at("s4", word="weight"), "to": at("s4", word="Without")}]),
    TAG("High side", pos=[13, 6, 0], show=[{"from": at("s6", word="dig"), "to": at("s6", word="Engineers")}]),
]


def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.32, ambient=0.12, exposure=1.0, envi=0.7):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome", "env_intensity": envi}


DAY = env("#3a7bcc", "#d3e6f4", 2.0, "#fff0d8", [-55, 50, 70], [1500, 9000])
GOLD = env("#4a7fc0", "#f6d9ae", 1.8, "#ffd9a0", [-70, 30, 60], [1500, 9000], hemi=0.34)
SKY = {**{s: DAY for s in ORDER}, "s7": GOLD}

PLAN = {
    "s1": [(0, [12, 2.2, 62], [-4, 27, 0], [-10, 2.2, 56], [-5, 27, 0], 66)],
    "s2": [(0, [44, 16, 62], [0, 12, 0], [26, 20, 70], [0, 15, 0], 52),
           ("five", [6, 3, 56], [-1, 13, 0], [2, 3, 50], [-1, 13, 0], 52)],
    "s3": [(0, [6, 0, 84], [0, -4, 0], [0, -6, 76], [0, -8, 0], 54)],
    "s4": [(0, [-30, 8, 52], [0, 12, 0], [-14, 10, 56], [0, 12, 0], 50),
           ("Meanwhile,", [4, -10, 74], [0, -12, 0], [0, -13, 62], [0, -14, 0], 54),
           ("Without", [-6, 3, 108], [-10, 22, 0], [-12, 3, 112], [-15, 21, 0], 58)],
    "s5": [(0, [-34, 10, 78], [-2, 26, 0], [-26, 8, 82], [-3, 26, 0], 52),
           ("hung", [-18, 4, 66], [-4, 22, 0], [-16, 4, 60], [-5, 21, 0], 60)],
    "s6": [(0, [44, 12, 44], [18, 5, 0], [39, 9, 45], [19, 4, 0], 58),
           ("dig", [14, 1, 52], [10, -2, 0], [12, -1, 48], [9, -3, 0], 54),
           ("soil,", [0, 14, 100], [-2, 20, 0], [-3, 15, 94], [-3, 21, 0], 54),
           ("2008,", [38, 34, 92], [-1, 25, 0], [20, 36, 100], [-1, 25, 0], 48)],
    "s7": [(0, [-2.3, 1.45, 75.2], [-2.3, 8.6, 60], [-2.4, 1.45, 74.6], [-2.4, 8.4, 60], 64),
           ("Tomorrow:", [MB[0] + 430, 95, 800], [MB[0] + 12, 115, 0], [MB[0] + 300, 130, 850], [MB[0] + 14, 115, 0], 50)],
}
CAMERA, ENVS = [], []
for k, sid in enumerate(ORDER):
    nxt = ORDER[k + 1] if k + 1 < len(ORDER) else None
    CAMERA += shots(sid, PLAN[sid], nxt)
    if ENVS:
        ENVS.append({**ENVS[-1], "at": at(sid, 0, offset=-0.012)})
    ENVS.append({**SKY[sid], "at": at(sid, 0)})
    if sid == "s4":   # the waiting years: the sun wheels across the sky
        n = 8
        for j in range(1, n + 1):
            x = -90 if j % 2 == 0 else 90
            ENVS.append({**DAY, "sun_dir": [x, 45, 60], "at": at("s4", 0.34 * (j - 0.06) / n)})
            ENVS.append({**DAY, "sun_dir": [-90, 45, 60] if j < n else DAY["sun_dir"], "at": at("s4", 0.34 * j / n)})
ENVS[0] = {**ENVS[0], "at": 0}
CAMERA[0] = {**CAMERA[0], "at": 0}

WORLD = {
    "style": "overcast", "terrain": False, "far": 12000, "shadows": True,
    "look": {**LOOK, "post": {"bloom": {"strength": 0.2, "threshold": 0.95}}},
    "env": ENVS, "objects": OBJ, "camera": CAMERA,
}

BASE = {
    "language": "en", "voice": "bm_george", "speed": 1.06,
    "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
    "music": {"mood": "epic", "volume": 0.09},
    "captions": CAPTIONS,
    "overlay": {"handle": "@Hypercurious-n9o", "progress_bar": False},
    "sound": {**SOUND, "first": "riser", "first_gain": 0.3,
              "hits": [{"at": at("s2", word="14,500"), "kind": "hit", "gain": 0.4},
                       {"at": at("s3", word="sunk"), "kind": "boom", "gain": 0.45},
                       {"at": at("s4", word="toppled."), "kind": "boom", "gain": 0.5},
                       {"at": at("s5", word="4.5"), "kind": "hit", "gain": 0.4},
                       {"at": at("s6", word="38"), "kind": "hit", "gain": 0.35},
                       {"at": at("s6", word="45"), "kind": "hit", "gain": 0.4},
                       {"at": at("s7", word="Tomorrow:"), "kind": "boom", "gain": 0.45}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    build(HERE, [("ch01", "Leaning Tower of Pisa", SCENES)], BASE, HOOK, seed=1216)
