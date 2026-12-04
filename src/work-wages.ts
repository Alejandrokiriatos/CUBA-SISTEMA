export type WorkShiftWage = {
  creditedHours: number;
  hourlyRateCents: number;
  paidCents: number;
};

export function calculateWorkShiftWage(salaryCentsMonthly: number, elapsedSeconds: number): WorkShiftWage {
  if (!Number.isSafeInteger(salaryCentsMonthly) || salaryCentsMonthly < 0) throw new RangeError("Invalid monthly salary");
  if (!Number.isSafeInteger(elapsedSeconds) || elapsedSeconds < 0) throw new RangeError("Invalid shift duration");
  const creditedHours = Math.min(8, Math.floor(elapsedSeconds / 60));
  const hourlyRateCents = Math.floor(salaryCentsMonthly / 160);
  return { creditedHours, hourlyRateCents, paidCents: hourlyRateCents * creditedHours };
}
