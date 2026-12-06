export type HouseholdElectricityMeterState = {
  billingPeriod: string;
  periodConsumptionKwh: number;
  cumulativeConsumptionKwh: number;
  lastSettledAt: string;
};

export type HouseholdElectricityMeterSettlement = HouseholdElectricityMeterState & {
  consumedKwh: number;
  elapsedHours: number;
};

export const HOUSEHOLD_BASE_LOAD_KW = 0.18;
export const HOUSEHOLD_MAX_SETTLEMENT_HOURS = 12;

/**
 * Small fictional household baseload (fridge, standby devices and lighting).
 * It is an in-game meter, not a measurement of a real dwelling.
 * Long gaps between reads are capped so a returning player is not charged
 * for days in which the simulation could not observe local power availability.
 */
export function settleHouseholdElectricityMeter(
  previous: HouseholdElectricityMeterState,
  electricityAvailable: boolean,
  settledAt: string,
  averageLoadKw = HOUSEHOLD_BASE_LOAD_KW
): HouseholdElectricityMeterSettlement {
  const currentMs = Date.parse(settledAt);
  const previousMs = Date.parse(previous.lastSettledAt);
  const elapsedHours = Number.isFinite(currentMs) && Number.isFinite(previousMs)
    ? Math.min(HOUSEHOLD_MAX_SETTLEMENT_HOURS, Math.max(0, (currentMs - previousMs) / 3_600_000))
    : 0;
  const safeLoadKw = Number.isFinite(averageLoadKw) ? Math.max(0, averageLoadKw) : 0;
  const consumedKwh = electricityAvailable
    ? roundKwh(elapsedHours * safeLoadKw)
    : 0;
  const billingPeriod = Number.isFinite(currentMs)
    ? new Date(currentMs).toISOString().slice(0, 7)
    : previous.billingPeriod;
  const samePeriod = billingPeriod === previous.billingPeriod;

  return {
    billingPeriod,
    periodConsumptionKwh: roundKwh((samePeriod ? previous.periodConsumptionKwh : 0) + consumedKwh),
    cumulativeConsumptionKwh: roundKwh(previous.cumulativeConsumptionKwh + consumedKwh),
    lastSettledAt: new Date(Number.isFinite(currentMs) ? currentMs : Date.now()).toISOString(),
    consumedKwh,
    elapsedHours
  };
}

function roundKwh(value: number): number {
  return Math.round(Math.max(0, value) * 1_000_000) / 1_000_000;
}
