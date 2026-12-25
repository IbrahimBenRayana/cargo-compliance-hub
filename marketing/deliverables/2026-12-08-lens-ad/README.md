# MyCargoLens "Through the lens" ad (2026-12-08)

A 62 s ad at 60 fps in two shapes, for TikTok and LinkedIn. Three photoreal shots of a container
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
| 0.0-4.7 | Dawn aerial of a container ship; the brackets frame the whole ship and follow it, then move to an HTS code that loses one digit | 6,000 miles of ocean. One wrong digit. | Six thousand miles of ocean. One wrong digit. |
| 4.7-11.7 | The footage goes out of focus, the brackets close into the logo mark; who it is for | MyCargoLens. Customs, in focus. Customs filing software for importers, brokers and forwarders. | This is MyCargoLens: customs filing software for importers, brokers, and forwarders. |
| 11.7-16.6 | The Today screen arrives | File ISF and entries with CBP. All in one place. | File your ISF and entries with CBP, all in one place. |
| 16.6-20.0 | Today screen, action items; corners on the most urgent row | What needs you first is already on top. | What needs you first is already on top. |
| 20.0-25.3 | Shipments list, a template picked from the saved-templates menu, then the draft it opens with the parties filled in (corners on the menu, then the importer); a drawn countdown under the screen | Start from a template. The deadline clock is already running. | Start your ISF from a template. Its deadline clock is already running. |
| 25.3-35.2 | The rule check failing on an HTS code; the AI pre-flight review; then the HTS suggestions popup as two panels, the description asked and the suggested code with its tariff path and reason | One wrong digit? Flagged before you send. Rule check / AI review / HTS suggestions, with the reasoning | One wrong digit? Flagged before you send. An AI review reads the whole filing, and HTS suggestions show their reasoning. |
| 35.2-39.6 | An accepted entry | The accepted ISF starts your entry. | The accepted ISF becomes the start of your entry. |
| 39.6-49.9 | A truck takes the container out of the port; drawn deadline bars and three flags | Cleared isn't finished. Liquidation, day 96 of 314. PSC window, day 96 of 300. UFLPA possible exposure. PGA may apply. ADD/CVD may apply. | Cleared isn't finished. Liquidation and PSC deadlines stay in view, with UFLPA, PGA, and ADD/CVD flags. |
| 49.9-55.6 | Three screens: team members and roles, the audit log, API keys | One place for the whole team. Roles / Audit trail / API and webhooks | Roles, an audit trail, API and webhooks, for the whole team. |
| 55.6-62.1 | The ship enters harbour in daylight; the brackets frame the whole ship and become the mark; the button presses | MyCargoLens. Customs filing that checks your work. Book a demo. mycargolens.com/book-a-demo | MyCargoLens. Customs filing that checks your work. Book a demo. |

Copy rules applied: no certification or connection claim, no CBP response timing, no promise about
penalties, no price, no customers or numbers, flags worded "possible" and "may apply", HTS only as
suggestions with the reasoning, PSC at 300 days, CTA "Book a demo".

## What is real and what is drawn

- Real app, fictional data: every glass panel. Recorded by the promo pipeline's capture
  (`../2026-11-17-promo-videos/pipeline`, shots `m-dashboard`, `isf`, `validate`, `ai`, `hts`, `entry`,
  `team`, `audit`, `api`) and cropped to one panel each by `pipeline/bin/prep.sh`.
- Generated footage: the ship, the truck and the harbour (Higgsfield; no text, logos or faces in
  the prompts). The brand guide says "no stock photos"; this footage is used at the founder's
  request for this ad.
- Drawn: the HTS code in the hook, the countdown, the liquidation and PSC bars and the three flags.
  They stand for the product's deadline and flag views; they are not screenshots.

## Re-render

| Step | Command |
|---|---|
| Media | `pipeline/bin/prep.sh` cuts the panels from the promo pipeline's `.work/shots/` and converts the footage in `pipeline/.work/footage/{hero,truck,harbour}.mp4` to 60 fps (truck slowed 1.4x, harbour 1.36x). Output: `pipeline/composition/assets/{clips,footage}/` (not in git). `PANELS_ONLY=1` skips the footage |
| Picture and sound, both shapes | `pipeline/bin/render.sh` (`KEEP_PICTURE=1` redoes only the sound). Each frame is rendered four times across its 1/60 s and averaged, which gives fast moves real motion blur; `SUB=1` renders plain 60 fps, four times faster. Output: `pipeline/.work/renders/` |
| Look at single moments | in `pipeline/composition`: `hyperframes snapshot --at 3.9,11.2,25.8 --no-end -o ../.work/snap .` |
| Voice | ids `l01`-`l10` in the promo pipeline's `audio/vo_lines.json`; ElevenLabs "Blain" (voice id `jHprmvvyQreWpRuutdmV`, model `eleven_v4`), one clip per line, in `.work/vo/el_blain/` there. The name is written "My Cargo Lens" and ADD/CVD "A-D-D C-V-D" in the generated text |
| Sound timing | the `lens` scene in the promo pipeline's `composition/timeline.mjs` (voice starts and effects) |
| Text scan | `../2026-11-17-promo-videos/pipeline/review/check.sh <video>` must print 0 hits |

The film is one file, `pipeline/composition/index.html`: HTML panels with CSS 3D transforms and
type, on one paused GSAP timeline. Beat times are the `T` object in its script; keep them in step
with the voice times. The square version is the same file with `data-height="1080"`.

The focus brackets come in two kinds. Over footage and the logo they are the flat `#brk` corners, placed from
boxes measured on the footage (`fbx`), always around the whole subject. On an app screen they are that
screen's own `.fx` corners, children of the glass panel, so they tilt and move with it.

The footage is not in git. Higgsfield jobs, in the founder's workspace: hero
`62babf2c-48f9-4233-8b5e-12549445a937` (seedance 2.5, 1080p), truck
`a30cf4c3-b110-422c-9233-bf35a464f48a` and harbour `5420b105-ab24-4658-b44c-e679cf48ff65`
(magi 2, 1080p). 132 of 160 credits used.

## Licences

GSAP 3.15 (standard no-charge licence), Hyperframes 0.9.56 (Apache-2.0), Inter (SIL OFL 1.1), music
"Digital Technology" by AtlasAudio (Pixabay Content Licence). ElevenLabs voice and effects and the
Higgsfield footage were generated on the founder's paid plans: check that each plan's
commercial-use terms cover paid ads before publishing.
