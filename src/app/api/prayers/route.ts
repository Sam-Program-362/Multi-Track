import { NextResponse } from "next/server";
import { db } from "@/db";
import { prayerPrefs } from "@/db/schema";
import { normalizePref } from "@/lib/calibration";
import { getPrayerPrefs } from "@/lib/server-data";
import { PRAYER_ORDER, parseTimeToMinutes } from "@/lib/prayer";
import type { PrayerPref } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getPrayerPrefs());
}

/**
 * Save one prayer.
 *
 * The calibration itself (gap to the astronomical adhan, rounding, mode rules)
 * happens in `src/lib/calibration.ts` so the browser build, the Android build
 * and this route all agree. Here we only validate and persist.
 */
export async function PUT(request: Request) {
  const body = (await request.json()) as Partial<PrayerPref> & { prayerKey?: string };

  const key = (body.prayerKey ?? "").trim();
  if (!PRAYER_ORDER.includes(key as (typeof PRAYER_ORDER)[number])) {
    return NextResponse.json({ error: "Unknown prayer key" }, { status: 400 });
  }

  const mode =
    body.mode === "mosque" || body.mode === "fixed" || body.mode === "astro"
      ? body.mode
      : "astro";

  let customTime: string | null = null;
  if (typeof body.customTime === "string" && body.customTime.trim()) {
    customTime = body.customTime.trim();
    if (parseTimeToMinutes(customTime) === null) {
      return NextResponse.json({ error: "Invalid time (HH:MM)" }, { status: 400 });
    }
  }
  if (mode !== "astro" && customTime === null) {
    return NextResponse.json({ error: `A ${mode} prayer needs a time` }, { status: 400 });
  }

  const pref = normalizePref({
    prayerKey: key,
    mode,
    customTime,
    offsetMinutes: body.offsetMinutes,
    calibratedOn: typeof body.calibratedOn === "string" ? body.calibratedOn : null,
    roundToMinutes: body.roundToMinutes,
    reminderEnabled: body.reminderEnabled,
  });

  try {
    await db
      .insert(prayerPrefs)
      .values({
        prayerKey: pref.prayerKey,
        label: pref.prayerKey,
        mode: pref.mode,
        customTime: pref.customTime,
        offsetMinutes: pref.offsetMinutes,
        calibratedOn: pref.calibratedOn,
        roundToMinutes: pref.roundToMinutes,
        reminderEnabled: pref.reminderEnabled,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: prayerPrefs.prayerKey,
        set: {
          mode: pref.mode,
          customTime: pref.customTime,
          offsetMinutes: pref.offsetMinutes,
          calibratedOn: pref.calibratedOn,
          roundToMinutes: pref.roundToMinutes,
          reminderEnabled: pref.reminderEnabled,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    return NextResponse.json(
      { error: "Failed to save prayer preference", detail: String(error) },
      { status: 500 },
    );
  }

  // Re-read the row the DB actually holds, so the client never shows a value
  // that failed to persist.
  const saved = (await getPrayerPrefs()).find((p) => p.prayerKey === key);
  return NextResponse.json(saved ?? pref);
}
