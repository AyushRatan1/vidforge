"""Builds the 9:16 Short "How did humans survive without clothes?" (ch01.json), Ancient Humans #1.

    python longform/noclothes_short/build.py

Facts (read 27 Dec 2026): University of Florida / EurekAlert (Toups et al. 2011: clothing lice split from head lice about
170,000 years ago; body hair lost about 1 million years ago); CBS / Discover (range 83,000 to 170,000 years);
Scientific American, Jablonski (two to five million eccrine sweat glands; bare skin sheds heat better than fur);
California Academy of Sciences (dark skin likely evolved around the time body hair went). Other estimates put hair loss
nearer 2 million years. Figures are stylised.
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

HOOK = "How did humans survive without clothes?"
SCENES = [
    dict(S(HOOK, W3, CHIP("Ancient Humans #1", y=0.06), BIG(HOOK, at_time=0.0, y=0.2, size=0.05, backed=True)), id="s1"),
    dict(S("Our ancestors lost their fur about a million years ago. But clothes may have come only 170,000 years ago. That's a very long time with nothing on.",
           W3, big("Fur gone: 1 million years ago", "million", size=0.042), big("Clothes: 170,000 years ago", "170,000", color="#ffd54a", y=0.24, size=0.042)), id="s2"),
    dict(S("Trick one: sweat. Bare skin has two to five million sweat glands. In the African heat, humans stayed cool while furry animals overheated.",
           W3, big("2 to 5 million sweat glands", "five", color="#7fd0ff", size=0.044)), id="s3"),
    dict(S("Trick two: darker skin. As the fur disappeared, skin likely darkened, a built-in shield from the burning sun.", W3, CHIP("Natural sunscreen")), id="s4"),
    dict(S("And on cold nights? Shelter, body heat, and later, fire.", W3), id="s5"),
    dict(S("So how do we know when clothes began? Lice. Body lice live in clothing, and their DNA split from head lice around 170,000 years ago.",
           W3, big("The clue: lice", "Lice.", color="#7dff9a")), id="s6"),
    dict(S("Next: why did humans start kissing? Follow so you don't miss it.", W3, big("Next: the first kiss", "Next:", color="#ff9a4a", size=0.056)), id="s7"),
]
C, X = 3000, 6000      # the fire shelter and the lice, far from the savanna
SK = "#6b4028"
OBJ = [
    {"type": "savanna", "clear": [[0, 0, 0.3], [0, 3.3, 1.9], [1.4, 2.6, 1.2], [-1.4, 2.6, 1.2]], "tall": 0.86, "n": 18000, "near": 0.35},
    {"type": "hominin", "id": "a", "pos": [0, 0, 0], "skin": "#b98a68", "skin2": "#5a3320", "beard": True, "spear": True,
     "pose": [{"at": 0, "pose": "spear"}, {"at": at("s4", 0), "pose": "shade"}, {"at": at("s5", 0), "pose": "spear"}],
     "tone": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0.45}, {"at": at("s2", word="million", offset=0.6), "v": 0.45}, {"at": at("s2", word="clothes"), "v": 0.95}, {"at": at("s3", 0, offset=-0.02), "v": 0.95}, {"at": at("s3", 0), "v": 0.8},
              {"at": at("s4", 0, offset=-0.02), "v": 0.8}, {"at": at("s4", 0), "v": 0}, {"at": at("s4", word="darkened", offset=-0.6), "v": 0}, {"at": at("s4", word="darkened", offset=0.5), "v": 1}],
     "fuzz": [{"at": 0, "v": 0}, {"at": at("s2", 0, offset=-0.02), "v": 0}, {"at": at("s2", 0), "v": 1}, {"at": at("s2", word="fur"), "v": 1}, {"at": at("s2", word="million"), "v": 0}],
     "wear": [{"at": 0, "v": 0}, {"at": at("s2", word="clothes"), "v": 0}, {"at": at("s2", word="170,000"), "v": 1}, {"at": at("s2", word="That's", offset=0.2), "v": 1}, {"at": at("s2", word="long"), "v": 0},
              {"at": at("s7", 0, offset=-0.02), "v": 0}, {"at": at("s7", 0), "v": 1}],
     "sweat": [{"at": 0, "v": 0}, {"at": at("s3", 0), "v": 0}, {"at": at("s3", word="sweat."), "v": 1}, {"at": at("s4", 0, offset=-0.02), "v": 1}, {"at": at("s4", 0), "v": 0}]},
    {"type": "hominin", "pos": [-1.5, 0, -1.6], "rot": 12, "skin": SK, "long": True, "pose": "stand", "phase": 2, "seed": 5},
    {"type": "hominin", "pos": [1.7, 0, -2.2], "rot": -14, "skin": "#5a3320", "pose": "stand", "phase": 4, "seed": 9},
    {"type": "antelope", "pos": [-4, 0, -9], "rot": 0, "run": [{"at": 0, "v": -60}, {"at": at("s3", word="African", offset=-0.2), "v": -9}, {"at": at("s3", word="furry"), "v": 4}, {"at": 999, "v": 4}],
     "tired": [{"at": 0, "v": 0}, {"at": at("s3", word="furry"), "v": 0}, {"at": at("s3", word="overheated.", offset=-0.1), "v": 1}]},
    {"type": "sunshield", "pos": [0, 0, 0], "op": [{"at": 0, "v": 0}, {"at": at("s4", 0), "v": 0}, {"at": at("s4", 0.12), "v": 1}, {"at": at("s5", 0, offset=-0.02), "v": 1}, {"at": at("s5", 0), "v": 0}]},
    {"type": "firecamp", "pos": [C, 0, 0]},
    {"type": "hominin", "pos": [C - 0.95, 0, 0.75], "rot": 128, "skin": "#5a3320", "beard": True, "pose": "warm"},
    {"type": "hominin", "pos": [C - 0.25, 0, 1.2], "rot": 168, "skin": SK, "long": True, "pose": "sit", "phase": 2},
    {"type": "hominin", "pos": [C + 0.25, 0, 1.2], "rot": 192, "skin": "#4d2c1b", "pose": "sit", "phase": 3},
    {"type": "hominin", "pos": [C + 0.98, 0, 0.7], "rot": 234, "skin": SK, "long": True, "pose": "warm", "phase": 5, "seed": 8},
    {"type": "licesplit", "pos": [X, 0, 0], "split": [{"at": 0, "v": 0}, {"at": at("s6", word="DNA", offset=-0.2), "v": 0}, {"at": at("s6", word="head"), "v": 1}]},
    TAG("Head louse", pos=[X - 1.1, 1.75, -0.6], show=[{"from": at("s6", word="head"), "to": at("s6", 0.99)}]),
    TAG("Body louse", pos=[X + 1.1, 1.75, -0.6], show=[{"from": at("s6", word="head"), "to": at("s6", 0.99)}]),
]
DAY = env("#4a8fd0", "#efe0bd", 2.0, "#fff0d4", [50, 80, 45], [260, 1400])
NIGHT = env("#0f1c3c", "#2c3f66", 0.35, "#a8c0ff", [-30, 60, -50], [60, 500], hdri="night", hemi=0.22, ambient=0.16, envi=0.25)
DUSK = env("#3a5590", "#ffb877", 1.5, "#ffc48a", [-60, 22, 50], [260, 1400], hdri="sunset", envi=0.5)
SKY = {**{s: DAY for s in ORDER}, "s5": NIGHT, "s7": DUSK}
PLAN = {
    "s1": [(0, [0.5, 1.15, 4.6], [0, 1.2, 0], [0.35, 1.2, 3.7], [0, 1.25, 0], 50)],
    "s2": [(0, [-1.5, 1.35, 3.5], [0, 1.08, 0], [1.3, 1.35, 3.4], [0, 1.1, 0], 48)],
    "s3": [(0, [0.35, 1.52, 1.25], [0, 1.45, 0], [0.2, 1.5, 1.05], [0, 1.44, 0], 44),
           ("African", [1.5, 1.7, -1.5], [-2, 1.0, -9], [1.5, 1.6, -3.2], [0.1, 0.9, -9], 46)],
    "s4": [(0, [-0.9, 1.1, 3.6], [0.1, 1.25, 0], [-0.5, 1.15, 3.1], [0.1, 1.3, 0], 50)],
    "s5": [(0, [C + 0.3, 1.25, -4.6], [C, 0.75, 0.6], [C - 0.2, 1.2, -3.8], [C, 0.75, 0.6], 50)],
    "s6": [(0, [X + 0.6, 3.0, 5.6], [X, 0.6, -0.1], [X, 5.0, 8.2], [X, 0.7, -0.2], 48)],
    "s7": [(0, [1.1, 1.0, 3.6], [0, 1.25, 0], [0.6, 1.1, 3.2], [0, 1.28, 0], 50)],
}
HITS = [{"at": at("s2", word="million"), "kind": "hit", "gain": 0.4}, {"at": at("s2", word="170,000"), "kind": "hit", "gain": 0.4}, {"at": at("s3", word="sweat."), "kind": "hit", "gain": 0.35},
        {"at": at("s4", word="darker"), "kind": "hit", "gain": 0.35}, {"at": at("s6", word="Lice."), "kind": "boom", "gain": 0.45}]

if __name__ == "__main__":
    build(HERE, [("ch01", "Before clothes", SCENES)], finish(PLAN, SKY, OBJ, HITS, far=3000), HOOK, seed=1227)
