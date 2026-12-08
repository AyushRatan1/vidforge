"""Builds the ~60-second 9:16 Short "What if you rode a shooting star?" (ch01.json): the Geminid meteor shower that
peaks on the night of 13-14 December 2026, told as a ride on one grain from asteroid Phaethon to the sky over India.

    python longform/geminids_short/build.py            English (Hypercurious)
    python longform/geminids_short/build.py hi         Hindi (Hypercurious Hindi), written to ch01_hi.json

Facts: IMO 2026 maximum 14 December 14:00 UT (7:30 pm IST), ZHR 150, active 4-20 December, radiant near Castor, in
Delhi about 47 degrees up by 11 pm and almost overhead by 2 am (Business Today, 30 Nov 2026, citing IMO and EarthSky);
waxing crescent moon setting in the evening (EarthSky); Geminids hit the air at about 35 km/s (Wikipedia, RMG);
most are about the size of a grain of sand and glow for a second or two (Windows to the Universe / NESTA); 85% burn up
40-55 miles (64-89 km) up (NASA Meteoroid Environment Office, 2012); heating is ram pressure, not friction (Space.com);
3200 Phaethon: 5.8 km, perihelion 0.14 AU (less than half Mercury's), surface up to about 750 C at perihelion
(Wikipedia). Delhi to Mumbai great-circle distance 1,148 km: 33 s at 35 km/s (our arithmetic).
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from kit import S, build  # noqa: E402
from explainer import CAPTIONS, SOUND, LOOK, CHIP, BIG, TAG, at, shots  # noqa: E402

HINDI = len(sys.argv) > 1 and sys.argv[1] == "hi"
W3 = {"type": "world3d"}
ORDER = [f"s{k}" for k in range(1, 8)]


def big(text, word, color="#ffffff", until=None, y=0.17, size=0.066):
    return BIG(text, at_word=word, y=y, color=color, size=size, until_word=until, backed=True)


def fact(text, word, color="#ffd54a", until=None, y=0.27, size=0.05):
    return BIG(text, at_word=word, y=y, color=color, size=size, until_word=until, backed=True)


if not HINDI:
    W = dict(n150="150", ride="rode", ph="Phaethon,", hot="750", trail="trail", earth="Earth", grain="grains,", v="35",
             delhi="Delhi", up="100", glow="glows.", press="pressure,", boil="boils", sec="second,", alt="65", shoot="shooting",
             look="Look")
    SCENES = [
        dict(S("On the night of 13 December, up to 150 shooting stars an hour will fall from the sky. What if you rode one?",
               W3, CHIP("Geminid meteor shower, 13 to 14 Dec"), big("Up to 150 an hour", W["n150"], color="#ffd54a")), id="s1"),
        dict(S("Each one is a crumb of Phaethon, a 5.8 km asteroid that swings closer to the Sun than Mercury and bakes at about 750 degrees.",
               W3, CHIP("Asteroid 3200 Phaethon"), big("~750°C", W["hot"], color="#ff8a4a")), id="s2"),
        dict(S("It leaves a trail of rocky dust behind it, and every December, Earth ploughs straight through that trail.",
               W3, CHIP("Phaethon's dust trail")), id="s3"),
        dict(S("You're one of those grains, about the size of sand. You hit the air at 35 km per second: Delhi to Mumbai in half a minute.",
               W3, big("35 km/s", W["v"]), fact("Delhi → Mumbai: ~33 s", W["delhi"])), id="s4"),
        dict(S("About 100 km up, the air in front of you is squeezed so hard it glows. That's pressure, not friction.",
               W3, big("~100 km up", W["up"]), fact("Squeezed air, not friction", W["press"], color="#9fd0ff")), id="s5"),
        dict(S("Your rock boils away in about a second, 65 to 90 km above the ground.",
               W3, big("~1 second", W["sec"], color="#ff8a4a"), fact("65 to 90 km up", W["alt"], color="#ffffff")), id="s6"),
        dict(S("From the ground, that second is a shooting star. Look up after midnight on 13 December, somewhere dark. Follow for more what-ifs.",
               W3, big("13 to 14 Dec, after midnight", W["look"], color="#ffd54a", size=0.052)), id="s7"),
    ]
else:
    W = dict(n150="150", ride="सवार", ph="फेथॉन", hot="750", trail="धूल", earth="धरती", grain="कण", v="35",
             delhi="दिल्ली", up="100", glow="चमकने", press="दबाव", boil="भाप", sec="सेकंड", alt="65", shoot="टूटता",
             look="13")
    SCENES = [
        dict(S("13 दिसंबर की रात, आसमान से हर घंटे 150 तक टूटते तारे गिरेंगे। क्या होगा अगर आप उनमें से एक पर सवार हो जाएं?",
               W3, CHIP("जेमिनिड उल्का बौछार, 13-14 दिसंबर"), big("हर घंटे 150 तक", W["n150"], color="#ffd54a")), id="s1"),
        dict(S("हर उल्का फेथॉन का एक टुकड़ा है, 5.8 किलोमीटर का एक एस्टेरॉयड जो बुध से भी ज़्यादा सूरज के पास जाता है और 750 डिग्री तक तपता है।",
               W3, CHIP("एस्टेरॉयड 3200 फेथॉन"), big("~750°C", W["hot"], color="#ff8a4a")), id="s2"),
        dict(S("यह अपने पीछे पत्थर की धूल छोड़ता जाता है, और हर दिसंबर धरती ठीक उसी धूल के बीच से गुज़रती है।",
               W3, CHIP("फेथॉन की धूल")), id="s3"),
        dict(S("आप उन्हीं में से एक कण हैं, रेत के दाने जितने। आप 35 किलोमीटर प्रति सेकंड से हवा से टकराते हैं: दिल्ली से मुंबई आधे मिनट में।",
               W3, big("35 किमी/सेकंड", W["v"]), fact("दिल्ली → मुंबई: ~33 सेकंड", W["delhi"])), id="s4"),
        dict(S("करीब 100 किलोमीटर ऊपर, आपके सामने की हवा इतनी दबती है कि चमकने लगती है। ये रगड़ नहीं, दबाव है।",
               W3, big("~100 किमी ऊपर", W["up"]), fact("दबी हुई हवा, रगड़ नहीं", W["press"], color="#9fd0ff")), id="s5"),
        dict(S("करीब एक सेकंड में आपका पत्थर भाप बन जाता है, ज़मीन से 65 से 90 किलोमीटर ऊपर।",
               W3, big("~1 सेकंड", W["sec"], color="#ff8a4a"), fact("65 से 90 किमी ऊपर", W["alt"], color="#ffffff")), id="s6"),
        dict(S("ज़मीन से वही एक सेकंड एक टूटता तारा है। 13 दिसंबर की आधी रात के बाद, किसी अंधेरी जगह से ऊपर देखिए। ऐसे और 'क्या होगा अगर' के लिए फॉलो करें।",
               W3, big("13-14 दिसंबर, आधी रात के बाद", W["look"], color="#ffd54a", size=0.05)), id="s7"),
    ]

# ---------------------------------------------------------------- places
G = -300000          # the ground: a hilltop with a house and stargazers (s1 at dusk, s7 at night)
X2 = 300000          # Phaethon by the Sun
X3 = 600000          # Earth and the dust trail
RE = 6000            # s4-s6: Earth below (radius 6,000 units, so 1 unit is about 1 km), the grain at 60-150 units up
A0, A1 = [0, 150, 110], [0, 58, -38]     # the grain's straight dive


def only(o, sids):
    """Show an object during the given run of scenes only."""
    sids = [sids] if isinstance(sids, str) else sids
    k = ORDER.index(sids[-1])
    o = dict(o)
    o["build"] = {"from": at(sids[0], 0, offset=-0.03), "to": at(sids[0], 0, offset=-0.02), "op": "drop", "height": 0}
    if k + 1 < len(ORDER):
        o["hide"] = {"at": at(ORDER[k + 1], 0, offset=-0.01), "dur": 0.01}
    return o


OBJ = []
# the ground
OBJ += [
    {"type": "massif", "pos": [G, 0, 0], "size": [3000, 3000], "n": 160, "palette": "rock", "snowline": 1e6, "amp": 6, "noise_scale": 0.01,
     "flat": [[0, 0, 40, 0]], "peaks": [[-300, -900, 160, 500, 1.6], [500, -1200, 220, 600, 1.5], [1200, -700, 120, 400, 1.7]], "seed": 21},
    {"type": "house", "pos": [G - 6, 0, -6], "rot": 20, "w": 6, "d": 5, "h": 3.2, "color": "#c9a27a", "roof": "#6e3b2a"},
    {"type": "trees", "pos": [G, 0, 0], "count": 9, "area": [-26, -34, 22, -14], "seed": 4},
    {"type": "person", "pos": [G + 1.2, 0, 1.5], "rot": 200, "cloth": "#2f6fd6", "turban": False},
    {"type": "person", "pos": [G + 2.4, 0, 0.8], "rot": 190, "cloth": "#d8332f", "turban": False, "scale": 0.8},
    only({"type": "meteors", "radiant": [-0.2, 0.62, -0.76], "spread": 38, "rate": 3.2, "from": at("s1", 0, offset=-0.5), "to": at("s1", 1.0),
          "burst": [{"at": at("s1", 0.02), "n": 5}, {"at": at("s1", word=W["n150"]), "n": 7}], "seed": 3, "width": 1.8}, "s1"),
    only({"type": "stars", "seed": 4, "count": 3200, "size": 1.7, "opacity": 0.95}, "s7"),
    only({"type": "stars", "seed": 5, "count": 900, "size": 1.4, "opacity": 0.45}, "s1"),
    only({"type": "meteors", "radiant": [-0.12, 0.66, -0.74], "spread": 38, "rate": 3.6, "from": at("s7", 0, offset=-0.5), "to": at("s7", 1.0, offset=1),
          "burst": [{"at": at("s7", word=W["shoot"]), "n": 6}], "seed": 8, "width": 1.8}, "s7"),
]
# Phaethon baking by the Sun, shedding dust
OBJ += [
    {"type": "planet", "kind": "rocky", "pos": [X2 - 3000, 5200, -3000], "r": 1300, "colors": ["#fff6d0", "#ffe9a0", "#fffbe8"], "seed": 3,
     "craters": 0, "glow": True, "halo": "#ffd27a", "halo_size": 3.2, "halo_opacity": 0.9},
    {"type": "asteroid", "id": "ph", "pos": [X2, 0, 0], "r": 5, "shape": [1.3, 0.85, 1.0], "spin": 0.06, "seed": 6,
     "hot": [{"at": at("s2", 0), "v": 0.0}, {"at": at("s2", word=W["hot"]), "v": 0.12}], "hot_color": "#ff5a1a", "color": "#3d3833", "color2": "#5d544b"},
    {"type": "dust", "a": [X2 + 2, -1, 4], "b": [X2 + 300, -40, 380], "r": 22, "count": 6000, "speed": 6, "size": 3.0, "seed": 5},
    only({"type": "stars", "seed": 9, "count": 2600, "size": 1.2}, ["s2", "s6"]),
    TAG("3200 Phaethon" if not HINDI else "3200 फेथॉन", pos=[X2, 7.5, 0], show=[{"from": at("s2", word=W["ph"]), "to": at("s2", 0.6)}]),
]
# Earth meets the trail
OBJ += [
    {"type": "earth", "pos": [X3, 0, 0], "r": 60, "spin": 0.02, "seed": 3, "tilt": 23},
    {"type": "dust", "a": [X3 - 900, 120, -500], "b": [X3 + 700, -90, 420], "r": 80, "count": 14000, "speed": 40, "size": 2.6, "seed": 7},
    TAG("Earth" if not HINDI else "धरती", pos=[X3, 72, 0], show=[{"from": at("s3", word=W["earth"]), "to": at("s3", 1.0)}]),
]
# the dive: Earth below, the grain falling, burning, gone
DIVE = {"from": at("s4", 0), "to": at("s6", 1.0), "ease": "linear"}
OBJ += [
    {"type": "planet", "kind": "rocky", "pos": [0, -RE, 0], "r": RE, "colors": ["#123a66", "#1d5590", "#2c6fae", "#e6edf5", "#cfdceb"], "seed": 12, "craters": 0, "spin": 0, "tilt": 90},
    {"type": "asteroid", "id": "grain", "r": 0.35, "shape": [1.1, 0.9, 1.0], "spin": 0.4, "seed": 9, "detail": 4, "craters": 6,
     "color": "#4a4440", "color2": "#7a6e62", "path": [A0, A1], **DIVE,
     "hot": [{"at": at("s5", 0), "v": 0}, {"at": at("s5", word=W["glow"]), "v": 1}, {"at": at("s6", word=W["sec"]), "v": 1}]},
    {"type": "fireball", "path": [A0, A1], **DIVE, "dir": [0, A1[1] - A0[1], A1[2] - A0[2]], "len": 36, "w": 0.32,
     "burn": [{"at": at("s4", 0), "v": 0}, {"at": at("s5", 0), "v": 0.05}, {"at": at("s5", word=W["glow"]), "v": 0.95},
              {"at": at("s6", word=W["boil"]), "v": 1.0}, {"at": at("s6", word=W["sec"]), "v": 0.0}]},
]
# the grain itself vanishes as it boils away
OBJ[-2]["hide"] = {"at": at("s6", word=W["sec"], offset=0.1), "dur": 0.4}

# ---------------------------------------------------------------- light and sky
def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.3, ambient=0.1, exposure=1.0, envi=0.6, bg="dome"):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": bg, "env_intensity": envi}


DUSK = env("#1c3576", "#f0a070", 0.9, "#ffb07a", [60, 6, -80], [600, 6000], hdri="sunset", hemi=0.35, exposure=1.0, envi=0.45)
SPACE = env("#000000", "#02030a", 2.8, "#fff2dc", [-43, 72, -43], [1e6, 2e6], hdri="night", hemi=0.1, ambient=0.12, envi=0.15)
EARTHSPACE = env("#000000", "#03050d", 2.4, "#fff4e6", [-60, 40, 50], [1e6, 2e6], hdri="night", hemi=0.05, ambient=0.04, envi=0.15)
UPPER = env("#010208", "#3b78c9", 2.2, "#fff4e6", [-60, 35, 70], [1e6, 2e6], hdri="night", hemi=0.06, ambient=0.05, envi=0.2)
NIGHT = env("#0a1430", "#2a3d70", 0.5, "#a9bde8", [40, 50, 30], [600, 5000], hdri="night", hemi=0.22, ambient=0.09, exposure=1.1, envi=0.3)
SKY = {"s1": DUSK, "s2": SPACE, "s3": EARTHSPACE, "s4": UPPER, "s5": UPPER, "s6": UPPER, "s7": NIGHT}

# ---------------------------------------------------------------- camera
PLAN = {
    "s1": [(0, [G + 4.5, 1.5, 9.5], [G - 4, 20, -40], [G + 3.5, 1.6, 8], [G - 5, 26, -40], 60)],
    "s2": [(0, [X2 + 24, -9, 17], [X2, 3, 0], [X2 + 19, -7, 23], [X2, 3, 0], 45)],
    "s3": [(0, [X3 + 170, 70, 300], [X3, 0, 0], [X3 + 120, 50, 230], [X3, 0, 0], 50)],
    "s6": [(0, [A1[0] + 34, A1[1] + 14, A1[2] + 4], [A1[0], A1[1] + 8, A1[2] + 10], [A1[0] + 40, A1[1] + 16, A1[2] + 2], [A1[0], A1[1] + 6, A1[2]], 50)],
    "s7": [(0, [G + 4.5, 1.3, 9.5], [G - 3, 24, -40], [G + 3.8, 1.3, 8.4], [G - 3, 28, -40], 60)],
}
CAMERA, ENVS = [], []
for k, sid in enumerate(ORDER):
    nxt = ORDER[k + 1] if k + 1 < len(ORDER) else None
    if sid in ("s4", "s5"):   # ride along with the grain (offsets turn with its heading)
        off0, off1 = ([3.0, 1.4, -6.5], [2.2, 1.0, -4.5]) if sid == "s4" else ([4.5, 0.6, -0.5], [3.8, 0.5, 0.5])
        look = [0, -0.2, 2.0] if sid == "s4" else [0, 0, 0.6]
        CAMERA += [{"at": at(sid, 0), "follow": "grain", "offset": off0, "look_offset": look, "fov": 50},
                   {"at": at(nxt, 0, offset=-0.012), "follow": "grain", "offset": off1, "look_offset": look, "fov": 50}]
    elif sid == "s6":   # wide, from the side, as the streak burns out
        CAMERA += [{"at": at(sid, 0), "follow": "grain", "offset": [-42, 6, -4], "look_offset": [0, -3, 4], "fov": 50},
                   {"at": at(nxt, 0, offset=-0.012), "follow": "grain", "offset": [-48, 7, -2], "look_offset": [0, -3, 4], "fov": 50}]
    else:
        CAMERA += shots(sid, PLAN[sid], nxt)
    if ENVS:
        ENVS.append({**ENVS[-1], "at": at(sid, 0, offset=-0.012)})
    ENVS.append({**SKY[sid], "at": at(sid, 0)})
ENVS[0] = {**ENVS[0], "at": 0}
CAMERA[0] = {**CAMERA[0], "at": 0}

WORLD = {
    "style": "overcast", "terrain": False, "far": 40000, "shadows": True,
    "look": {**LOOK, "post": {"bloom": {"strength": 0.5, "threshold": 0.85, "radius": 0.5}, "ao": {"intensity": 0.5}}},
    "env": ENVS,
    "objects": OBJ,
    "camera": CAMERA,
}

BASE = {
    "language": "hi" if HINDI else "en", "voice": "hf_alpha" if HINDI else "bm_george", "speed": 1.12 if HINDI else 1.06,
    "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
    "music": {"mood": "epic", "volume": 0.09},
    "captions": CAPTIONS,
    "overlay": {"progress_bar": False} if HINDI else {"handle": "@Hypercurious-n9o", "progress_bar": False},
    "sound": {**SOUND, "first": "riser", "first_gain": 0.3,
              "hits": [{"at": at("s1", word=W["n150"]), "kind": "hit", "gain": 0.4},
                       {"at": at("s2", word=W["hot"]), "kind": "hit", "gain": 0.35},
                       {"at": at("s4", word=W["v"]), "kind": "whoosh", "gain": 0.45},
                       {"at": at("s5", word=W["glow"]), "kind": "boom", "gain": 0.5},
                       {"at": at("s6", word=W["sec"]), "kind": "hit", "gain": 0.4}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    if HINDI:
        build(HERE, [("ch01_hi", "जेमिनिड", SCENES)], BASE, "क्या होगा अगर आप एक टूटते तारे पर सवार हो जाएं?", seed=1213)
    else:
        build(HERE, [("ch01", "Ride a shooting star", SCENES)], BASE, "What if you rode a shooting star?", seed=1213)
