const number = new Intl.NumberFormat("id-ID");
const seconds = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatNumber = (value: number) => number.format(value);
export const formatDuration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${seconds.format(ms / 1000)} detik`);
export const formatSeconds = (ms: number) => `${seconds.format(ms / 1000)} detik`;
