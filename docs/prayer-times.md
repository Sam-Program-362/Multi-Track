# Prayer time calibration

Prayer times in Multi-Track are computed from the sun, so they move every day.
Manual entries used to be stored as frozen clock values (`"customTime": "05:15"`),
which meant the user's entry fell out of step with the adhan the very next
morning. This is how the app handles it now.

## The rule

```
T(prayer, date) = T_astro(prayer, date) + Δ(prayer)
```

`T_astro` is the astronomical calculation for that day (it already handles the
seasonal curve, latitude, longitude and the timezone/DST offset in force on that
date). `Δ` is captured once, the moment the user types their masjid's time:

```
Δ(p) = T_user(p, d₀) − T_astro(p, d₀)
```

so the gap to the adhan is preserved forever while the astronomical term carries
the seasons. In Dhaka Fajr moves **101 minutes** between January and June; an
entry typed once follows that curve on its own, and a frozen one is ~65 minutes
wrong within six months.

All of this lives in [`src/lib/calibration.ts`](../src/lib/calibration.ts)
(mirrored at [`android/src/lib/calibration.ts`](../android/src/lib/calibration.ts)
for the standalone app).

## Three modes per prayer

| Mode | Stored | Behaviour |
| --- | --- | --- |
| `astro` | `offsetMinutes` | Pure calculation plus an optional safety margin. |
| `mosque` | `customTime` + `offsetMinutes` + `calibratedOn` | The jamaat time typed once; the gap is re-applied every day. |
| `fixed` | `customTime` | A hard clock pin. **Does not** follow the season, and the editor says so. |

`roundToMinutes` (0/5/10/15) rounds the result up to the next announcement block,
for masjid boards that move Iqamah in steps rather than minute by minute.

## Editing cannot creep the time

`prefFromDraft` compares the typed time with what the row already shows. If the
user opened the sheet and saved without changing anything, the stored offset and
`calibratedOn` are kept verbatim — no re-measuring, no rounding-step drift. A
genuinely new time is a new calibration event, measured against *today's* adhan.

## Upgrade behaviour

Rows written by older builds have a `customTime` but no `mode`. Those were frozen
clock times, so they are adopted as `fixed` pins: nothing the user had already set
moves silently on upgrade. Switching a prayer to "Masjid time" converts it into a
seasonal calibration.

## Database

`prayer_prefs` gained `mode`, `calibrated_on` and `round_to_minutes`. Run this
once against the production database (it is idempotent and safe to re-run):

```sql
ALTER TABLE "prayer_prefs" ADD COLUMN IF NOT EXISTS "mode" text NOT NULL DEFAULT 'astro';
ALTER TABLE "prayer_prefs" ADD COLUMN IF NOT EXISTS "calibrated_on" text;
ALTER TABLE "prayer_prefs" ADD COLUMN IF NOT EXISTS "round_to_minutes" integer NOT NULL DEFAULT 0;

-- Rows with a manual time but no mode were frozen clock values under the old
-- build: adopt them as pins so no live schedule moves on deploy.
UPDATE "prayer_prefs"
   SET "mode" = 'fixed'
 WHERE "mode" = 'astro' AND "custom_time" IS NOT NULL;
```

Without this step the new columns are missing and `getPrayerPrefs()` falls back
to an empty list (it swallows DB errors), which would silently drop every saved
customisation. Run it before deploying the new code.

## High latitudes

Above ~48° the sun may never reach the twilight angle in summer, and the hour
angle becomes undefined. `computePrayerTimes` does not clamp that into a bogus
time (the old behaviour gave Tromsø a Maghrib of 00:46, *before* Isha); it uses
the middle-of-the-night rule, and for true polar day — no sunset at all — spreads
the prayers across the 24 hours of daylight while keeping them in order. Normal
latitudes are byte-for-byte unchanged; this is asserted in the tests.

## Reminder horizon

The Android app pre-schedules seven days of notifications. Each day is resolved
from **its own** astronomical date; stamping today's minutes onto all seven would
be several minutes off by the end of the week.

## Tests

```bash
npm run test:prayer
```

Covers the seasonal invariant, offset maths around midnight, editor round-trips,
DST transitions, high-latitude/polar-day handling, the multi-day reminder
horizon, and a guard that the web and Android copies of the maths stay identical.
