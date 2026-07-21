import type {
  RankingFormulaVersion,
  StandingColumnKey,
} from "./types";

function formatToDecimalPlaces(value: number, decimalPlaces: number) {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(decimalPlaces).replace(/\.?0+$/, "");
}

export function formatStandingCell(
  version: RankingFormulaVersion,
  key: StandingColumnKey,
  value: number
) {
  if (version === "legacy_v1") {
    return key === "S" ? String(Number(value.toFixed(6))) : String(value);
  }

  return formatToDecimalPlaces(value, 4);
}
