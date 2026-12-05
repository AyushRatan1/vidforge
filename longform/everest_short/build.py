"""Builds the ~60-second 9:16 Short "What if you climbed Everest in one minute?" (ch01.json), a journey from base
camp to the summit in the explainer look (longform/explainer.py).

    python longform/everest_short/build.py            English (Hypercurious)
    python longform/everest_short/build.py hi         Hindi (Hypercurious Hindi), written to ch01_hi.json

Facts: Everest base camps (Wikipedia: South Base Camp 5,364 m); Death zone (Wikipedia: oxygen pressure about half of
sea level at base camp, less than a third at the summit; above 8,000 m the body uses oxygen faster than it can be
replaced and cannot acclimatise); Khumbu Icefall (Wikipedia: the glacier moves 0.9 to 1.2 m a day; ladders over
crevasses); Western Cwm (Wikipedia: the snow bowl reflects and amplifies sunlight, warming the valley; Camp 2 at about
6,400 m); Alan Arnette's South Col route profile (C3 7,162 m on the Lhotse Face, South Col about 7,950 m, South Col to
summit typically 7 to 12 hours); Uphill Athlete / Alpenglow (a typical expedition takes about two months, mostly
acclimatisation); FAA AC 61-107B time of useful consciousness (2.5 to 3 minutes at 28,000 ft, 1 to 2 minutes at
30,000 ft, at rest); summit height 8,848.86 m (China-Nepal survey, 2020). Scenery is stylised, not to scale.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from kit import S, build  # noqa: E402
from explainer import CAPTIONS, SOUND, LOOK, CHIP, BIG, TAG, at, shots  # noqa: E402

HINDI = len(sys.argv) > 1 and sys.argv[1] == "hi"
W3 = {"type": "world3d"}
ORDER = [f"s{k}" for k in range(1, 8)]


def alt(text, word, color="#ffffff", until=None):
    """The altitude readout for a scene, on a dark box so it reads over snow."""
    return BIG(text, at_word=word, y=0.17, color=color, size=0.068, until_word=until, backed=True)


def fact(text, word, color="#ffd54a", until=None, y=0.27, size=0.05):
    return BIG(text, at_word=word, y=y, color=color, size=size, until_word=until, backed=True)


# ---------------------------------------------------------------- script (and the words that time things)
if not HINDI:
    W = dict(go="Everest", bc="5,364", ice="First,", day="metre", lad="ladders.", camp3="Camp", c2="6,400", bright="bright,", hot="hot.",
             wall="wall", c3="7,160", dz="8,000", death="death", burn="burns", mid="midnight:", hrs="12", top="8,849", third="third",
             real="Real", mins="minutes")
    SCENES = [
        dict(S("What if you climbed Everest in one minute? Base camp alone is 5,364 metres up, with half the oxygen of sea level.",
               W3, CHIP("Everest Base Camp, Nepal"), alt("5,364 m", W["bc"]), fact("½ the oxygen", "half")), id="s1"),
        dict(S("First, the Khumbu Icefall. This river of ice moves about a metre a day, and you cross its cracks on ladders.",
               W3, CHIP("Khumbu Icefall"), alt("5,600 m", W["ice"]), fact("~1 m a day", W["day"])), id="s2"),
        dict(S("Then a valley of snow so bright, the sun bounces off every wall. At 6,400 metres, it can feel hot.",
               W3, CHIP("Western Cwm, Camp 2"), alt("6,400 m", W["c2"])), id="s3"),
        dict(S("Next, a giant wall of blue ice. Camp 3 is a row of tents dug into it, at 7,160 metres.",
               W3, CHIP("Lhotse Face, Camp 3"), alt("7,160 m", W["c3"])), id="s4"),
        dict(S("At 8,000 metres you enter the death zone. Your body burns oxygen faster than it can take it in.",
               W3, CHIP("South Col, Camp 4"), alt("8,000 m", W["dz"], color="#ff7a5a"), fact("DEATH ZONE", W["death"], color="#ff7a5a")), id="s5"),
        dict(S("Summit day starts around midnight: up to 12 hours along a narrow ridge, on bottled oxygen.",
               W3, CHIP("Summit push"), fact("Up to 12 hours", W["hrs"], y=0.17, size=0.06)), id="s6"),
        dict(S("8,849 metres. The top of the world, with a third of the oxygen. Real climbers take two months to adapt. "
               "Dropped here without that, you'd have about two minutes of clear thinking. Follow for more what-ifs.",
               W3, CHIP("Summit: 8,848.86 m (2020 survey)"), alt("8,849 m", W["top"], color="#ffd54a"),
               fact("⅓ of the oxygen", W["third"], until=W["real"]), fact("~2 months to adapt", W["real"], color="#ffffff", until="Dropped"),
               fact("~2 min", W["mins"], color="#ff7a5a", size=0.07)), id="s7"),
    ]
else:
    W = dict(go="एवरेस्ट", bc="5,364", ice="पहले,", day="मीटर", lad="सीढ़ियों", camp3="कैंप", c2="6,400", bright="चमकदार", hot="गर्मी",
             wall="दीवार", c3="7,160", dz="8,000", death="डेथ", burn="ऑक्सीजन", mid="आधी", hrs="12", top="8,849", third="तिहाई",
             real="असली", mins="मिनट")
    SCENES = [
        dict(S("क्या होगा अगर आप माउंट एवरेस्ट एक मिनट में चढ़ जाएं? बेस कैंप ही 5,364 मीटर पर है, जहां समुद्र तट से आधी ऑक्सीजन है।",
               W3, CHIP("एवरेस्ट बेस कैंप, नेपाल"), alt("5,364 मीटर", W["bc"]), fact("आधी ऑक्सीजन", "आधी")), id="s1"),
        dict(S("पहले, खुंबू आइसफॉल। बर्फ की ये नदी रोज़ करीब एक मीटर खिसकती है, और इसकी दरारें आप सीढ़ियों से पार करते हैं।",
               W3, CHIP("खुंबू आइसफॉल"), alt("5,600 मीटर", W["ice"]), fact("~1 मीटर रोज़", "मीटर")), id="s2"),
        dict(S("फिर बर्फ की एक इतनी चमकदार घाटी, कि धूप हर दीवार से टकराकर लौटती है। 6,400 मीटर पर भी गर्मी लग सकती है।",
               W3, CHIP("वेस्टर्न कूम, कैंप 2"), alt("6,400 मीटर", W["c2"])), id="s3"),
        dict(S("फिर नीली बर्फ की एक विशाल दीवार। कैंप 3 इसी में खोदकर लगाए गए टेंटों की कतार है, 7,160 मीटर पर।",
               W3, CHIP("ल्होत्से फेस, कैंप 3"), alt("7,160 मीटर", W["c3"])), id="s4"),
        dict(S("8,000 मीटर पर आप डेथ ज़ोन में पहुंचते हैं। यहां आपका शरीर जितनी ऑक्सीजन ले पाता है, उससे तेज़ खर्च करता है।",
               W3, CHIP("साउथ कोल, कैंप 4"), alt("8,000 मीटर", W["dz"], color="#ff7a5a"), fact("डेथ ज़ोन", W["death"], color="#ff7a5a")), id="s5"),
        dict(S("चोटी की चढ़ाई आधी रात के आसपास शुरू होती है: एक पतली रिज पर 12 घंटे तक, बोतल वाली ऑक्सीजन के सहारे।",
               W3, CHIP("चोटी की चढ़ाई"), fact("12 घंटे तक", W["hrs"], y=0.17, size=0.06)), id="s6"),
        dict(S("8,849 मीटर। दुनिया की छत, एक तिहाई ऑक्सीजन के साथ। असली पर्वतारोही यहां की हवा की आदत डालने में दो महीने लगाते हैं। "
               "बिना उसके यहां उतार दिए जाएं, तो आपका दिमाग करीब दो मिनट ही ठीक से काम करेगा। ऐसे और 'क्या होगा अगर' के लिए फॉलो करें।",
               W3, CHIP("चोटी: 8,848.86 मीटर (2020 सर्वे)"), alt("8,849 मीटर", W["top"], color="#ffd54a"),
               fact("⅓ ऑक्सीजन", W["third"], until=W["real"]), fact("~2 महीने", W["real"], color="#ffffff", until="बिना"),
               fact("~2 मिनट", W["mins"], color="#ff7a5a", size=0.07)), id="s7"),
    ]

# ---------------------------------------------------------------- places: each scene is its own set, 20 km apart
X = {sid: k * 20000 for k, sid in enumerate(ORDER)}
TENT_COLS = ["#f2b01e", "#f06a2a", "#d8332f", "#2f6fd6", "#2e9d4c", "#f2b01e", "#f06a2a", "#f2c81f"]
INC = 38.0
TAN = math.tan(math.radians(INC))


def only(o, sid):
    """Show an object during one scene only."""
    k = ORDER.index(sid)
    o = dict(o)
    o["build"] = {"from": at(sid, 0, offset=-0.03), "to": at(sid, 0, offset=-0.02), "op": "drop", "height": 0}
    if k + 1 < len(ORDER):
        o["hide"] = {"at": at(ORDER[k + 1], 0, offset=-0.01), "dur": 0.01}
    return o


def tents(x0, y, spots, k0=0, s=1.0):
    return [{"type": "tent", "pos": [x0 + px, y, pz], "rot": rot, "s": s, "color": TENT_COLS[(k0 + i) % len(TENT_COLS)]}
            for i, (px, pz, rot) in enumerate(spots)]


def summit_h(d, h=120.0, r=170.0, k=1.2):
    return h * max(0.0, 1 - d / r) ** k


OBJ = []
# s1 base camp: tents on a levelled patch of moraine, prayer flags, the massif behind
x = X["s1"]
OBJ += [
    {"type": "massif", "pos": [x, 0, 0], "size": [1400, 1400], "n": 140, "amp": 3, "palette": "moraine", "snowline": 0.4,
     "flat": [[0, -15, 45, 0]], "seed": 11},
    {"type": "massif", "pos": [x, -60, -2300], "size": [6400, 3200], "n": 220, "palette": "snow", "snowline": 160, "amp": 30,
     "peaks": [[150, -250, 1180, 1000, 1.45], [-520, 650, 640, 620, 1.8], [850, 50, 980, 820, 1.6], [-1600, 350, 760, 640, 1.9],
               [1900, -200, 700, 700, 1.8]], "seed": 5},
    {"type": "box", "pos": [x, 0, -22], "w": 1.6, "h": 1.4, "d": 1.6, "color": "#cfc6b6"},
    {"type": "box", "pos": [x, 0, -22], "w": 0.12, "h": 6.5, "d": 0.12, "color": "#8a6a45"},
    {"type": "prayerflags", "points": [[x - 18, 0.5, -6], [x, 6.4, -22], [x + 18, 0.5, -9]]},
    {"type": "prayerflags", "points": [[x - 15, 0.5, -40], [x, 6.4, -22], [x + 16, 0.5, -38]]},
    {"type": "climber", "id": "c1", "pos": [x + 4.6, 0, 3], "rot": 195, "suit": "#f0642a", "pack": "#33476a"},
]
OBJ += tents(x, 0, [(-12, -4, 20), (-7, -9, -10), (8, -6, 30), (13, -12, 0), (-15, -16, 10), (4, -14, -20), (17, -24, 15),
                    (-9, -28, 0), (10, -32, 40), (-19, -34, 25), (2, -40, 5), (20, -42, -15)])

# s2 the icefall: a crevasse between two ice slabs, an aluminium ladder across it, seracs all around
x = X["s2"]
OBJ += [
    {"type": "box", "pos": [x, -40, 51.6], "w": 300, "h": 40, "d": 100, "color": "#cfe0ee"},
    {"type": "box", "pos": [x, -40, -51.6], "w": 300, "h": 40, "d": 100, "color": "#c6d9ea"},
    {"type": "box", "pos": [x, -42, 0], "w": 300, "h": 2, "d": 4, "color": "#06182b"},
    {"type": "seracs", "pos": [x, 0, 26], "size": [110, 46], "n": 70, "min": 1.5, "max": 9, "keep_clear": [[0, -18, 7], [0, -8, 7], [9, -21, 12]], "seed": 3},
    {"type": "seracs", "pos": [x, 0, -40], "size": [150, 70], "n": 90, "min": 2, "max": 12, "keep_clear": [[0, 30, 7], [0, 20, 7]], "seed": 4},
    {"type": "ladder", "pos": [x, 0.06, 2.3], "h": 4.6, "w": 0.6, "lean": 1.5708, "color": "#c9ced6"},
    {"type": "rope", "points": [[x - 0.55, 0.95, 4.5], [x - 0.55, 0.85, 0], [x - 0.55, 0.95, -4.5]], "color": "#e0453a"},
    {"type": "rope", "points": [[x + 0.55, 0.95, 4.5], [x + 0.55, 0.85, 0], [x + 0.55, 0.95, -4.5]], "color": "#2f6fd6"},
    {"type": "massif", "pos": [x, -80, -1700], "size": [6000, 2800], "n": 200, "palette": "snow", "snowline": 160, "amp": 30,
     "peaks": [[-300, -200, 900, 900, 1.6], [800, 200, 760, 700, 1.7], [-1600, 400, 700, 650, 1.8]], "seed": 6},
    {"type": "climber", "id": "c2", "suit": "#f0642a", "pack": "#33476a", "walk": 1.4, "axe": True, "ease": "linear",
     "path": [[x, 0.06, 7], [x, 0.12, 2.4], [x, 0.12, -2.4], [x, 0.06, -6]], "from": at("s2", 0.12), "to": at("s2", 1.0, offset=0.4)},
]

# s3 the Western Cwm: a broad snow valley between walls, Camp 2 ahead
x = X["s3"]
OBJ += [
    {"type": "massif", "pos": [x, 0, 0], "size": [2600, 4600], "n": 220, "palette": "snow", "snowline": -100, "amp": 8, "noise_scale": 0.006,
     "flat": [[0, 20, 60, 0], [0, -100, 60, 0], [0, -220, 60, 0], [30, -400, 60, 0]],
     "peaks": [[-580, -300, 700, 420, 1.25], [-620, -1150, 820, 460, 1.25], [-600, 450, 600, 380, 1.3],
               [600, -420, 800, 430, 1.25], [640, -1250, 950, 480, 1.25], [600, 420, 650, 400, 1.3], [0, -2100, 1150, 820, 1.35]], "seed": 7},
    {"type": "climber", "id": "c3", "suit": "#f0642a", "pack": "#33476a", "walk": 1.3, "axe": True, "ease": "linear",
     "path": [[x + 0.5, 0, 6], [x + 0.2, 0, -14]], "from": at("s3", 0), "to": at("s3", 1.0, offset=0.4)},
]
OBJ += tents(x, 0, [(22, -390, 10), (30, -400, -20), (40, -392, 5), (27, -414, 30), (38, -418, -5), (18, -405, 15)], k0=2, s=1.1)

# s4 the Lhotse Face: a 38-degree slope of blue ice, a fixed rope, Camp 3 on a ledge cut into it
x = X["s4"]
ledge_z = -62.0
ledge_y = TAN * -ledge_z - 1.2
OBJ += [
    {"type": "massif", "pos": [x, 0, 0], "size": [420, 640], "n": 200, "palette": "ice", "incline": INC, "amp": 0.25, "noise_scale": 0.04,
     "flat": [[9, ledge_z, 7, ledge_y]], "seed": 17},
    {"type": "massif", "pos": [x, -1300, 0], "size": [7000, 7000], "n": 160, "palette": "snow", "snowline": 60, "amp": 50,
     "peaks": [[-1600, 2000, 1500, 1000, 1.5], [1700, 2300, 1300, 950, 1.5], [2600, -300, 1200, 900, 1.6], [-2700, -800, 1400, 1000, 1.6]], "seed": 8},
    {"type": "rope", "points": [[x - 1.0, TAN * -z + 0.35, z] for z in (30, 15, 0, -15, -30, -45, ledge_z + 4)], "color": "#e0453a", "r": 0.035},
    {"type": "climber", "id": "c4", "suit": "#f0642a", "pack": "#33476a", "walk": 0.9, "pose": "climb", "ease": "linear",
     "path": [[x - 0.6, TAN * 3, -3], [x - 0.6, TAN * 12, -12]], "from": at("s4", 0), "to": at("s4", 1.0, offset=0.4)},
]
OBJ += tents(x, ledge_y, [(7, ledge_z, 90), (11.5, ledge_z - 0.5, 80)], k0=1)

# s5 the South Col: a rocky saddle, Camp 4, the summit pyramid above
x = X["s5"]
OBJ += [
    {"type": "massif", "pos": [x, 0, 0], "size": [900, 900], "n": 160, "palette": "rock", "snowline": 2, "snow_slope": 0.85, "amp": 4,
     "flat": [[0, 0, 45, 0]], "seed": 9},
    {"type": "massif", "pos": [x, -40, 0], "size": [3600, 3600], "n": 220, "palette": "snow", "snowline": 260, "amp": 20,
     "peaks": [[90, -950, 940, 720, 1.4], [-250, 1500, 690, 800, 1.5]], "seed": 19},
    {"type": "climber", "id": "c5", "pos": [x + 4.3, 0, 4], "rot": 159, "suit": "#f0642a", "pack": "#33476a", "oxygen": True},
]
OBJ += tents(x, 0, [(-8, -6, 20), (-3, -11, -10), (6, -8, 30), (11, -14, 0), (-12, -16, 15), (3, -20, -25)], k0=3)

# s6 the summit ridge at night: a knife-edge crest, a line of headlamps up it, a climber in front
x = X["s6"]
CREST_INC = 14.0
crest_y = lambda z: math.tan(math.radians(CREST_INC)) * -z  # noqa: E731
LAMP_Z = [-11, -20, -30, -41, -53, -67, -83, -101, -122, -146, -172]
OBJ += [
    {"type": "massif", "pos": [x, 0, 0], "size": [420, 1000], "n": 240, "palette": "snow", "snowline": -1000, "snow_slope": 0.2, "amp": 1,
     "crag": 0.6, "crest": {"x": 0, "base": 0, "incline": CREST_INC, "side": 1.05}, "seed": 10},
    {"type": "massif", "pos": [x, -500, -2600], "size": [7000, 2600], "n": 180, "palette": "snow", "amp": 40,
     "peaks": [[-900, 0, 1250, 1000, 1.5], [1300, 300, 1050, 900, 1.6]], "seed": 12},
    only({"type": "stars", "seed": 4, "count": 2600, "size": 1.3}, "s6"),
    {"type": "lamps", "points": [[x + (0.25 if i % 2 else -0.25), crest_y(z) + 1.75, z] for i, z in enumerate(LAMP_Z)], "size": 1.3},
    {"type": "climber", "id": "c6", "pos": [x, 0, 0], "rot": 180, "suit": "#f0642a", "pack": "#33476a", "oxygen": True, "lamp": True},
]

# s7 the summit: a snow pyramid above a sea of cloud at sunrise, prayer flags, the climber on top
x = X["s7"]
TOP = 119.6
fl = lambda a, d: [x + d * math.cos(math.radians(a)), summit_h(d) + 0.35, d * math.sin(math.radians(a))]  # noqa: E731
OBJ += [
    {"type": "massif", "pos": [x, 0, 0], "size": [1700, 1700], "n": 220, "palette": "snow", "snowline": -100, "amp": 1,
     "ridge_amt": 0.3, "warp": 0.3, "crag": 0.15, "peaks": [[0, 0, 120, 170, 1.2]], "flat": [[0, 0, 2.2, TOP]], "seed": 13},
    {"type": "massif", "pos": [x, 35, 0], "size": [9000, 9000], "n": 150, "palette": "cloud", "amp": 14, "noise_scale": 0.003,
     "glow": "#3a2a22", "seed": 14},
    {"type": "massif", "pos": [x, -120, 0], "size": [9000, 9000], "n": 160, "palette": "snow", "snowline": 120, "amp": 10,
     "peaks": [[-1500, -2600, 540, 900, 1.6], [2300, -2000, 500, 800, 1.7], [-2700, 1000, 420, 700, 1.7]], "seed": 15},
    {"type": "box", "pos": [x, TOP, 0], "w": 0.08, "h": 1.6, "d": 0.08, "color": "#8a6a45"},
    {"type": "prayerflags", "points": [fl(20, 5.0), [x, TOP + 1.55, 0], fl(140, 5.5)], "sag": 0.05, "wind": 1.6},
    {"type": "prayerflags", "points": [fl(250, 5.0), [x, TOP + 1.5, 0], fl(310, 4.8)], "sag": 0.05, "wind": 1.6},
    {"type": "climber", "id": "c7", "pos": [x + 0.7, TOP, 0.5], "rot": 20, "suit": "#f0642a", "pack": "#33476a", "oxygen": True,
     "pose": "climb"},
]

# ---------------------------------------------------------------- light and sky per scene
def env(sky_top, sky, sun, sun_color, sun_dir, fog, hdri="clear", hemi=0.35, ambient=0.14, exposure=1.0, envi=0.85):
    return {"sky_top": sky_top, "sky": sky, "fog": fog, "hemi": hemi, "ambient": ambient, "sun": sun, "sun_color": sun_color,
            "sun_dir": sun_dir, "cloud": "#ffffff", "ocean": "#1f4e6b", "exposure": exposure, "hdri": hdri, "bg": "dome",
            "env_intensity": envi}


DAY = env("#2f6fc4", "#c4dbef", 1.75, "#fff3e2", [-35, 55, 60], [900, 9000], hemi=0.26, ambient=0.1, exposure=0.9, envi=0.55)
CWM = env("#2a66bf", "#d2e3f2", 1.7, "#fff6ea", [-40, 60, 30], [1200, 11000], hemi=0.24, ambient=0.08, exposure=0.86, envi=0.5)
ICE = env("#245db6", "#bcd5ec", 1.8, "#fff2e0", [60, 45, 40], [1500, 12000], hemi=0.26, ambient=0.1, exposure=0.88, envi=0.55)
HIGH = env("#143a86", "#a9c6e6", 1.9, "#fff4e6", [-40, 50, 70], [1800, 14000], hemi=0.26, ambient=0.1, exposure=0.9, envi=0.55)
NIGHT = env("#03060f", "#16244a", 1.1, "#a9bde8", [40, 50, 30], [900, 7000], hdri="night", hemi=0.2, ambient=0.06, exposure=1.05, envi=0.3)
DAWN = env("#24468f", "#f6b78a", 1.8, "#ffcf9e", [90, 16, -40], [3000, 16000], hdri="sunset", hemi=0.26, exposure=0.92, envi=0.55)
SKY = {"s1": DAY, "s2": DAY, "s3": CWM, "s4": ICE, "s5": HIGH, "s6": NIGHT, "s7": DAWN}

# ---------------------------------------------------------------- camera
x1, x2, x3, x4, x5, x6, x7 = (X[s] for s in ORDER)
PLAN = {
    "s1": [(0, [x1 + 5.8, 1.9, 11], [x1 - 30, 70, -1200], [x1 + 4.4, 1.8, 8.2], [x1 - 20, 110, -1600], 55)],
    "s2": [(0, [x2 + 9, 3.6, 5], [x2, -0.8, 0.5], [x2 + 7.5, 3.0, 0], [x2, -0.8, -0.5], 50),
           (W["lad"], [x2 + 2.6, 1.7, 1.6], [x2, -7, -0.4], [x2 + 2.4, 1.6, 0.6], [x2, -7, -1.0], 50)],
    "s3": [(0, [x3 + 2.4, 1.7, 14], [x3 - 8, 30, -800], [x3 + 2.0, 1.7, 5], [x3 - 6, 45, -1200], 55)],
    "s4": [(0, [x4 + 6.5, TAN * 6 + 1.0, -6], [x4 - 1.5, TAN * 12 + 1.2, -12], [x4 + 5.5, TAN * 8.5 + 1.0, -8.5], [x4 - 1.5, TAN * 15 + 1.2, -15], 50),
           (W["camp3"], [x4 + 17, TAN * 74 + 2.5, -74], [x4 + 8, ledge_y + 0.5, ledge_z + 1], [x4 + 15, TAN * 71 + 2.2, -71], [x4 + 8, ledge_y + 0.5, ledge_z + 1], 50)],
    "s5": [(0, [x5 + 5.2, 1.3, 10], [x5 + 30, 240, -950], [x5 + 5.0, 1.4, 8.4], [x5 + 40, 290, -950], 55),
           (W["death"], [x5 + 5.2, 1.75, 1.6], [x5 + 4.35, 1.62, 4], [x5 + 5.0, 1.72, 2.0], [x5 + 4.35, 1.62, 4], 45)],
    "s6": [(0, [x6 + 0.8, 1.6, 9.5], [x6, crest_y(-30), -30], [x6 + 0.6, 1.5, 7.0], [x6, crest_y(-40), -40], 50)],
    "s7": [(0, [x7 + 15, TOP + 7, 24], [x7, TOP + 0.8, 0], [x7 - 16, TOP + 5.5, 23], [x7, TOP + 0.8, 0], 45),
           (W["real"], [x7 + 70, TOP + 30, 130], [x7 - 200, TOP - 20, -300], [x7 + 95, TOP + 45, 175], [x7 - 200, TOP - 20, -300], 50),
           (W["mins"], [x7 + 2.6, TOP + 1.9, 4.6], [x7 + 0.7, TOP + 1.6, 0.5], [x7 + 2.2, TOP + 1.85, 3.9], [x7 + 0.7, TOP + 1.6, 0.5], 45)],
}

CAMERA, ENVS = [], []
for k, sid in enumerate(ORDER):
    nxt = ORDER[k + 1] if k + 1 < len(ORDER) else None
    keys = shots(sid, PLAN[sid], nxt)
    if sid == "s4":   # the first shot follows the climber up the face, from the side (offsets turn with the climber)
        keys[0] = {"at": keys[0]["at"], "follow": "c4", "offset": [-5.5, 0.9, -1.5], "look_offset": [0, 1.0, 0.6], "fov": 50}
        keys[1] = {"at": keys[1]["at"], "follow": "c4", "offset": [-4.6, 0.9, -0.8], "look_offset": [0, 1.0, 0.6], "fov": 50}
    CAMERA += keys
    t1 = at(sid, 0)
    if ENVS:
        ENVS.append({**ENVS[-1], "at": at(sid, 0, offset=-0.012)})
    ENVS.append({**SKY[sid], "at": t1})
ENVS[0] = {**ENVS[0], "at": 0}
CAMERA[0] = {**CAMERA[0], "at": 0}

TAGS = [
    TAG("Everest" if not HINDI else "एवरेस्ट", pos=[x1 + 150, 1140, -2550], show=[{"from": at("s1", word=W["go"]), "to": at("s1", 1.0)}]),
    TAG("Aluminium ladder" if not HINDI else "एल्युमिनियम सीढ़ी", pos=[x2, 0.4, -1.2], show=[{"from": at("s2", word=W["lad"]), "to": at("s2", 1.0)}]),
    TAG("Camp 2" if not HINDI else "कैंप 2", pos=[x3 + 30, 4, -405], show=[{"from": at("s3", 0.3), "to": at("s3", 1.0)}]),
    TAG("Camp 3" if not HINDI else "कैंप 3", pos=[x4 + 9, ledge_y + 3, ledge_z], show=[{"from": at("s4", word=W["c3"]), "to": at("s4", 1.0)}]),
    TAG("Summit" if not HINDI else "चोटी", pos=[x5 + 90, 930, -950], show=[{"from": at("s5", 0.05), "to": at("s5", word=W["death"])}]),
    TAG("Fixed rope" if not HINDI else "रस्सी", pos=[x4 - 1, TAN * 22 + 1, -22], show=[{"from": at("s4", 0.1), "to": at("s4", word=W["camp3"])}]),
]

WORLD = {
    "style": "overcast", "terrain": False, "far": 9000, "shadows": True,
    "style_overrides": {"hemiSky": "#b7cdf2", "hemiGround": "#7d8590"},
    "look": {**LOOK, "post": {"bloom": {"strength": 0.25, "threshold": 0.97}}},
    "env": ENVS,
    "objects": OBJ + TAGS,
    "camera": CAMERA,
}

BASE = {
    "language": "hi" if HINDI else "en", "voice": "hf_alpha" if HINDI else "bm_george", "speed": 1.1 if HINDI else 1.06,
    "aspect": "9:16", "fps": 30, "made_for_kids": False, "footage": "off", "transition": "none",
    "music": {"mood": "epic", "volume": 0.09},
    "captions": CAPTIONS,
    "overlay": {"progress_bar": False} if HINDI else {"handle": "@Hypercurious-n9o", "progress_bar": False},
    "sound": {**SOUND, "first": "riser", "first_gain": 0.3,
              "hits": [{"at": at("s1", word=W["bc"]), "kind": "hit", "gain": 0.4},
                       {"at": at("s3", word=W["c2"]), "kind": "hit", "gain": 0.35},
                       {"at": at("s4", word=W["c3"]), "kind": "hit", "gain": 0.35},
                       {"at": at("s5", word=W["death"]), "kind": "boom", "gain": 0.55},
                       {"at": at("s7", word=W["top"]), "kind": "boom", "gain": 0.5},
                       {"at": at("s7", word=W["mins"]), "kind": "hit", "gain": 0.45}]},
    "world3d": WORLD,
}

if __name__ == "__main__":
    if HINDI:
        import json
        build(HERE, [("ch01_hi", "एवरेस्ट", SCENES)], BASE, "क्या होगा अगर आप एक मिनट में एवरेस्ट चढ़ जाएं?", seed=1205)
        json.load(open(os.path.join(HERE, "ch01_hi.json")))
    else:
        build(HERE, [("ch01", "Everest in one minute", SCENES)], BASE, "What if you climbed Everest in one minute?", seed=1205)
