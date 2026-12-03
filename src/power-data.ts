/**
 * Publicly reported national electricity-system observations for Cuba.
 *
 * These are UNE national peak-hour forecasts as reproduced by elTOQUE.
 * They do not disclose how generation or outages are allocated to each
 * province, locality or circuit. They are contextual reference data only;
 * gameplay circuit dispatch continues to use separately labelled simulation
 * parameters configured by the world administrator.
 */
export type NationalPowerObservation = {
  date: string;
  peakAvailableMw: number;
  peakDemandMw: number;
  peakDeficitMw: number;
  forecastAffectedMw: number;
  sourceNote: string;
};

export const NATIONAL_POWER_OBSERVATIONS: NationalPowerObservation[] = [
  {
    date: "2026-11-28",
    peakAvailableMw: 1005,
    peakDemandMw: 2780,
    peakDeficitMw: 1775,
    forecastAffectedMw: 1805,
    sourceNote: "Previsión de pico publicada por UNE y reproducida por elTOQUE."
  },
  {
    date: "2026-11-29",
    peakAvailableMw: 1100,
    peakDemandMw: 2750,
    peakDeficitMw: 1650,
    forecastAffectedMw: 1680,
    sourceNote: "Previsión de pico publicada por UNE y reproducida por elTOQUE."
  },
  {
    date: "2026-11-30",
    peakAvailableMw: 1090,
    peakDemandMw: 2850,
    peakDeficitMw: 1760,
    forecastAffectedMw: 1790,
    sourceNote: "Previsión de pico publicada por UNE y reproducida por elTOQUE."
  },
  {
    date: "2026-12-01",
    peakAvailableMw: 1058,
    peakDemandMw: 2780,
    peakDeficitMw: 1722,
    forecastAffectedMw: 1752,
    sourceNote: "Previsión de pico publicada por UNE y reproducida por elTOQUE."
  },
  {
    date: "2026-12-02",
    peakAvailableMw: 1135,
    peakDemandMw: 2800,
    peakDeficitMw: 1665,
    forecastAffectedMw: 1695,
    sourceNote: "Actualización del 2 de diciembre de 2026: previsión de pico, no medición continua."
  }
];

export const NATIONAL_POWER_SOURCE = {
  name: "elTOQUE, a partir del parte diario de la Unión Eléctrica (UNE)",
  url: "https://eltoque.com/apagon-en-cuba",
  dataUrl: "https://elalambique.net/datos/",
  retrievedOn: "2026-12-02",
  caveat: "El SEN publica cifras nacionales de disponibilidad y demanda en horas de referencia, pero no publica un calendario completo de cortes ni la asignación exacta de MW por provincia, localidad o circuito. Estas cifras no deben repartirse artificialmente entre territorios."
} as const;
