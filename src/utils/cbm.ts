import { CalcDecimal, calculateUnitBoxCbmDecimal } from '../core/calculator';
import type { CbmPackageEntry } from '../types/cargo';

export function calculateUnitBoxCbm(lengthCm: number, widthCm: number, heightCm: number): number {
  return calculateUnitBoxCbmDecimal(lengthCm, widthCm, heightCm).toNumber();
}

export function calculateEntryTotalCbm(
  entry: Pick<CbmPackageEntry, 'lengthCm' | 'widthCm' | 'heightCm' | 'boxCount'>
): number {
  if (!Number.isFinite(entry.boxCount) || entry.boxCount <= 0) {
    return 0;
  }
  const unit = calculateUnitBoxCbmDecimal(entry.lengthCm, entry.widthCm, entry.heightCm);
  return unit.mul(entry.boxCount).toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toNumber();
}

export function calculateEntryTotalUnits(
  entry: Pick<CbmPackageEntry, 'boxCount' | 'unitsPerBox'>
): number | null {
  if (entry.unitsPerBox === null || !Number.isFinite(entry.unitsPerBox) || entry.unitsPerBox <= 0) {
    return null;
  }
  return new CalcDecimal(entry.boxCount).mul(entry.unitsPerBox).toNumber();
}

export function sumEntriesCbm(entries: CbmPackageEntry[]): number {
  const total = entries.reduce((sum, entry) => {
    if (!Number.isFinite(entry.boxCount) || entry.boxCount <= 0) {
      return sum;
    }
    const unit = calculateUnitBoxCbmDecimal(entry.lengthCm, entry.widthCm, entry.heightCm);
    return sum.plus(unit.mul(entry.boxCount));
  }, new CalcDecimal(0));

  return total.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toNumber();
}

export function sumEntriesBoxes(entries: CbmPackageEntry[]): number {
  return entries.reduce((sum, entry) => sum + (Number.isFinite(entry.boxCount) ? entry.boxCount : 0), 0);
}
