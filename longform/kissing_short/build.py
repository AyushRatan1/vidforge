"""Builds the 9:16 Short "Why did humans start kissing?" (ch01.json), Ancient Humans #2.

    python longform/kissing_short/build.py

Facts (read 27 Dec 2026): University of Oxford (Brindle, Talbot and West 2025, Evolution and Human Behavior: kissing
evolved 21.5 to 16.9 million years ago in the ancestor of the large apes; Neanderthals likely kissed; shared oral
microbes and interbreeding suggest humans and Neanderthals kissed each other; risk of disease, no obvious advantage;
documented in 46 percent of human cultures); University of Copenhagen (Arboll and Rasmussen 2023, Science: written
evidence from Mesopotamia 4,500 years ago); Smithsonian (kissing and pair bonding). The reasons are hypotheses.
"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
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

HOOK = "Why did humans start kissing?"
SCENES = [
    dict(S(HOOK, W3, CHIP("Ancient Humans #2", y=0.06), BIG(HOOK, at_time=0.0, y=0.2, size=0.056, backed=True)), id="s1"),
    dict(S("It's a bit of a mystery. Kissing can spread disease, and it has no obvious survival benefit. So why do it?", W3), id="s2"),
    dict(S("For a start, it's older than us. Chimps, bonobos and orangutans kiss too. Oxford scientists traced it back to an ape ancestor, up to 21 million years ago.",
           W3, big("21 million years ago", "21", color="#ffd54a", y=0.05, size=0.048)), id="s3"),
    dict(S("Neanderthals probably kissed as well. We shared mouth microbes and had children with them, so humans and Neanderthals likely kissed each other.",
           W3, CHIP("Human + Neanderthal")), id="s4"),
    dict(S("The oldest written kisses are on clay tablets from Mesopotamia, 4,500 years old.", W3, big("4,500 years old", "4,500", color="#7fd0ff")), id="s5"),
    dict(S("As for why, one idea is that it's a close-up test of a partner. Another is that it builds a bond. But it's not universal. Romantic kissing is documented in only 46 percent of cultures.",
           W3, big("46% of cultures", "46", color="#7dff9a")), id="s6"),
    dict(S("Next: how did ancient humans sleep without beds? Follow so you don't miss it.", W3, big("Next: the first beds", "Next:", color="#ff9a4a", size=0.056)), id="s7"),
]
P, T, M = 5000, 8000, 11000      # apes in the trees' shade, the family tree, the tablet
KX = 0.187                        # half the distance between the two people


def couple(x, z, nea=False, **kw):
    a = {"type": "hominin", "pos": [x - KX, 0, z], "rot": 90, "skin": "#5f3822", "beard": True, "wear": 1, "pose": "kiss", "tilt": 0.22, "still": True, **kw}
    b = {"type": "hominin", "pos": [x + KX, 0, z], "rot": -90, "skin": "#c99a78" if nea else "#7a4a2e", "hair": "#7a3a1c" if nea else "#1d1410", "long": True,
         "wear": 1, "hide": "#6e5a44", "pose": "kiss", "tilt": 0.22, "still": True, "brow": nea, "phase": 1.5, "seed": 7, **kw}
    return [a, b]


NEAR = [{"at": 0, "pose": "near"}, {"at": at("s1", word="kissing", offset=-0.5), "pose": "kiss"}]
OBJ = [
    {"type": "savanna", "clear": [[0, 0, 1.0], [0, 3, 1.8], [1.4, 2.0, 1.7], [-1.3, 2.4, 1.7]], "n": 9000},
    *couple(0, 0, pose=NEAR, blend=0.9),
    {"type": "savanna", "pos": [2500, 0, 0], "seed": 11, "clear": [[0, 0, 1.0], [0, 3, 1.8]], "n": 7000},
    *couple(2500, 0, nea=True),
    {"type": "germs", "a": [-0.16, 1.63, 0.02], "b": [0.16, 1.63, 0.02], "size": 0.007, "spread": 0.3, "n": 90,
     "op": [{"at": 0, "v": 0}, {"at": at("s2", word="spread", offset=-0.2), "v": 0}, {"at": at("s2", word="disease,"), "v": 1}, {"at": at("s2", 0.98), "v": 1}, {"at": at("s3", 0), "v": 0}]},
    {"type": "savanna", "pos": [P, 0, 0], "seed": 21, "ground": "#6f7d3c", "clear": [[0, 0, 1.0], [0, 3, 2.4]], "n": 5000},
    {"type": "hominin", "ape": True, "fur": "#b5561f", "skin": "#5a4038", "pos": [P - 0.465, 0, 0], "rot": 90, "pose": [{"at": 0, "pose": "squat"}, {"at": at("s3", word="Chimps,"), "pose": "squatkiss"}], "still": True, "tilt": 0.15},
    {"type": "hominin", "ape": True, "fur": "#a04a1a", "skin": "#5a4038", "pos": [P + 0.465, 0, 0], "rot": -90, "pose": [{"at": 0, "pose": "squat"}, {"at": at("s3", word="Chimps,"), "pose": "squatkiss"}], "still": True, "tilt": 0.15, "phase": 2},
    {"type": "kisstree", "pos": [T, 0, 0], "grow": [{"at": 0, "v": 0}, {"at": at("s3", word="Oxford"), "v": 0.02}, {"at": at("s3", word="million"), "v": 1}]},
    TAG("Orangutans", pos=[T - 1.5, 8.75, 0], show=[{"from": at("s3", word="21"), "to": at("s3", 0.99)}]),
    TAG("Chimps, bonobos", pos=[T - 0.75, 9.5, 0], show=[{"from": at("s3", word="21"), "to": at("s3", 0.99)}]),
    TAG("Neanderthals", pos=[T + 0.6, 10.25, 0], show=[{"from": at("s3", word="21"), "to": at("s3", 0.99)}]),
    TAG("Us", pos=[T + 1.75, 8.75, 0], show=[{"from": at("s3", word="21"), "to": at("s3", 0.99)}]),
    TAG("First kiss", pos=[T, -0.8, 0], show=[{"from": at("s3", word="traced"), "to": at("s3", 0.99)}]),
    {"type": "claytablet", "pos": [M, 0, 0], "read": [{"at": 0, "v": 0}, {"at": at("s5", 0.1), "v": 0}, {"at": at("s5", 0.95), "v": 1}]},
]
DAY = env("#4a8fd0", "#efe0bd", 1.9, "#fff0d4", [40, 70, 60], [260, 1400])
GOLD = env("#4f6db0", "#ffc58a", 1.7, "#ffd2a0", [-50, 30, 60], [260, 1400], hdri="sunset", envi=0.6)
DARK = env("#1a2750", "#4a4a86", 1.0, "#ffffff", [20, 50, 60], [400, 2000], envi=0.4)
SKY = {"s1": GOLD, "s2": DAY, "s3": DAY, "s4": GOLD, "s5": DAY, "s6": GOLD, "s7": GOLD}
N = 2500
PLAN = {
    "s1": [(0, [0.5, 1.5, 2.6], [0, 1.45, 0], [0.25, 1.55, 1.9], [0, 1.52, 0], 48)],
    "s2": [(0, [0.1, 1.62, 1.15], [0, 1.6, 0], [-0.1, 1.62, 0.95], [0, 1.6, 0], 46)],
    "s3": [(0, [P + 0.5, 0.9, 3.0], [P, 0.85, 0], [P + 0.2, 0.95, 2.4], [P, 0.9, 0], 48),
           ("Oxford", [T, 4.6, 16], [T, 4.6, 0], [T, 4.9, 15], [T, 4.9, 0], 50)],
    "s4": [(0, [N - 0.9, 1.4, 2.7], [N, 1.4, 0], [N + 0.5, 1.5, 2.0], [N, 1.5, 0], 48)],
    "s5": [(0, [M + 0.9, 1.3, 3.2], [M, 1.0, 0], [M - 0.2, 1.1, 2.5], [M, 0.98, 0], 48)],
    "s6": [(0, [-0.6, 1.58, 1.3], [0, 1.58, 0], [-0.3, 1.58, 1.15], [0, 1.58, 0], 46), ("Another", [1.6, 1.0, 3.4], [0, 1.15, 0], [1.0, 1.1, 3.0], [0, 1.2, 0], 50)],
    "s7": [(0, [-1.4, 0.9, 3.8], [0, 1.2, 0], [-0.8, 1.0, 3.4], [0, 1.22, 0], 50)],
}
HITS = [{"at": at("s2", word="disease,"), "kind": "hit", "gain": 0.35}, {"at": at("s3", word="21"), "kind": "boom", "gain": 0.45}, {"at": at("s5", word="4,500"), "kind": "hit", "gain": 0.4}, {"at": at("s6", word="46"), "kind": "hit", "gain": 0.4}]

if __name__ == "__main__":
    build(HERE, [("ch01", "First kiss", SCENES)], finish(PLAN, SKY, OBJ, HITS, far=3000), HOOK, seed=1228)
