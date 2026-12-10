import { isIsoDate, isUuid } from "@/lib/digitalRecords";
import { isRecord } from "@/app/api/utils/hmrcValidation";

export function isDetailsResponse(value: unknown): value is {
  foreignPropertyDetails: { propertyId: string; countryCode: string }[];
} {
  const seen = new Set<string>();
  return isRecord(value) && Array.isArray(value.foreignPropertyDetails)
    && value.foreignPropertyDetails.every((item: unknown) => {
      if (!isRecord(item) || !isUuid(item.propertyId)
        || typeof item.propertyName !== "string" || !item.propertyName.trim() || item.propertyName.length > 105
        || typeof item.countryCode !== "string" || !/^[A-Z]{3}$/.test(item.countryCode)
        || typeof item.submittedOn !== "string" || Number.isNaN(Date.parse(item.submittedOn))) return false;
      const id = item.propertyId.toLowerCase();
      if (seen.has(id)) return false;
      seen.add(id);
      if ((item.endDate === undefined) !== (item.endReason === undefined)) return false;
      return item.endDate === undefined || (isIsoDate(item.endDate)
        && typeof item.endReason === "string"
        && ["no-longer-renting-property-out", "disposal", "added-in-error", "cessation"].includes(item.endReason));
    });
}
