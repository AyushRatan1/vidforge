# Hypercurious daily Short: runbook

This is the whole process for one day's Hypercurious YouTube Short plus its X post, written so a fresh session can do it
alone. Read all of it before starting. The topic log and backlog are in `docs/hypercurious_topics.md`.

## Ground rules (never break these)

- Channel: **Hypercurious** only. YouTube channel `UCgF5wtdxePQtrN_cohEmQrw`, Studio with `?authuser=1`, handle
  `@Hypercurious-n9o`. The second channel `UCcovk1hSnuAvAQb6sjEqBwQ` (`?authuser=2`) is now "Riya in Berlin": never
  post anything there.
- X: post only from **Hypercurious @Hypercurioryo**, never from the personal account @AyushRatan6. Never write
  "@Hypercurious-n9o" (or any @handle) in X post text.
- Chrome: use only the browser with deviceId `e97bee41-3546-4700-a036-5069ea5cf266` ("Browser 1"). Never use
  `dc2f028f-63d2-419a-aa96-19e37366fa59` (work browser). Never use the work profile or ayush@onfinance.in.
- Never type passwords, keys, tokens or verification codes. If a site asks for a sign-in, stop and report it.
- No em dashes anywhere (script, captions, title, description, X text). Use commas, colons, periods, parentheses.
- Never re-upload a near-duplicate of an earlier Short. Check `docs/hypercurious_topics.md` first.
- Never delete anything on YouTube or X. Don't accept new terms or change account settings.
- Every number in the script must come from a source you read today. If a fact can't be verified, cut it.
- Shorts must open on a bright, clear frame (a dark or body-horror opening got a Short suppressed).

## The format that works

The series is called **Building Secrets**. Each Short is one episode, numbered in `docs/hypercurious_topics.md`
("Next episode"). "Why does this building / structure do X?" explained by building it in 3D: realistic-ish 3D, fast
cuts, one bold word of caption at a time on a dark pill, a few big number labels. 7 scenes, 125 to 145 words, total
under 58 s.

- s1: the hook question, 5 to 8 words. The very first frame is the payoff already happening (the car melting, the
  tower swaying), bright, with the camera already moving: no slow establishing shot. On screen for the whole of s1:
  `CHIP("Building Secrets #N")` at the top and the full hook question as a BIG label (size about 0.05, y 0.2).
  Over the last few Shorts 36 to 46% of viewers swiped away; the goal is under 30%.
- s2: name it, where it is, one size number; the structure builds up floor by floor.
- s3 to s5: the mechanism, shown, not told (cutaways, morphs, glowing lines, flows, forces).
- s6: the payoff number or the fix.
- s7: a one-line kicker, then the next episode by name, for example "Tomorrow: why doesn't the Leaning Tower of Pisa
  fall? Follow so you don't miss it." Show it as a BIG label ("Tomorrow: Leaning Tower of Pisa"). The next episode
  is the backlog item after today's, and tomorrow's run must make exactly that one (it stays first in the backlog).
  Never end on a plain "Follow for more."

Templates to copy: `longform/walkie_short/build.py` (street-level story, props) and `longform/shanghai_short/build.py`
(morphing structure, airflow), `longform/taipei_short/build.py` (cutaway, damper).

## 1. Set up the workspace (fresh session)

```bash
cd /home/claude
[ -d vidforge ] || git clone https://github.com/AyushRatan1/vidforge.git   # if this fails, attach the repo AyushRatan1/vidforge (add_repo) and retry
cd vidforge && git fetch origin shorts-3d && git checkout shorts-3d && git pull --ff-only origin shorts-3d
pip install -r requirements.txt --break-system-packages -q
python3 -m playwright install chromium
python3 run.py setup          # downloads the Kokoro voice models into models/
mkdir -p /home/claude/work/desc /home/claude/work/x
```

Check: `python3 -c "import kokoro_onnx, playwright"` works, and `node --check engine/world3d_runtime/world.js` passes.

## 2. Pick today's topic, and look at how the last Shorts did

Open `docs/hypercurious_topics.md`. Take the first backlog item (it was teased at the end of yesterday's Short, so
don't skip it unless it truly can't be made). The second backlog item becomes tomorrow's tease. Skip anything grim,
political, or about a disaster with deaths.

Once Chrome is connected (step 8.1), before uploading, open Studio analytics for the last 3 Shorts
(`https://studio.youtube.com/video/<id>/analytics/tab-overview/period-default?authuser=1`, read the page text) and add
views, "Stayed to watch" % and subscribers gained to their lines in the done list. Also read the comments on those
Shorts (`https://www.youtube.com/shorts/<id>`, open comments): if viewers suggest a building that fits the series and
can be verified, add it to the backlog at position 3 and say in its line who asked ("viewer request"). If a Posts poll
from last Sunday has a winner, move the winner to backlog position 2.

## 3. Research (about 3 to 5 searches)

Verify every fact you will say: heights, dates, numbers, what happened. Prefer the architect or owner, engineering
press (ENR, Architectural Record, ICE, CTBUH), universities, major news. Write the source list into the build.py
docstring and the YouTube description.

## 4. Script and scenes

Copy the closest template to `longform/<slug>_short/build.py`. Write SCENES (7), objects, keys, cameras (PLAN), BIG labels,
CHIPs, sound hits. Captions block stays as in the templates. Title: the hook question.

New 3D pieces go in `engine/world3d_runtime/world.js` as `KIT.<name> = (o) => {...}`, inserted just before the line
`// ---------------- subduction:`, and each new name is added to the kit whitelist in `engine/world3d.py` (the list
containing "walkietalkie"). Run `node --check engine/world3d_runtime/world.js`.

Useful kit facts:
- Keys are `[{at, v}]` lists; `keyed(list, "v", default)` in JS. `at(sid, frac)` or `at(sid, word="x")` in Python
  (word = first token containing it).
- `POST.push((t, cp) => ...)` gives the camera position for camera-facing ribbons.
- Camera near plane is 0.5 m: keep cameras at least 1 m from what they film (use a narrow fov for tiny things).
- Portrait 9:16: horizontal half-FOV is only about 14 to 16 degrees. Keep the subject within about 8 degrees of where the camera looks.
- Additive glows pile up into white: keep per-ribbon brightness low (0.15 to 0.35) and fade them near where they meet.
- Don't put cameras inside other objects (check the coordinates of nearby buildings).

## 5. Voice and stills

```bash
python3 longform/<slug>_short/build.py
OUT=/home/claude/work/<slug>/out; mkdir -p $OUT
python3 tools/vf.py prep longform/<slug>_short/ch01.json $OUT        # prints scene starts and total; must be < 58 s
python3 tools/vf.py stills longform/<slug>_short/ch01.json $OUT 1.5 6 10 ...   # 10 to 15 times, OUT/pXXX.XX.jpg
```

Put the stills on one contact sheet (PIL) and look at it with Read. Fix and re-run stills until every shot reads
clearly: subject in frame, no white-out, nothing blocking the camera, labels readable. Two or three rounds is normal.

## 6. Render (about 15 to 20 minutes)

```bash
bash tools/render.sh longform/<slug>_short/ch01.json $OUT    # run in the background
# poll: grep -q RENDERDONE $OUT/compose.log ; the video is $OUT/final.mp4
```

Then pull 12 frames with ffmpeg (`-ss T -i final.mp4 -frames:v 1`), check them on a contact sheet, check
`ffprobe` duration (< 60 s) and `-af volumedetect` (mean about -14 dB, max below 0).

Commit and push the build and kit changes: `git add ... && git commit && git push origin shorts-3d`.

## 7. Put the video on the media branch

```bash
DATE=$(TZ=Asia/Kolkata date +%F); NAME=<slug>.mp4
git fetch -q --depth=1 --filter=blob:none origin media:refs/remotes/origin/media
export GIT_INDEX_FILE=/tmp/media.idx; rm -f $GIT_INDEX_FILE; git read-tree origin/media
B=$(git hash-object -w $OUT/final.mp4); git update-index --add --cacheinfo 100644,$B,shorts/$DATE/$NAME
C=$(git commit-tree $(git write-tree) -p origin/media -m "$NAME"); git push -q origin $C:refs/heads/media; unset GIT_INDEX_FILE
curl -sI https://raw.githubusercontent.com/AyushRatan1/vidforge/media/shorts/$DATE/$NAME | grep -i content-length
```

Also make the X copy (X uploads must be at most 3.8 MB):

```bash
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 $OUT/final.mp4); BR=$(python3 -c "print(int(3.45*8*1024*1024/$D/1000)-96)")
cd /home/claude/work/x
ffmpeg -y -i $OUT/final.mp4 -vf scale=720:1280 -c:v libx264 -preset veryfast -b:v ${BR}k -pass 1 -an -f mp4 /dev/null
ffmpeg -y -i $OUT/final.mp4 -vf scale=720:1280 -c:v libx264 -preset veryfast -b:v ${BR}k -pass 2 -c:a aac -b:a 96k -movflags +faststart <slug>.mp4
```

The X copy must sit under /home/claude (the browser upload refuses /tmp).

## 8. Publish on YouTube (Claude in Chrome)

1. `list_connected_browsers`, then `select_browser` with `e97bee41-3546-4700-a036-5069ea5cf266`. If that browser is not
   connected, stop here and report (the video is on the media branch, ready).
2. `tabs_context_mcp {createIfEmpty: true}`, then navigate to
   `https://studio.youtube.com/channel/UCgF5wtdxePQtrN_cohEmQrw/videos/upload?d=ud&authuser=1`.
   Check the channel name on the page is "Hypercurious".
3. Download the video into the page without blocking (a 35 MB fetch inside one JS call can time out, and a cut-off file
   ends in "Processing abandoned"): in one call run
   `window.__vf = null; fetch(URL).then(r => r.blob()).then(b => { window.__vf = b })` and return at once. Then poll
   `window.__vf && window.__vf.size` in short calls (each under 30 s) until it equals the file's size from `curl -sI`.
   Only then wrap it in `new File([window.__vf], NAME, {type: "video/mp4"})`, set it on
   `ytcp-uploads-file-picker input[type=file]` via `DataTransfer` and dispatch `change`.
   If the dialog later says "Processing abandoned", close the dialog, reload the upload page and do this step again
   (the broken draft stays in Content; mention it in the report, don't delete it).
4. Set title and description with focus + `document.execCommand("selectAll")` + `execCommand("insertText")` on
   `#title-textarea #textbox` and `#description-textarea #textbox`. Title: `<hook question> #shorts`.
   Read both boxes back: if either is not what you set (the call returns 0 when the page has no focus), click into the
   box with the computer tool and retry before going on. Never press cmd+a outside a text box.
   Hide any `ytcp-social-suggestions-dropdown`. Click `tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]`.
5. Click `#next-button` three times (pause about 1.8 s each), click `tp-yt-paper-radio-button[name="PUBLIC"]`.
6. Poll for "Checks complete" in separate JS calls, each under 40 s (a single long call times out).
   If the checks report a copyright or other issue, do not publish: switch to Private, save, and report.
7. Click `#done-button`; read the share dialog for the `youtube.com/shorts/...` link.

Description format: the hook line, then "Building Secrets #N", then 2 to 3 short paragraphs explaining it in plain words, a "Sources:" line, a note that
the 3D model is stylised, then `A new curiosity every day. Follow @Hypercurious-n9o` and 4 to 5 hashtags starting with
`#shorts`.

### 8b. Related video, comment, poll

1. Related video: open `https://studio.youtube.com/video/<new id>/edit?authuser=1`, `find` the "Related video" button,
   click it and pick the previous Building Secrets episode, then click Save. If a "One-time verification needed"
   dialog appears instead, click its Cancel button and skip this (the channel owner has to verify the channel first;
   say so in the report). Don't start the verification.
2. Comment: open `https://www.youtube.com/shorts/<new id>`, click "View comments", check the comment box's avatar
   (`ytd-commentbox img` or `ytd-comment-simplebox-renderer img`) has alt "Hypercurious" (otherwise stop: wrong
   account), click "Add a comment...", type `Which building should we explain next? Tell us below.`, click the
   Comment button once. Then open the comment's three-dot menu and click Pin. If a "Get advanced features" dialog
   appears, click Cancel (the comment stays, unpinned).
3. Sundays (IST) only: on the channel's Posts tab (`https://www.youtube.com/@Hypercurious-n9o/posts`) create a poll
   "Which building should we explain next week?" with backlog items 2 to 5 as the options (short names). If posting
   or polls aren't available, skip it and say so.

## 9. Post on X

1. Navigate to `https://x.com/compose/post`. Read `[aria-label="Account menu"]` innerText. It must contain
   `@Hypercurioryo`. If it shows @AyushRatan6: click the account menu (bottom left, about (200, 768)), then the
   "Hypercurious" row (about (220, 570)), wait about 7 s, and check again.
2. `find` the hidden file input inside the Create post dialog (the first `file-input` ref, listed right after the dialog
   group and its "Post text" box), `file_upload` the X copy with origin `https://x.com`.
3. Focus `[role="dialog"] [data-testid="tweetTextarea_0"]` with JS and check it is focused, then type the post with the
   computer `type` action. The post is the hook question plus 2 short paragraphs, at most 280 characters (the ring
   counter shows what's left), no @handles, no em dashes.
4. Re-check the account menu, then click `[role="dialog"] [data-testid="tweetButton"]` with JS. Click it once only.
5. X can switch back to @AyushRatan6 in the background (another X tab in the same Chrome does this), and the page keeps
   showing the old account until it reloads. So right before the reply: reload the status page, wait, and read the
   account menu again; switch to Hypercurious if needed and reload once more. After posting, check the new reply's author
   (`[data-testid="User-Name"]` in its article) is @Hypercurioryo; if it isn't, stop and report it, don't delete anything.
   Open `https://x.com/Hypercurioryo`, take the newest post's status URL, open it, focus `[data-testid="tweetTextarea_0"]`,
   type `Full Short on YouTube:\n<youtube link>\n\nSources: <2 or 3 short source names>` and click
   `[data-testid="tweetButtonInline"]`. If the JS call errors after the click, check the thread before trying again.
6. Close the tabs you opened.

## 10. Log it and report

Add a line to the done list in `docs/hypercurious_topics.md` (date, title, YouTube link, X link), remove the topic
from the backlog, commit and push to shorts-3d. Then send the user a short message: the title, the YouTube link, the X
link, and anything that went wrong or was skipped.

If any step fails in a way you can't fix (browser not connected, sign-in wall, render broken), finish what you can,
leave everything ready (video on the media branch, description file, X copy), and report exactly what is left.
