#!/usr/bin/env zsh
# bin/render.sh [voice]  — the "Through the lens" ad, both shapes: picture (this folder) + sound (the promo pipeline's mixer) → .work/renders/
#   lens.mp4 / lens-novo.mp4               1080x1920 (TikTok)
#   lens-square.mp4 / lens-square-novo.mp4 1080x1080 (LinkedIn): the same composition with data-height="1080"
# Tools, voice clips and music live in ../../2026-11-17-promo-videos/pipeline (see its README). Run bin/prep.sh first.
# KEEP_PICTURE=1 reuses the rendered pictures and only redoes the sound.
set -e
ROOT="${0:A:h:h}"; PROMO="${ROOT:h:h}/2026-11-17-promo-videos/pipeline"; VOICE=${1:-el_blain}
R="$ROOT/.work/renders"; mkdir -p "$R"
HF="$PROMO/node_modules/.bin/hyperframes"
SQ="$ROOT/.work/composition-square"; rm -rf "$SQ"; mkdir -p "$SQ"
sed 's/data-height="1920"/data-height="1080"/' "$ROOT/composition/index.html" > "$SQ/index.html"
cp "$ROOT/composition/hyperframes.json" "$ROOT/composition/meta.json" "$SQ/"; cp -Rc "$ROOT/composition/assets" "$SQ/assets"   # APFS clones: the renderer does not follow a symlink
# Motion blur: every frame is rendered 4 times across its 1/60 s (240 fps) and the four are averaged, so fast moves smear along
# their path the way a camera shutter does; still type and the 60 fps footage are unchanged. SUB=1 renders plain 60 fps (4x faster).
SUB=${SUB:-4}
picture() {   # $1 = composition folder, $2 = output
  [[ -n "$KEEP_PICTURE" && -f "$2" ]] && return 0
  if (( SUB == 1 )); then (cd "$1" && "$HF" render -q delivery -f 60 --video-frame-format png --crf 14 -o "$2"); return; fi
  (cd "$1" && "$HF" render -q delivery -f $((60 * SUB)) --video-frame-format png --crf 12 -o "${2%.mp4}-sub.mp4")
  ffmpeg -y -loglevel error -i "${2%.mp4}-sub.mp4" -vf "tmix=frames=$SUB,select='not(mod(n+1\,$SUB))',setpts=N/60/TB" -r 60 -c:v libx264 -preset slow -crf 12 -pix_fmt yuv420p -an "$2"
  rm -f "${2%.mp4}-sub.mp4"
}
picture "$ROOT/composition" "$R/lens-picture.mp4"
picture "$SQ" "$R/lens-square-picture.mp4"
cd "$PROMO"
for mix in "" "-novo"; do
  [[ -z "$mix" ]] && node audio/mix.mjs lens $VOICE || node audio/mix.mjs lens $VOICE --no-vo
  for shape in "" "-square"; do
    ffmpeg -y -loglevel error -i "$R/lens$shape-picture.mp4" -i .work/audio/lens$mix.wav -map 0:v -map 1:a -c:v libx264 -preset slow -crf 16 -pix_fmt yuv420p -profile:v high -c:a aac -b:a 256k -shortest -movflags +faststart "$R/lens$shape$mix.mp4"
  done
done
ls -la "$R"
