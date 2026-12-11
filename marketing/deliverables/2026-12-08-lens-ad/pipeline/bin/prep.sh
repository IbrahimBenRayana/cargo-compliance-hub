#!/usr/bin/env zsh
# bin/prep.sh — cut the composition's media from the sources:
#   screen recordings (promo pipeline .work/shots/<id>/clip.mp4)  → composition/assets/clips/<name>.mp4, cropped to one panel
#   Higgsfield footage (.work/footage/<name>.mp4, 24/25 fps)      → composition/assets/footage/<name>.mp4, 60 fps, retimed
set -e
ROOT="${0:A:h:h}"; PROMO="${ROOT:h:h}/2026-11-17-promo-videos/pipeline"
S="$PROMO/.work/shots"; F="$ROOT/.work/footage"; A="$ROOT/composition/assets"
mkdir -p "$A/clips" "$A/footage" "$A/fonts" "$A/vendor"
OLD="${ROOT:h:h}/2026-11-23-tiktok-ad/pipeline/composition/assets"
cp "$OLD/fonts/inter.woff2" "$A/fonts/"; cp "$OLD/vendor/gsap.min.js" "$A/vendor/"

# name  shot  start  dur  crop(w:h:x:y in source pixels)  output width
panel() { ffmpeg -y -loglevel error -ss $3 -t $4 -i "$S/$2/clip.mp4" -vf "crop=$5,scale=$6:-2:flags=lanczos,tpad=stop_mode=clone:stop_duration=3" -r 60 -c:v libx264 -crf 14 -preset slow -pix_fmt yuv420p -an "$A/clips/$1.mp4"; }
# one frame held as a clip
still() { ffmpeg -y -loglevel error -ss $3 -i "$S/$2/clip.mp4" -frames:v 1 -vf "crop=$5,scale=$6:-2:flags=lanczos" -update 1 "$A/clips/$1.png" && ffmpeg -y -loglevel error -loop 1 -t $4 -i "$A/clips/$1.png" -r 60 -c:v libx264 -crf 14 -preset slow -pix_fmt yuv420p -an "$A/clips/$1.mp4" && rm "$A/clips/$1.png"; }
panel inbox  m-dashboard 1.2  6.1 1440:1400:0:90      1400
panel isf    isf         1.3  2.2 1810:1500:2030:170  1400   # the template is picked; ends before the list reloads
still isfb   isf         9.9  5.0 1532:1270:740:190   1400   # the draft it opens, parties already filled in
panel check  validate    1.6  4.2 1340:1060:800:1040  1340
panel review ai          12.5 4.0 1156:1140:2684:700  1156
panel htsq   hts         2.1  4.0 1260:424:1448:1308  1260
panel hts    hts         3.2  4.0 1260:424:1448:2503  1260
panel entry  entry       1.0  5.4 1700:1300:745:380   1400
panel team   team        0.4  4.6 1600:800:745:780    1400
panel audit  audit       0.4  4.0 1500:800:1520:380   1400
panel api    api         0.4  4.2 1700:640:760:1340   1400

# footage: interpolate to 60 fps; $2 = slow-down factor (1 = as shot)
foot() { ffmpeg -y -loglevel error -i "$F/$1.mp4" -vf "setpts=$2*PTS,minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,eq=contrast=1.04:saturation=0.94,noise=alls=5:allf=t" -c:v libx264 -crf 13 -preset slow -pix_fmt yuv420p -an "$A/footage/$1.mp4"; }
[[ -n "$PANELS_ONLY" ]] || { foot hero 1.0; foot truck 1.4; foot harbour 1.36; }
# last frames, blurred: what the footage racks to when focus moves to the product
for n in hero truck; do ffmpeg -y -loglevel error -sseof -0.05 -i "$A/footage/$n.mp4" -frames:v 1 -vf "gblur=sigma=34" -update 1 "$A/footage/$n-blur.jpg"; done
for f in "$A"/clips/*.mp4 "$A"/footage/*.mp4; do echo "${f:t} $(ffprobe -v 0 -show_entries stream=width,height,duration -of csv=p=0 "$f")"; done
