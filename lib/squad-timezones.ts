import { TZDate } from "@date-fns/tz"

export interface TimezoneOption {
  iana: string
  city: string
  country: string
  abbr: string
}

export const AFRICAN_TIMEZONES: TimezoneOption[] = [
  { iana: "Africa/Lagos", city: "Lagos", country: "Nigeria", abbr: "WAT" },
  { iana: "Africa/Accra", city: "Accra", country: "Ghana", abbr: "GMT" },
  { iana: "Africa/Nairobi", city: "Nairobi", country: "Kenya", abbr: "EAT" },
  { iana: "Africa/Johannesburg", city: "Johannesburg", country: "South Africa", abbr: "SAST" },
  { iana: "Africa/Cairo", city: "Cairo", country: "Egypt", abbr: "EET" },
  { iana: "Africa/Abidjan", city: "Abidjan", country: "Côte d'Ivoire", abbr: "GMT" },
  { iana: "Africa/Dakar", city: "Dakar", country: "Senegal", abbr: "GMT" },
  { iana: "Africa/Freetown", city: "Freetown", country: "Sierra Leone", abbr: "GMT" },
  { iana: "Africa/Monrovia", city: "Monrovia", country: "Liberia", abbr: "GMT" },
  { iana: "Africa/Banjul", city: "Banjul", country: "Gambia", abbr: "GMT" },
  { iana: "Africa/Douala", city: "Douala", country: "Cameroon", abbr: "WAT" },
  { iana: "Africa/Porto-Novo", city: "Porto-Novo", country: "Benin", abbr: "WAT" },
  { iana: "Africa/Niamey", city: "Niamey", country: "Niger", abbr: "WAT" },
  { iana: "Africa/Kinshasa", city: "Kinshasa", country: "DR Congo", abbr: "WAT" },
  { iana: "Africa/Luanda", city: "Luanda", country: "Angola", abbr: "WAT" },
  { iana: "Africa/Casablanca", city: "Casablanca", country: "Morocco", abbr: "WET" },
  { iana: "Africa/Algiers", city: "Algiers", country: "Algeria", abbr: "CET" },
  { iana: "Africa/Tunis", city: "Tunis", country: "Tunisia", abbr: "CET" },
  { iana: "Africa/Kampala", city: "Kampala", country: "Uganda", abbr: "EAT" },
  { iana: "Africa/Dar_es_Salaam", city: "Dar es Salaam", country: "Tanzania", abbr: "EAT" },
  { iana: "Africa/Addis_Ababa", city: "Addis Ababa", country: "Ethiopia", abbr: "EAT" },
  { iana: "Africa/Kigali", city: "Kigali", country: "Rwanda", abbr: "CAT" },
  { iana: "Africa/Harare", city: "Harare", country: "Zimbabwe", abbr: "CAT" },
  { iana: "Africa/Lusaka", city: "Lusaka", country: "Zambia", abbr: "CAT" },
  { iana: "Africa/Gaborone", city: "Gaborone", country: "Botswana", abbr: "CAT" },
  { iana: "Africa/Windhoek", city: "Windhoek", country: "Namibia", abbr: "CAT" },
  { iana: "Africa/Khartoum", city: "Khartoum", country: "Sudan", abbr: "CAT" },
  { iana: "Europe/London", city: "London", country: "UK", abbr: "GMT/BST" },
  { iana: "UTC", city: "UTC", country: "Universal", abbr: "UTC" },
]

export const DEFAULT_HOST_TIMEZONE = "Africa/Lagos"

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== "string" || tz.length > 64) return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export function getBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz && isValidIanaTimezone(tz)) return tz
  } catch {}
  return DEFAULT_HOST_TIMEZONE
}

/**
 * Convert a host-selected local date ("YYYY-MM-DD") and time ("HH:mm")
 * in a given IANA timezone into a standard UTC Date using @date-fns/tz.
 */
export function zonedDateTimeToUtc(
  dateStr: string,
  timeStr: string,
  ianaTimezone: string
): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim())
  if (!dateMatch || !timeMatch || !isValidIanaTimezone(ianaTimezone)) return null

  const year = Number(dateMatch[1])
  const month = Number(dateMatch[2]) - 1
  const day = Number(dateMatch[3])
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])

  const tzDate = new TZDate(year, month, day, hour, minute, 0, 0, ianaTimezone)
  const ms = tzDate.getTime()
  if (Number.isNaN(ms)) return null
  return new Date(ms)
}

/**
 * Get YYYY-MM-DD and HH:mm representing a Date in a specific IANA timezone.
 */
export function utcToZonedInputs(
  utcDate: Date,
  ianaTimezone: string
): { date: string; time: string } {
  const tz = isValidIanaTimezone(ianaTimezone) ? ianaTimezone : DEFAULT_HOST_TIMEZONE
  const zoned = new TZDate(utcDate.getTime(), tz)
  const y = zoned.getFullYear()
  const m = String(zoned.getMonth() + 1).padStart(2, "0")
  const d = String(zoned.getDate()).padStart(2, "0")
  const hh = String(zoned.getHours()).padStart(2, "0")
  const mm = String(zoned.getMinutes()).padStart(2, "0")
  return { date: `${y}-${m}-${d}`, time: `${hh}:${mm}` }
}

export function getTimezoneShortLabel(date: Date, ianaTimezone: string): string {
  const preset = AFRICAN_TIMEZONES.find((t) => t.iana === ianaTimezone)
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: ianaTimezone,
      timeZoneName: "short",
    }).formatToParts(date)
    const tzName = parts.find((p) => p.type === "timeZoneName")?.value
    if (tzName && !tzName.startsWith("GMT") && !tzName.startsWith("UTC")) {
      return tzName
    }
    if (preset) return preset.abbr
    return tzName || ianaTimezone
  } catch {
    return preset?.abbr || ianaTimezone
  }
}

export function getTimezoneCityLabel(ianaTimezone: string): string {
  const preset = AFRICAN_TIMEZONES.find((t) => t.iana === ianaTimezone)
  if (preset) return preset.city
  const seg = ianaTimezone.split("/").pop() || ianaTimezone
  return seg.replace(/_/g, " ")
}

export function formatTimeInZone(date: Date, ianaTimezone: string): string {
  const tz = isValidIanaTimezone(ianaTimezone) ? ianaTimezone : DEFAULT_HOST_TIMEZONE
  const timeStr = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date)
  const label = getTimezoneShortLabel(date, tz)
  return `${timeStr} ${label}`
}

export function formatDateTimeInZone(date: Date, ianaTimezone: string): string {
  const tz = isValidIanaTimezone(ianaTimezone) ? ianaTimezone : DEFAULT_HOST_TIMEZONE
  const datePart = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date)
  return `${datePart}, ${formatTimeInZone(date, tz)}`
}

/**
 * Formats a schedule preview string such as:
 * "Starts 4:00 PM WAT (3:00 PM in Accra)"
 */
export function formatSchedulePreview(
  utcDate: Date,
  hostTimezone: string,
  viewerTimezone?: string
): string {
  const hostFormatted = formatTimeInZone(utcDate, hostTimezone)
  const compareTz =
    viewerTimezone && viewerTimezone !== hostTimezone
      ? viewerTimezone
      : hostTimezone === "Africa/Lagos"
        ? "Africa/Accra"
        : "Africa/Lagos"

  const compareTime = new Intl.DateTimeFormat("en-US", {
    timeZone: compareTz,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(utcDate)
  const compareCity = getTimezoneCityLabel(compareTz)

  return `Starts ${hostFormatted} (${compareTime} in ${compareCity})`
}
