"""Builds the ~60-second 9:16 Short "Why is there a giant golden ball inside this skyscraper?" (ch01.json): Taipei 101
and its 660-tonne tuned mass damper, in the build-it-in-3D style (one word on screen at a time).

    python longform/taipei_short/build.py

Facts: Guinness World Records, "Largest tuned mass damper" (660 tonnes, between the 87th and 92nd floors of the 508 m
Taipei 101, completed 31 Dec 2004; it saps the sway and the dampers turn it into heat; maximum design swing 1.5 m;
farthest swing 1 m, Typhoon Soudelor, Aug 2015); CTBUH and Taiwan News (5.5 m diameter, cuts movement by up to 40%);
Business Insider (tallest building in the world when completed in 2004; Pacific Ring of Fire); Cambridge / Bhadeshia
(record until Burj Khalifa, January 2010); The Geek Atlas (public viewing areas on the 88th and 89th floors).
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
# one word at a time, on a dark pill (the "built in 3D" Shorts look)
CAPTIONS = {"style": "clean", "y": 0.71, "size": 0.056, "max_words": 1, "width": 0.86, "uppercase": True,
            "box": "#15181d", "box_alpha": 0.82}


def big(text, word, color="#ffffff", y=0.16, size=0.064, until=None):
    return BIG(text, at_word=word, y=y, color=color, size=size, until_word=until, backed=True)


SCENES = [
    dict(S("Why is there a giant golden ball hanging inside this skyscraper?", W3), id="s1"),
    dict(S("This is Taipei 101 in Taiwan. When it opened in 2004, it was the tallest building in the world, 508 metres high.",
           W3, CHIP("Taipei 101, Taiwan"), big("508 m", "508"), big("Tallest in the world, 2004", "tallest", color="#ffd54a", y=0.24, size=0.044)), id="s2"),
    dict(S("But Taiwan sits on the Ring of Fire, and typhoons hit it every year. Strong winds rock the top of a tower this tall back and forth.",
           W3, CHIP("Pacific Ring of Fire")), id="s3"),
    dict(S("So between the 87th and 92nd floors, engineers hung a 660-tonne steel ball, 5.5 metres wide.",
           W3, big("660 tonnes", "660-tonne", color="#ffd54a"), big("5.5 m wide", "5.5", y=0.24, size=0.048)), id="s4"),
    dict(S("When the building sways one way, the ball swings the other, and giant shock absorbers turn that motion into heat. It cuts the sway by up to 40 percent.",
           W3, big("Up to 40% less sway", "40", color="#7fe0a0", size=0.054)), id="s5"),
    dict(S("In 2015, Typhoon Soudelor pushed the ball a full metre. That's its record.",
           W3, CHIP("Typhoon Soudelor, 8 Aug 2015"), big("1 metre", "metre.", color="#ff8a4a")), id="s6"),
    dict(S("It's the biggest damper of its kind in the world, and you can stand right next to it. Follow for more.",
           W3, CHIP("Viewing floors 88 and 89")), id="s7"),
]

# ---------------------------------------------------------------- the world
BY = 352          # the ball's height
OBJ = [
    {"type": "box", "pos": [0, -1, 0], "w": 4000, "h": 1, "d": 4000, "color": "#7b8087"},
    {"type": "box", "pos": [0, 0, 0], "w": 260, "h": 0.2, "d": 220, "color": "#9aa09a"},
    {"type": "cityblocks", "area": [-1600, -1600, 1600, 1600], "clear": 150, "n": 520, "h": [14, 150], "seed": 7},
    {"type": "massif", "pos": [0, -10, -2600], "size": [7000, 2200], "n": 160, "palette": "forest", "amp": 30,
     "peaks": [[-900, 0, 520, 900, 1.6], [600, -200, 600, 1000, 1.5], [2000, 200, 420, 800, 1.7]], "seed": 4},
    {"type": "massif", "pos": [0, -10, 2800], "size": [7000, 2200], "n": 140, "palette": "forest", "amp": 30,
     "peaks": [[-1500, 200, 380, 800, 1.6], [1200, 0, 450, 900, 1.6]], "seed": 5},
    {"type": "taipei101", "id": "t101", "pos": [0, 0, 0],
     "build": [{"at": 0, "v": 1}, {"at": at("s2", 0, offset=-0.02), "v": 1}, {"at": at("s2", 0), "v": 0}, {"at": at("s2", 0.92), "v": 1}],
     "sway": [{"at": at("s3", 0.25), "v": 0}, {"at": at("s3", 0.7), "v": 1.8}, {"at": at("s4", 0.1), "v": 0.25},
              {"at": at("s5", 0), "v": 0.25}, {"at": at("s6", 0), "v": 0.35}, {"at": at("s7", 0), "v": 0.1}],
     "sway_ref": 0.3, "ball_max": 1.2, "period": 2.6,
     "push": [{"at": at("s6", 0), "v": 0}, {"at": at("s6", word="pushed"), "v": 1.0}, {"at": at("s7", 0), "v": 0.1}],
     "cut": [{"at": at("s4", 0.15), "v": 0}, {"at": at("s4", word="hung"), "v": 1}],
     "night": [{"at": at("s6", 0, offset=-0.05), "v": 0}, {"at": at("s6", 0), "v": 1}]},
    {"type": "streaks", "count": 420, "box": [160, 90, 160], "dir": [1, -0.04, 0.1], "speed": 140, "len": 26, "opacity": 0.32,
     "from": at("s3", 0.3), "to": at("s3", 1.0), "seed": 3},
    {"type": "streaks", "count": 700, "box": [60, 40, 60], "dir": [0.5, -1, 0.15], "speed": 60, "len": 3.5, "opacity": 0.5,
     "color": "#c9d6e8", "from": at("s6", 0), "to": at("s6", 1.0), "seed": 5},
    TAG("Damper: 660 tonnes", pos=[0, BY + 5, 0], show=[{"from": at("s4", word="engineers"), "to": at("s4", 1.0)}]),
]


def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.32, ambient=0.12, exposure=1.0, envi=0.7):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome", "env_intensity": envi}


DAY = env("#3d78c8", "#cfe2f2", 2.0, "#fff3e2", [60, 55, 70], [1500, 9000])
STORM = env("#141b26", "#3a4658", 0.35, "#b9c6d8", [40, 50, 30], [250, 2500], hdri="night", hemi=0.2, ambient=0.1, exposure=1.0, envi=0.25)
DUSK = env("#1d3a7a", "#f0a070", 1.1, "#ffb07a", [80, 10, 60], [1500, 9000], hdri="sunset", hemi=0.3, exposure=1.0, envi=0.5)
SKY = {"s1": DAY, "s2": DAY, "s3": DAY, "s4": DAY, "s5": DAY, "s6": STORM, "s7": STORM}

PLAN = {
    "s1": [(0, [70, 6, 140], [0, 300, 0], [95, 40, 170], [0, 320, 0], 60)],
    "s2": [(0, [520, 150, 620], [0, 240, 0], [700, 190, 420], [0, 250, 0], 50)],
    "s3": [(0, [40, 250, 980], [0, 250, 0], [-60, 260, 940], [0, 255, 0], 45)],
    "s4": [(0, [160, 320, 230], [0, 340, 0], [60, 352, 92], [0, BY, 0], 50)],
    "s5": [(0, [17, 350, 15], [0, BY, 0], [13, 351, 19], [0, BY, 0], 50)],
    "s6": [(0, [42, 357, 54], [0, BY, 0], [34, 355, 46], [0, BY, 0], 45)],
    "s7": [(0, [16.5, 350.2, 9], [4, 350, 1], [15, 350.2, 11], [4, 350, 1], 50),
           ("Follow", [620, 140, 720], [0, 250, 0], [680, 150, 640], [0, 250, 0], 50)],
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
    "look": {**LOOK, "post": {"bloom": {"strength": 0.3, "threshold": 0.9}}},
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
              "hits": [{"at": at("s2", word="508"), "kind": "hit", "gain": 0.4},
                       {"at": at("s4", word="660-tonne"), "kind": "boom", "gain": 0.5},
                       {"at": at("s5", word="40"), "kind": "hit", "gain": 0.4},
                       {"at": at("s6", word="metre."), "kind": "boom", "gain": 0.5}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    build(HERE, [("ch01", "Taipei 101's golden ball", SCENES)], BASE, "Why is there a giant golden ball inside this skyscraper?", seed=1210)
