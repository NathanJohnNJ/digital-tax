export const HMRC_FEEDBACK_APIS = [
  'business-details-mtd',
  'obligations-mtd',
  'self-employment-business-mtd',
  'property-business-mtd',
  'business-source-adjustable-summary-mtd',
] as const;

export type HmrcFeedbackApi = typeof HMRC_FEEDBACK_APIS[number];

export function isHmrcFeedbackApi(value: unknown): value is HmrcFeedbackApi {
  return typeof value === 'string' && (HMRC_FEEDBACK_APIS as readonly string[]).includes(value);
}
