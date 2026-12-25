const number = new Intl.NumberFormat("id-ID");
const seconds = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatNumber = (value: number) => number.format(value);
export const formatDuration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${seconds.format(ms / 1000)} detik`);
const precise = new Intl.NumberFormat("id-ID", { maximumSignificantDigits: 3 });
/** Tiga angka penting untuk nilai kecil, tanpa desimal untuk yang besar. */
export const formatPrecise = (value: number) => (value >= 100 ? number.format(Math.round(value)) : precise.format(value));
export const formatSeconds = (ms: number) => `${seconds.format(ms / 1000)} detik`;

const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short" });
const dayAndYear = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });

/** Jam saja untuk hari ini, selain itu dengan tanggalnya. */
export function formatWhen(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const time = clock.format(date).replace(".", ":");
  if (date.toDateString() === today.toDateString()) return time;
  const sameYear = date.getFullYear() === today.getFullYear();
  return `${(sameYear ? day : dayAndYear).format(date)} ${time}`;
}
