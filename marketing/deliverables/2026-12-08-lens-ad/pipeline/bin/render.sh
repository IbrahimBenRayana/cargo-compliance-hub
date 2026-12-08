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
[[ -n "$KEEP_PICTURE" && -f "$R/lens-picture.mp4" ]] || (cd "$ROOT/composition" && "$HF" render -q delivery -f 60 --video-frame-format png --crf 14 -o "$R/lens-picture.mp4")
[[ -n "$KEEP_PICTURE" && -f "$R/lens-square-picture.mp4" ]] || (cd "$SQ" && "$HF" render -q delivery -f 60 --video-frame-format png --crf 14 -o "$R/lens-square-picture.mp4")
cd "$PROMO"
for mix in "" "-novo"; do
  [[ -z "$mix" ]] && node audio/mix.mjs lens $VOICE || node audio/mix.mjs lens $VOICE --no-vo
  for shape in "" "-square"; do
    ffmpeg -y -loglevel error -i "$R/lens$shape-picture.mp4" -i .work/audio/lens$mix.wav -map 0:v -map 1:a -c:v libx264 -preset slow -crf 16 -pix_fmt yuv420p -profile:v high -c:a aac -b:a 256k -shortest -movflags +faststart "$R/lens$shape$mix.mp4"
  done
done
ls -la "$R"
