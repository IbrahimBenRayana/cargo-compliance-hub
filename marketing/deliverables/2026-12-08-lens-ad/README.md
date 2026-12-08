# MyCargoLens "Through the lens" ad (2026-12-08)

A 53.5 s ad at 60 fps in two shapes, for TikTok and LinkedIn. Three photoreal shots of a container
ship, a port truck and a harbour (generated with Higgsfield) carry the opening, the after-entry
beat and the ending; everything the viewer reads as the product is the real app, recorded from a
local build with fictional data and set on glass panels. The logo's gold focus brackets hand each
beat to the next. Nothing here is published: the founder approves before it goes out.

| File (in `final/`, not in git) | Shape | Sound |
|---|---|---|
| `mycargolens-lens-1080x1920.mp4` | 9:16, TikTok | voiceover + music |
| `mycargolens-lens-1080x1920-music-only.mp4` | 9:16 | music only |
| `mycargolens-lens-1080x1080.mp4` | 1:1, LinkedIn | voiceover + music |
| `mycargolens-lens-1080x1080-music-only.mp4` | 1:1 | music only |

## Script as built

| Time | Picture | On screen | Voice |
|---|---|---|---|
| 0.0-4.7 | Dawn aerial of a container ship; an HTS code that loses one digit; the brackets lock on one container | 6,000 miles of ocean. One wrong digit. | Six thousand miles of ocean. One wrong digit. |
| 4.7-8.9 | The footage goes out of focus, the brackets close into the logo mark | MyCargoLens. Customs, in focus. | MyCargoLens. Customs, in focus. |
| 8.9-12.3 | Today screen, action items; brackets on the most urgent row | What needs you first is already on top. | What needs you first is already on top. |
| 12.3-17.6 | Shipments list, the saved-templates menu, a new draft; brackets on its ISF cutoff; a drawn countdown | Start from a template. The deadline clock is already running. | Start your ISF from a template. Its deadline clock is already running. |
| 17.6-26.9 | Three screens in turn: the rule check failing on an HTS code, the AI pre-flight review (its "worth a second look" and UFLPA sections), the HTS suggestions panel | One wrong digit? Flagged before you send. Rule check / AI review / HTS suggestions, with the reasoning | One wrong digit? Flagged before you send. An AI review reads the whole filing, and HTS suggestions show their reasoning. |
| 26.9-31.3 | An accepted entry | The accepted ISF starts your entry. | The accepted ISF becomes the start of your entry. |
| 31.3-41.6 | A truck takes the container out of the port; drawn deadline bars and three flags | Cleared isn't finished. Liquidation, day 96 of 314. PSC window, day 96 of 300. UFLPA possible exposure. PGA may apply. ADD/CVD may apply. | Cleared isn't finished. Liquidation and PSC deadlines stay in view, with UFLPA, PGA, and ADD/CVD flags. |
| 41.6-47.3 | Three screens: team members and roles, the audit log, API keys | One place for the whole team. Roles / Audit trail / API and webhooks | Roles, an audit trail, API and webhooks, for the whole team. |
| 47.3-53.5 | The ship enters harbour in daylight; the brackets close on it and become the mark; the button presses | MyCargoLens. Catch it before CBP does. Book a demo. mycargolens.com/book-a-demo | MyCargoLens. Catch it before CBP does. Book a demo. |

Copy rules applied: no certification or connection claim, no CBP response timing, no promise about
penalties, no price, no customers or numbers, flags worded "possible" and "may apply", HTS only as
suggestions with the reasoning, PSC at 300 days, CTA "Book a demo".

## What is real and what is drawn

- Real app, fictional data: every glass panel. Recorded by the promo pipeline's capture
  (`../2026-11-17-promo-videos/pipeline`, shots `m-dashboard`, `isf`, `validate`, `ai`, `entry`,
  `team`, `audit`, `api`) and cropped to one panel each by `pipeline/bin/prep.sh`.
- Generated footage: the ship, the truck and the harbour (Higgsfield; no text, logos or faces in
  the prompts). The brand guide says "no stock photos"; this footage is used at the founder's
  request for this ad.
- Drawn: the HTS code in the hook, the countdown, the liquidation and PSC bars and the three flags.
  They stand for the product's deadline and flag views; they are not screenshots.

## Re-render

| Step | Command |
|---|---|
| Media | `pipeline/bin/prep.sh` cuts the panels from the promo pipeline's `.work/shots/` and converts the footage in `pipeline/.work/footage/{hero,truck,harbour}.mp4` to 60 fps (truck slowed 1.4x, harbour 1.3x). Output: `pipeline/composition/assets/{clips,footage}/` (not in git). `PANELS_ONLY=1` skips the footage |
| Picture and sound, both shapes | `pipeline/bin/render.sh` (`KEEP_PICTURE=1` redoes only the sound). Output: `pipeline/.work/renders/` |
| Look at single moments | in `pipeline/composition`: `hyperframes snapshot --at 3.9,11.2,25.8 --no-end -o ../.work/snap .` |
| Voice | ids `l01`-`l10` in the promo pipeline's `audio/vo_lines.json`; ElevenLabs "Blain" (voice id `jHprmvvyQreWpRuutdmV`, model `eleven_v4`), one clip per line, in `.work/vo/el_blain/` there. The name is written "My Cargo Lens" and ADD/CVD "A-D-D C-V-D" in the generated text |
| Sound timing | the `lens` scene in the promo pipeline's `composition/timeline.mjs` (voice starts and effects) |
| Text scan | `../2026-11-17-promo-videos/pipeline/review/check.sh <video>` must print 0 hits |

The film is one file, `pipeline/composition/index.html`: HTML panels with CSS 3D transforms and
type, on one paused GSAP timeline. Beat times are the `T` object in its script; keep them in step
with the voice times. The square version is the same file with `data-height="1080"`.

The footage is not in git. Higgsfield jobs, in the founder's workspace: hero
`62babf2c-48f9-4233-8b5e-12549445a937` (seedance 2.5, 1080p), truck
`a30cf4c3-b110-422c-9233-bf35a464f48a` and harbour `5420b105-ab24-4658-b44c-e679cf48ff65`
(magi 2, 1080p). 132 of 160 credits used.

## Licences

GSAP 3.15 (standard no-charge licence), Hyperframes 0.9.56 (Apache-2.0), Inter (SIL OFL 1.1), music
"Digital Technology" by AtlasAudio (Pixabay Content Licence). ElevenLabs voice and effects and the
Higgsfield footage were generated on the founder's paid plans: check that each plan's
commercial-use terms cover paid ads before publishing.
