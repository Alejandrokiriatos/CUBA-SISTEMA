/**
 * Provincial mobile-internet observations used to calibrate Cuba Drak's network
 * simulation. These are aggregate user-initiated tests, not an official census.
 *
 * Source snapshot: Cuba Internet Monitor / CubaPK provincial summary, rolling
 * 168-hour sample. The summary does not publish an exact measurement timestamp.
 * Values must always be shown with that limitation and their sample counts.
 */
export type ProvinceTelecomObservation = {
  provinceId: string;
  downloadMbps: number;
  uploadMbps: number;
  latencyMs: number;
  sampleCount: number;
};

export const PROVINCE_TELECOM_OBSERVATIONS: ProvinceTelecomObservation[] = [
  { provinceId: "pinar-del-rio", downloadMbps: 0.5, uploadMbps: 0.2, latencyMs: 380, sampleCount: 27 },
  { provinceId: "artemisa", downloadMbps: 0.3, uploadMbps: 0.4, latencyMs: 426, sampleCount: 38 },
  { provinceId: "la-habana", downloadMbps: 1.9, uploadMbps: 1.0, latencyMs: 346, sampleCount: 362 },
  { provinceId: "mayabeque", downloadMbps: 1.1, uploadMbps: 0.2, latencyMs: 470, sampleCount: 31 },
  { provinceId: "matanzas", downloadMbps: 1.5, uploadMbps: 0.9, latencyMs: 351, sampleCount: 56 },
  { provinceId: "cienfuegos", downloadMbps: 3.0, uploadMbps: 1.5, latencyMs: 332, sampleCount: 32 },
  { provinceId: "villa-clara", downloadMbps: 0.8, uploadMbps: 0.4, latencyMs: 421, sampleCount: 73 },
  { provinceId: "sancti-spiritus", downloadMbps: 1.5, uploadMbps: 0.8, latencyMs: 459, sampleCount: 43 },
  { provinceId: "ciego-de-avila", downloadMbps: 1.5, uploadMbps: 1.2, latencyMs: 308, sampleCount: 35 },
  { provinceId: "camaguey", downloadMbps: 2.3, uploadMbps: 1.5, latencyMs: 325, sampleCount: 61 },
  { provinceId: "las-tunas", downloadMbps: 1.7, uploadMbps: 1.2, latencyMs: 297, sampleCount: 26 },
  { provinceId: "holguin", downloadMbps: 1.8, uploadMbps: 1.4, latencyMs: 304, sampleCount: 84 },
  { provinceId: "granma", downloadMbps: 1.9, uploadMbps: 1.2, latencyMs: 322, sampleCount: 36 },
  { provinceId: "santiago-de-cuba", downloadMbps: 1.9, uploadMbps: 1.4, latencyMs: 329, sampleCount: 71 },
  { provinceId: "guantanamo", downloadMbps: 3.1, uploadMbps: 2.2, latencyMs: 312, sampleCount: 35 },
  { provinceId: "isla-de-la-juventud", downloadMbps: 0.4, uploadMbps: 0.3, latencyMs: 428, sampleCount: 26 }
];

export const TELECOM_OBSERVATION_SOURCE = {
  name: "Cuba Internet Monitor / CubaPK (resumen provincial)",
  url: "https://passionvaradero.com/en/internet-speed-cuba-by-province/",
  windowHours: 168,
  timestampNote: "La fuente indica una ventana móvil de 168 horas, pero no publica la hora exacta de cada medición.",
  limitations: "Pruebas agregadas iniciadas por usuarios; no representan cada hogar, barrio, operador ni momento del día."
} as const;

/**
 * A comparable gameplay calibration score (0-100), calculated only from the
 * measured download, upload and latency values. It is not a coverage percentage.
 */
export function calculateTelecomQualityScore(observation: ProvinceTelecomObservation): number {
  const download = Math.max(0, Math.min(100, observation.downloadMbps / 3.5 * 100));
  const upload = Math.max(0, Math.min(100, observation.uploadMbps / 2.5 * 100));
  const latency = Math.max(0, Math.min(100, (600 - observation.latencyMs) / 500 * 100));
  return Math.round(download * 0.55 + upload * 0.2 + latency * 0.25);
}

/**
 * Messages are tiny; measured Mbps alone would imply sub-second transfers.
 * The gameplay delay therefore models radio retries/congestion as an explicit
 * simulation penalty, while retaining measured latency as an input.
 */
export function calculateMessageSendDelayMs(
  observation: ProvinceTelecomObservation,
  hour = new Date().getHours()
): number {
  if (process.env.NODE_ENV === "test") return 0;
  const score = calculateTelecomQualityScore(observation);
  const eveningCongestion = hour >= 19 && hour <= 23 ? 1.35 : hour >= 7 && hour <= 9 ? 1.12 : 1;
  const base = 1_200 + observation.latencyMs * 1.4 + (100 - score) * 95;
  return Math.max(1_800, Math.min(25_000, Math.round(base * eveningCongestion)));
}
