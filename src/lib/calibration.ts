/**
 * Prayer-time calibration engine.
 *
 * Why this exists
 * ---------------
 * Astronomical prayer times move every single day: in Dhaka the sun rises ~92
 * minutes later in January than it does in June, so Fajr and Isha swing by more
 * than an hour and a half across a year. Storing a user's entry as a frozen
 * clock time ("Fajr 05:15") therefore starts drifting the next morning and is
 * off by an hour or more within a few months.
 *
 * The fix is to treat a manual entry as a *calibration event* rather than a
 * static value. The moment the user types their masjid's jamaat time we record
 * the gap between it and the astronomical calculation for that day:
 *
 *     Δ(p) = T_user(p, d₀) − T_astro(p, d₀)            (minutes, stored forever)
 *
 * Every future day is then rendered from the astronomy plus that same gap:
 *
 *     T(p, d) = T_astro(p, d) + Δ(p)
 *
 * T_astro already carries the seasonal curve, latitude, longitude and the
 * timezone/DST offset for `d`, so the user's local gap rides along untouched
 * and never has to be reset.
 *
 * Three modes are supported per prayer:
 *
 *   astro   – pure astronomy, optionally nudged by a few minutes (safety margin)
 *   mosque  – astronomy + calibrated gap (the masjid board / Iqamah time)
 *   fixed   – a hard clock pin, for the rare case where the user really wants
 *             "20:30 no matter what the sun does". It visibly warns that it
 *             will not follow the season.
 */
import {
  computePrayerTimes,
  minutesToInputValue,
  PRAYER_ORDER,
  parseTimeToMinutes,
  type PrayerKey,
} from "./prayer";
import { zoneOffsetMinutes } from "./timezones";
import type { PrayerPref, Settings } from "./types";

export type PrayerMode = "astro" | "mosque" | "fixed";

export const PRAYER_MODES: PrayerMode[] = ["astro", "mosque", "fixed"];

export const PRAYER_MODE_META: Record<
  PrayerMode,
  { label: string; badge: string; hint: string }
> = {
  astro: {
    label: "Follows the sun",
    badge: "sun",
    hint: "Recalculated from the sun every day — nothing to maintain.",
  },
  mosque: {
    label: "Masjid time",
    badge: "masjid",
    hint: "Type your masjid's jamaat time once. The gap to the adhan is remembered and reapplied every day, so it follows the season automatically.",
  },
  fixed: {
    label: "Fixed clock",
    badge: "fixed",
    hint: "Always shows this exact clock time. It will NOT follow the seasons — pick this only if the time truly never changes.",
  },
};

/** Iqamah boards move in blocks (5/10/15 min), not one minute at a time. */
export const ROUND_BLOCKS = [0, 5, 10, 15] as const;

const MINUTES_PER_DAY = 1440;

const wrap = (minutes: number) =>
  ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;

/** Everything the calculator needs from the app settings. */
export type PrayerSource = Pick<
  Settings,
  "latitude" | "longitude" | "timezone" | "method" | "asrJuristic"
>;

/* ------------------------------------------------------------------ */
/* Astronomy                                                          */
/* ------------------------------------------------------------------ */

/**
 * Astronomical times for one calendar day, in minutes past local midnight.
 * `date` only contributes its local year/month/day.
 */
export function astroMinutes(
  date: Date,
  source: PrayerSource,
): Record<PrayerKey, number> {
  const timezoneOffsetHours = zoneOffsetMinutes(date, source.timezone) / 60;
  const times = computePrayerTimes(date, {
    latitude: source.latitude,
    longitude: source.longitude,
    timezoneOffsetHours,
    method: source.method,
    asrJuristic: source.asrJuristic,
  });
  const out = {} as Record<PrayerKey, number>;
  PRAYER_ORDER.forEach((key) => {
    out[key] = wrap(times[key] * 60);
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Calendar keys                                                      */
/* ------------------------------------------------------------------ */

/** `YYYY-MM-DD` for the instant `date` as seen in `timeZone`. */
export function dateKeyInZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    const y = date.getFullYear();
    const m = `${date.getMonth() + 1}`.padStart(2, "0");
    const d = `${date.getDate()}`.padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
}

/** Midday of a `YYYY-MM-DD` key, in the runtime's calendar. */
export function dateFromKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

/* ------------------------------------------------------------------ */
/* Calibration maths                                                  */
/* ------------------------------------------------------------------ */

/**
 * Shortest signed gap between two clock times, in minutes.
 *
 * `05:15` against a `05:20` adhan is −5, and `23:55` against `00:05` is +10
 * rather than −1430, so an entry just past midnight still calibrates sanely.
 */
export function clockGap(enteredMinutes: number, baseMinutes: number): number {
  let delta = wrap(enteredMinutes) - wrap(baseMinutes);
  if (delta > MINUTES_PER_DAY / 2) delta -= MINUTES_PER_DAY;
  if (delta < -MINUTES_PER_DAY / 2) delta += MINUTES_PER_DAY;
  return Math.round(delta);
}

/**
 * Turn a typed wall-clock time into a persistent offset. This is the single
 * line that replaces "save 05:15 forever" with "remember −5 minutes".
 */
export function calibrateOffset(
  enteredMinutes: number,
  baseMinutes: number,
): number {
  return Math.max(-720, Math.min(720, clockGap(enteredMinutes, baseMinutes)));
}

/** Round up to the next announcement block, e.g. 05:17 with 5 → 05:20. */
export function roundToBlock(minutes: number, blockMinutes: number): number {
  if (!blockMinutes || blockMinutes <= 1) return wrap(minutes);
  return wrap(Math.ceil(wrap(minutes) / blockMinutes) * blockMinutes);
}

/**
 * How far the astronomical time has moved since the pref was calibrated.
 * Purely informational: it is exactly the seasonal drift the offset absorbs.
 */
export function seasonalShift(
  key: PrayerKey,
  calibratedOn: string | null,
  today: Date,
  source: PrayerSource,
): number | null {
  if (!calibratedOn) return null;
  const from = dateFromKey(calibratedOn);
  if (!from) return null;
  const before = astroMinutes(from, source)[key];
  const now = astroMinutes(today, source)[key];
  return clockGap(now, before);
}

/* ------------------------------------------------------------------ */
/* Resolution                                                         */
/* ------------------------------------------------------------------ */

export type ResolvedPrayer = {
  key: PrayerKey;
  /** Astronomical time for the day, minutes past midnight. */
  base: number;
  /** Final displayed time after mode, offset and rounding. */
  minutes: number;
  mode: PrayerMode;
  /** Calibrated (mosque) or manual (astro) offset actually applied. */
  offset: number;
  calibratedOn: string | null;
  roundToMinutes: number;
  /** True when rounding moved the value. */
  rounded: boolean;
};

/**
 * Fill in the fields a pref is missing. Data written by older builds has a
 * `customTime` but no mode: that used to mean "always this exact clock time",
 * so it is adopted as a fixed pin instead of silently shifting the user's
 * schedule on upgrade.
 */
export function normalizePref(
  pref: Partial<PrayerPref> & { prayerKey: string },
): PrayerPref {
  const mode: PrayerMode =
    pref.mode === "astro" || pref.mode === "mosque" || pref.mode === "fixed"
      ? pref.mode
      : pref.customTime
        ? "fixed"
        : "astro";
  return {
    prayerKey: pref.prayerKey,
    mode,
    customTime: pref.customTime ?? null,
    offsetMinutes: Number.isFinite(pref.offsetMinutes)
      ? Math.round(pref.offsetMinutes as number)
      : 0,
    calibratedOn: pref.calibratedOn ?? null,
    roundToMinutes: Number.isFinite(pref.roundToMinutes)
      ? Math.max(0, Math.min(60, Math.round(pref.roundToMinutes as number)))
      : 0,
    reminderEnabled: pref.reminderEnabled !== false,
  };
}

/** Apply one prayer's calibration to one day's astronomical baseline. */
export function resolvePrayer(
  key: PrayerKey,
  baseMinutes: number,
  pref?: Partial<PrayerPref> | null,
): ResolvedPrayer {
  const normalized = pref ? normalizePref({ ...pref, prayerKey: key }) : null;
  const pinned = normalized?.customTime
    ? parseTimeToMinutes(normalized.customTime)
    : null;
  const mode = normalized?.mode ?? "astro";
  const offset = normalized?.offsetMinutes ?? 0;

  let target = baseMinutes + offset;
  let effectiveMode = mode;
  if (mode === "fixed") {
    if (pinned !== null) {
      target = pinned;
    } else {
      effectiveMode = "astro";
    }
  } else if (mode === "mosque" && pinned === null) {
    // No anchor time stored: nothing to calibrate against.
    effectiveMode = "astro";
  }

  const block = normalized?.roundToMinutes ?? 0;
  const final = roundToBlock(target, block);

  return {
    key,
    base: wrap(baseMinutes),
    minutes: final,
    mode: effectiveMode,
    offset: effectiveMode === "fixed" ? 0 : offset,
    calibratedOn: effectiveMode === "mosque" ? normalized?.calibratedOn ?? null : null,
    roundToMinutes: block,
    rounded: final !== wrap(target),
  };
}

/** Build the whole day's schedule from settings + per-prayer prefs. */
export function resolveSchedule(
  date: Date,
  source: PrayerSource,
  prefs: PrayerPref[],
): Record<PrayerKey, ResolvedPrayer> {
  const base = astroMinutes(date, source);
  const byKey = new Map(prefs.map((p) => [p.prayerKey, p]));
  const out = {} as Record<PrayerKey, ResolvedPrayer>;
  PRAYER_ORDER.forEach((key) => {
    out[key] = resolvePrayer(key, base[key], byKey.get(key));
  });
  return out;
}

/** Convenience: just the final minutes, in prayer order. */
export function scheduleMinutes(
  date: Date,
  source: PrayerSource,
  prefs: PrayerPref[],
): Array<{ key: PrayerKey; minutes: number }> {
  const schedule = resolveSchedule(date, source, prefs);
  return PRAYER_ORDER.map((key) => ({ key, minutes: schedule[key].minutes }));
}

/* ------------------------------------------------------------------ */
/* Editor → stored pref                                               */
/* ------------------------------------------------------------------ */

export type EditorDraft = {
  key: PrayerKey;
  mode: PrayerMode;
  /** Today's astronomical adhan. */
  baseMinutes: number;
  /** What the list currently shows for today (astro + offset + rounding). */
  displayedMinutes: number;
  /** Body of the time input. Only meaningful for `mosque` / `fixed`. */
  draftTime: string;
  /** Safety margin in minutes. Only meaningful for `astro`. */
  draftOffset: number;
  roundToMinutes: number;
  reminderEnabled: boolean;
  /** `YYYY-MM-DD` in the user's zone, stamped when a calibration is taken. */
  todayKey: string;
  previous?: Partial<PrayerPref> | null;
};

/**
 * Turn an editor session into the row to persist.
 *
 * The important case is `mosque`: if the user changed the time, this is a new
 * calibration event and the gap to *today's* adhan is stored; if they saved
 * without touching it, the existing offset is kept verbatim so repeatedly
 * opening and closing the sheet can never creep the time by rounding steps.
 */
export function prefFromDraft(draft: EditorDraft): PrayerPref {
  const base = normalizePref(
    draft.previous ? { ...draft.previous, prayerKey: draft.key } : { prayerKey: draft.key },
  );
  const typed = parseTimeToMinutes(draft.draftTime);
  const round = Math.max(0, Math.round(draft.roundToMinutes || 0));
  const reminderEnabled = draft.reminderEnabled;

  if (draft.mode === "fixed") {
    return {
      ...base,
      mode: "fixed",
      customTime: typed !== null ? minutesToInputValue(typed) : base.customTime,
      offsetMinutes: 0,
      calibratedOn: null,
      roundToMinutes: round,
      reminderEnabled,
    };
  }

  if (draft.mode === "mosque") {
    const unchanged =
      typed !== null && typed === wrap(draft.displayedMinutes);
    if (typed === null || unchanged) {
      return { ...base, mode: "mosque", roundToMinutes: round, reminderEnabled };
    }
    return {
      ...base,
      mode: "mosque",
      customTime: minutesToInputValue(typed),
      offsetMinutes: calibrateOffset(typed, draft.baseMinutes),
      calibratedOn: draft.todayKey,
      roundToMinutes: round,
      reminderEnabled,
    };
  }

  return {
    ...base,
    mode: "astro",
    customTime: null,
    offsetMinutes: Math.max(-180, Math.min(180, Math.round(draft.draftOffset || 0))),
    calibratedOn: null,
    roundToMinutes: round,
    reminderEnabled,
  };
}
