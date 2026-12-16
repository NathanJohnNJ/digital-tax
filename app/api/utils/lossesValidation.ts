import { isRecord, type JsonRecord } from "./hmrcValidation";

const MAX_AMOUNT = 99999999999.99;

function validAmount(value: unknown): value is number {
  return typeof value === "number"
    && Number.isFinite(value)
    && value >= 0
    && value <= MAX_AMOUNT
    && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
}

function exactKeys(value: JsonRecord, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function validateLossesSubmission(value: unknown): string | null {
  if (!isRecord(value)) return "Losses and claims must be a JSON object";
  if (!exactKeys(value, ["claims", "losses"])) return "The losses and claims request contains unsupported fields";

  let supplied = false;
  if (value.claims !== undefined) {
    if (!isRecord(value.claims)) return "claims must be an object";
    const claims = value.claims;
    if (!exactKeys(claims, ["carryBack", "carrySideways", "preferenceOrder", "carryForward"])) {
      return "The claims request contains unsupported fields";
    }
    if (claims.carryBack !== undefined) {
      if (!isRecord(claims.carryBack) || !exactKeys(claims.carryBack, ["previousYearGeneralIncome", "earlyYearLosses", "terminalLosses"])) {
        return "carryBack is invalid";
      }
      for (const [key, amount] of Object.entries(claims.carryBack)) {
        if (!validAmount(amount)) return `${key} must be a GBP amount from 0 to ${MAX_AMOUNT.toFixed(2)} with two decimal places`;
        supplied = true;
      }
    }
    if (claims.carrySideways !== undefined) {
      if (!isRecord(claims.carrySideways) || !exactKeys(claims.carrySideways, ["currentYearGeneralIncome"])) return "carrySideways is invalid";
      if (!validAmount(claims.carrySideways.currentYearGeneralIncome)) return "currentYearGeneralIncome must be a valid GBP amount";
      supplied = true;
    }
    if (claims.preferenceOrder !== undefined) {
      if (!isRecord(claims.preferenceOrder) || !exactKeys(claims.preferenceOrder, ["applyFirst"])
        || (claims.preferenceOrder.applyFirst !== "carry-sideways" && claims.preferenceOrder.applyFirst !== "carry-back")) {
        return "preferenceOrder.applyFirst must be carry-sideways or carry-back";
      }
      supplied = true;
    }
    if (claims.carryForward !== undefined) {
      if (!isRecord(claims.carryForward) || !exactKeys(claims.carryForward, ["currentYearLosses", "previousYearsLosses"])) return "carryForward is invalid";
      for (const [key, amount] of Object.entries(claims.carryForward)) {
        if (!validAmount(amount)) return `${key} must be a GBP amount from 0 to ${MAX_AMOUNT.toFixed(2)} with two decimal places`;
        supplied = true;
      }
    }
  }
  if (value.losses !== undefined) {
    if (!isRecord(value.losses) || !exactKeys(value.losses, ["broughtForwardLosses"])
      || !validAmount(value.losses.broughtForwardLosses)) {
      return "broughtForwardLosses must be a valid GBP amount";
    }
    supplied = true;
  }
  if (!supplied) return "At least one loss or claim amount or preference must be supplied";
  return null;
}
