import type { MethodKey } from "./prayer";

export type Settings = {
  id: number;
  locationName: string;
  latitude: number;
  longitude: number;
  timezone: string;
  method: MethodKey;
  asrJuristic: "Standard" | "Hanafi";
  use24Hour: boolean;
  remindersEnabled: boolean;
  reminderSound: string;
};

export type WorldClock = {
  id: number;
  label: string;
  timezone: string;
  accent: string;
  sortOrder: number;
};

export type PrayerPref = {
  prayerKey: string;
  /**
   * astro  – recalculated from the sun every day
   * mosque – astronomy + the gap the user calibrated against their masjid
   * fixed  – pinned to `customTime` on the clock, never follows the season
   */
  mode: "astro" | "mosque" | "fixed";
  /** For `mosque` this is the anchor jamaat time; for `fixed` the pinned time. */
  customTime: string | null;
  /** Persistent minutes between the entry and the astronomical time. */
  offsetMinutes: number;
  /** `YYYY-MM-DD` the mosque offset was captured on. */
  calibratedOn: string | null;
  /** Round up to the next N-minute announcement block (0 = off). */
  roundToMinutes: number;
  reminderEnabled: boolean;
};

export type WeatherPayload = {
  location: string;
  updatedAt: string;
  current: {
    temperature: number;
    apparent: number;
    humidity: number;
    windSpeed: number;
    windDirection: number;
    windGust: number;
    pressure: number;
    cloudCover: number;
    precipitation: number;
    uvIndex: number;
    isDay: boolean;
    weatherCode: number;
    condition: string;
    icon: string;
  };
  daily: Array<{
    date: string;
    max: number;
    min: number;
    code: number;
    condition: string;
    icon: string;
    sunrise: string;
    sunset: string;
    precipitationProbability: number;
  }>;
  hourly: Array<{ time: string; temp: number; code: number; precipitation: number }>;
  air: {
    aqi: number | null;
    category: string;
    color: string;
    pm25: number | null;
    pm10: number | null;
    ozone: number | null;
    no2: number | null;
    co: number | null;
    so2: number | null;
    dust: number | null;
  } | null;
};
