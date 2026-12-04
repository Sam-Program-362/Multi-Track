/**
 * Prayer calibration checks — run with `npm run test:prayer`.
 *
 * These are the regression tests for the drift bug: a masjid time typed once
 * must keep its gap to the astronomical adhan all year, a fixed pin must not,
 * and the saved offset must not creep when the editor is reopened.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  astroMinutes,
  calibrateOffset,
  clockGap,
  dateKeyInZone,
  normalizePref,
  prefFromDraft,
  resolvePrayer,
  resolveSchedule,
  roundToBlock,
  seasonalShift,
} from "../src/lib/calibration";
import { formatMinutes } from "../src/lib/prayer";
import type { PrayerPref, Settings } from "../src/lib/types";
import { zoneOffsetMinutes } from "../src/lib/timezones";

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${error instanceof Error ? error.message : String(error)}`);
  }
}

const DHAKA: Settings = {
  id: 0,
  locationName: "Dhaka, Bangladesh",
  latitude: 23.8103,
  longitude: 90.4125,
  timezone: "Asia/Dhaka",
  method: "Karachi",
  asrJuristic: "Standard",
  use24Hour: false,
  remindersEnabled: true,
  reminderSound: "chime",
};

/** London: DST on both sides, so the offset must survive a clock change. */
const LONDON: Settings = { ...DHAKA, locationName: "London", latitude: 51.5072, longitude: -0.1276, timezone: "Europe/London", method: "MWL" };

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0, 0);
const hhmm = (minutes: number) => formatMinutes(minutes, true);

/* ------------------------------------------------------------------ */
/* The core claim                                                      */
/* ------------------------------------------------------------------ */

console.log("\nCalibration keeps a masjid time aligned all year");

test("a masjid Fajr typed in January keeps its 18-minute gap in August", () => {
  const jan = day(2026, 1, 15);
  const aug = day(2026, 8, 15);
  const janBase = astroMinutes(jan, DHAKA).fajr;

  // User types their masjid's jamaat: 18 minutes after the calculated adhan.
  const typed = janBase + 18;
  const pref = normalizePref({
    prayerKey: "fajr",
    mode: "mosque",
    customTime: hhmm(typed),
    offsetMinutes: calibrateOffset(typed, janBase),
    calibratedOn: "2026-01-15",
    reminderEnabled: true,
  });
  assert.equal(pref.offsetMinutes, 18);

  const resolved = resolvePrayer("fajr", astroMinutes(aug, DHAKA).fajr, pref);
  const drift = astroMinutes(aug, DHAKA).fajr - janBase;

  // Guard that the fixture actually exercises a big seasonal move.
  assert.ok(Math.abs(drift) > 60, `expected >60m of seasonal drift, got ${drift}`);
  assert.equal(resolved.minutes, astroMinutes(aug, DHAKA).fajr + 18);
  assert.equal(resolved.mode, "mosque");
});

test("the same masjid time is wrong if frozen — this is the bug being fixed", () => {
  const janBase = astroMinutes(day(2026, 1, 15), DHAKA).fajr;
  const augBase = astroMinutes(day(2026, 8, 15), DHAKA).fajr;
  const pinned = normalizePref({
    prayerKey: "fajr",
    mode: "fixed",
    customTime: hhmm(janBase + 18),
    reminderEnabled: true,
  });
  const resolved = resolvePrayer("fajr", augBase, pinned);
  // Frozen: the gap to the adhan has collapsed to today's drift.
  assert.equal(resolved.minutes, pinned.customTime ? Number(pinned.customTime.split(":")[0]) * 60 + Number(pinned.customTime.split(":")[1]) : -1);
  assert.notEqual(resolved.minutes - augBase, 18);
  assert.ok(Math.abs(resolved.minutes - augBase - 18) > 60);
});

test("seasonalShift reports the drift the offset absorbed", () => {
  const shift = seasonalShift("fajr", "2026-01-15", day(2026, 8, 15), DHAKA);
  assert.ok(shift !== null);
  assert.equal(
    shift,
    astroMinutes(day(2026, 8, 15), DHAKA).fajr - astroMinutes(day(2026, 1, 15), DHAKA).fajr,
  );
  assert.equal(seasonalShift("fajr", null, day(2026, 8, 15), DHAKA), null);
});

/* ------------------------------------------------------------------ */
/* Offset maths                                                        */
/* ------------------------------------------------------------------ */

console.log("\nOffset maths");

test("gap is signed and wraps over midnight", () => {
  assert.equal(clockGap(5 * 60 + 15, 5 * 60 + 20), -5);
  assert.equal(clockGap(5 * 60 + 30, 5 * 60), 30);
  // A 00:05 adhan on the new day is 10 minutes after 23:55, not 1430 before.
  assert.equal(clockGap(23 * 60 + 55, 5), -10);
  assert.equal(clockGap(5, 23 * 60 + 55), 10);
});

test("calibration is capped so a typo cannot throw the day off", () => {
  // A wild entry is measured the short way round the clock and clamped.
  assert.equal(calibrateOffset(6 * 60, 18 * 60), -720);
  assert.equal(calibrateOffset(18 * 60, 6 * 60), 720);
  // Exactly 12h apart is genuinely ambiguous; it resolves negative, and the
  // ±720 cap keeps it from ever becoming a half-day error.
  assert.equal(calibrateOffset(0, 12 * 60), -720);
});

test("board rounding goes up to the next block", () => {
  assert.equal(roundToBlock(5 * 60 + 17, 5), 5 * 60 + 20);
  assert.equal(roundToBlock(5 * 60 + 20, 5), 5 * 60 + 20);
  assert.equal(roundToBlock(5 * 60 + 1, 15), 5 * 60 + 15);
  assert.equal(roundToBlock(23 * 60 + 59, 5), 0); // wraps to midnight
  assert.equal(roundToBlock(5 * 60 + 17, 0), 5 * 60 + 17);
});

/* ------------------------------------------------------------------ */
/* Editor round-trips                                                  */
/* ------------------------------------------------------------------ */

console.log("\nEditor round-trips");

const base = 5 * 60 + 20; // 05:20 adhan
const todayKey = "2026-11-15";

test("first masjid entry stores the gap and the calibration date", () => {
  const pref = prefFromDraft({
    key: "fajr",
    mode: "mosque",
    baseMinutes: base,
    displayedMinutes: base,
    draftTime: "05:45",
    draftOffset: 0,
    roundToMinutes: 0,
    reminderEnabled: true,
    todayKey,
  });
  assert.equal(pref.mode, "mosque");
  assert.equal(pref.customTime, "05:45");
  assert.equal(pref.offsetMinutes, 25);
  assert.equal(pref.calibratedOn, todayKey);
});

test("reopening and saving without edits cannot creep the time", () => {
  const first = prefFromDraft({
    key: "fajr",
    mode: "mosque",
    baseMinutes: base,
    displayedMinutes: base,
    draftTime: "05:45",
    draftOffset: 0,
    roundToMinutes: 0,
    reminderEnabled: true,
    todayKey,
  });
  // Two months later the adhan has moved; the sheet shows the adjusted time.
  const laterBase = base - 40;
  const shown = resolvePrayer("fajr", laterBase, first);
  assert.equal(shown.minutes, laterBase + 25);

  const again = prefFromDraft({
    key: "fajr",
    mode: "mosque",
    baseMinutes: laterBase,
    displayedMinutes: shown.minutes,
    draftTime: hhmm(shown.minutes),
    draftOffset: 0,
    roundToMinutes: 0,
    reminderEnabled: true,
    todayKey: "2027-01-15",
    previous: first,
  });
  assert.equal(again.offsetMinutes, 25, "offset must not creep");
  assert.equal(again.calibratedOn, first.calibratedOn, "calibration date must not move");
});

test("a genuinely new masjid time re-calibrates against today", () => {  // adhan moved to 04:40
  const laterBase = base - 40;
  const next = prefFromDraft({
    key: "fajr",
    mode: "mosque",
    baseMinutes: laterBase,
    displayedMinutes: laterBase + 25,
    draftTime: "05:30",
    draftOffset: 0,
    roundToMinutes: 0,
    reminderEnabled: true,
    todayKey: "2027-01-15",
  });
  assert.equal(next.offsetMinutes, 50); // 05:30 against a 04:40 adhan
  assert.equal(next.calibratedOn, "2027-01-15");
});

test("astro mode keeps a margin and clears any pin", () => {
  const pref = prefFromDraft({
    key: "asr",
    mode: "astro",
    baseMinutes: 15 * 60,
    displayedMinutes: 15 * 60,
    draftTime: "",
    draftOffset: 5,
    roundToMinutes: 0,
    reminderEnabled: true,
    todayKey,
    previous: { prayerKey: "asr", mode: "mosque", customTime: "15:20", offsetMinutes: 20 },
  });
  assert.equal(pref.mode, "astro");
  assert.equal(pref.customTime, null);
  assert.equal(pref.offsetMinutes, 5);
});

test("legacy customTime rows become fixed pins, not silent shifts", () => {
  const legacy = normalizePref({ prayerKey: "isha", customTime: "20:30", offsetMinutes: 0 });
  assert.equal(legacy.mode, "fixed");
  assert.equal(legacy.customTime, "20:30");
  assert.equal(resolvePrayer("isha", 19 * 60, legacy).minutes, 20 * 60 + 30);
});

test("a mosque pref with no anchor degrades to astronomy instead of NaN", () => {
  const resolved = resolvePrayer("dhuhr", 12 * 60, {
    prayerKey: "dhuhr",
    mode: "mosque",
    customTime: null,
    offsetMinutes: 10,
  });
  assert.equal(resolved.mode, "astro");
  assert.equal(resolved.minutes, 12 * 60 + 10);
});

/* ------------------------------------------------------------------ */
/* Full schedules                                                      */
/* ------------------------------------------------------------------ */

console.log("\nFull schedules and zones");

test("resolveSchedule covers every prayer in order", () => {
  const schedule = resolveSchedule(day(2026, 11, 15), DHAKA, []);
  assert.deepEqual(Object.keys(schedule), ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]);
  Object.values(schedule).forEach((item) => {
    assert.equal(item.mode, "astro");
    assert.ok(item.minutes >= 0 && item.minutes < 1440);
  });
});

test("a DST change does not disturb a calibrated masjid time", () => {
  // 2026-03-29 is the UK spring-forward; pick a masjid time either side.
  const before = day(2026, 3, 20);
  const after = day(2026, 4, 10);
  assert.notEqual(
    zoneOffsetMinutes(before, LONDON.timezone),
    zoneOffsetMinutes(after, LONDON.timezone),
  );
  const baseBefore = astroMinutes(before, LONDON).maghrib;
  const pref = normalizePref({
    prayerKey: "maghrib",
    mode: "mosque",
    customTime: hhmm(baseBefore + 12),
    offsetMinutes: 12,
    calibratedOn: "2026-03-20",
    reminderEnabled: true,
  });
  const resolved = resolvePrayer("maghrib", astroMinutes(after, LONDON).maghrib, pref);
  assert.equal(resolved.minutes, astroMinutes(after, LONDON).maghrib + 12);
});

test("date keys are taken in the user's zone, not UTC", () => {
  // 23:30 UTC on the 14th is already the 15th in Dhaka (UTC+6).
  const instant = new Date(Date.UTC(2026, 10, 14, 23, 30));
  assert.equal(dateKeyInZone(instant, "Asia/Dhaka"), "2026-11-15");
  assert.equal(dateKeyInZone(instant, "UTC"), "2026-11-14");
});

test("each day of the reminder horizon gets its own time", () => {
  // The Android app pre-schedules a week of alarms. Stamping today's minutes
  // onto all seven days drifts by several minutes; each day must be resolved
  // from that day's astronomy.
  const pref = normalizePref({
    prayerKey: "fajr",
    mode: "mosque",
    customTime: "05:38",
    offsetMinutes: 18,
    calibratedOn: "2026-01-15",
    reminderEnabled: true,
  });
  const horizon = Array.from({ length: 7 }, (_, d) => day(2026, 3, 20 + d));
  const minutes = horizon.map((d) => resolveSchedule(d, DHAKA, [pref]).fajr.minutes);
  const spread = Math.max(...minutes) - Math.min(...minutes);
  assert.ok(spread > 0, "the fixture must span a real seasonal move");
  minutes.forEach((value, i) => {
    assert.equal(value, astroMinutes(horizon[i], DHAKA).fajr + 18);
  });
});

const prefs: PrayerPref[] = [
  normalizePref({ prayerKey: "fajr", mode: "mosque", customTime: "05:45", offsetMinutes: 25, calibratedOn: "2026-01-15" }),
  normalizePref({ prayerKey: "isha", mode: "fixed", customTime: "21:00" }),
];
test("mixed modes resolve together", () => {
  const schedule = resolveSchedule(day(2026, 7, 15), DHAKA, prefs);
  assert.equal(schedule.fajr.mode, "mosque");
  assert.equal(schedule.isha.minutes, 21 * 60);
  assert.equal(schedule.maghrib.mode, "astro");
});

/* ------------------------------------------------------------------ */
/* High latitude                                                       */
/* ------------------------------------------------------------------ */

console.log("\nHigh latitude and polar day");

const TROMSO: Settings = { ...DHAKA, locationName: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo", method: "MWL" };
const REYKJAVIK: Settings = { ...DHAKA, locationName: "Reykjavík", latitude: 64.15, longitude: -21.94, timezone: "Atlantic/Reykjavik", method: "MWL" };
const SOLSTICE = day(2026, 6, 21);

test("no prayer time is ever NaN at high latitude", () => {
  for (const place of [TROMSO, REYKJAVIK]) {
    const times = astroMinutes(SOLSTICE, place);
    Object.entries(times).forEach(([key, value]) => {
      assert.ok(Number.isFinite(value), `${place.locationName} ${key} was ${value}`);
      assert.ok(value >= 0 && value < 1440, `${place.locationName} ${key} out of range`);
    });
  }
});

test("twilight that never happens uses the middle-of-the-night rule", () => {
  // Reykjavík still has a sunset, but no 18° twilight. Its Maghrib lands just
  // past midnight, so the short night wraps the day boundary.
  const times = astroMinutes(SOLSTICE, REYKJAVIK);
  const wrap = (m: number) => ((m % 1440) + 1440) % 1440;
  const nightLength = wrap(times.sunrise - times.maghrib);
  assert.ok(nightLength > 0 && nightLength < 4 * 60, `night was ${nightLength}m`);

  // Isha sits one third into the night; Fajr one third before sunrise.
  assert.ok(wrap(times.isha - times.maghrib) > 0, "Isha must fall after sunset");
  assert.ok(wrap(times.isha - times.maghrib) < nightLength, "Isha must fall inside the night");
  assert.ok(wrap(times.fajr - times.maghrib) > 0, "Fajr must fall after sunset");
  assert.ok(wrap(times.fajr - times.maghrib) < nightLength, "Fajr must fall before sunrise");
});

test("polar day keeps the prayers in order instead of collapsing to noon", () => {
  const times = astroMinutes(SOLSTICE, TROMSO);
  const order = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"] as const;
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(
      times[order[i]] > times[order[i - 1]],
      `${order[i]} (${times[order[i]]}) must come after ${order[i - 1]} (${times[order[i - 1]]})`,
    );
  }
});

test("normal latitudes are untouched by the high-latitude changes", () => {
  // Dhaka never loses twilight, so the astronomical values must be exactly the
  // ones the original clamped implementation produced.
  const times = astroMinutes(day(2026, 6, 21), DHAKA);
  assert.equal(formatMinutes(times.fajr, true), "03:44");
  assert.equal(formatMinutes(times.sunrise, true), "05:12");
  assert.equal(formatMinutes(times.dhuhr, true), "12:01");
  assert.equal(formatMinutes(times.maghrib, true), "18:48");
  assert.equal(formatMinutes(times.isha, true), "20:16");
});

/* ------------------------------------------------------------------ */
/* The two builds share this maths                                  */
/* ------------------------------------------------------------------ */

test("web and Android copies of the prayer maths are identical", () => {
  // The Android app is a separate Next.js project with its own src/, so the
  // astronomy and calibration modules are duplicated. A divergence here would
  // mean the phone and the website disagree about prayer times.
  for (const file of ["prayer.ts", "calibration.ts"]) {
    const web = readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8");
    const android = readFileSync(new URL(`../android/src/lib/${file}`, import.meta.url), "utf8");
    assert.equal(android, web, `${file} has drifted between the web and Android builds`);
  }
});

console.log(`\n${failed === 0 ? "PASS" : "FAIL"} — ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;
