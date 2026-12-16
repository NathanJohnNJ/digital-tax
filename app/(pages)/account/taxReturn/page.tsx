
import AnnualSummary from '@/app/components/ui/account/taxReturn/AnnualSummary';
import BusinessSourceSummary from '@/app/components/ui/account/taxReturn/BusinessSourceSummary';
import AccountingType from '@/app/components/ui/account/taxReturn/AccountingType';
import PropertyAnnualSummary from '@/app/components/ui/account/taxReturn/PropertyAnnualSummary';
import Losses from '@/app/components/ui/account/taxReturn/Losses';
import { isIsoDate } from '@/app/api/utils/hmrcValidation';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { nino, businessId, startDate, endDate, businessType } = await searchParams;
  const firstValue = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const selectedType = firstValue(businessType) ?? 'self-employment';
  const selectedEnd = firstValue(endDate);
  const selectedNino = firstValue(nino);
  const selectedBusiness = firstValue(businessId);
  const endYear = selectedEnd && isIsoDate(selectedEnd) ? Number(selectedEnd.slice(0, 4)) : undefined;
  const startYear = endYear === undefined ? undefined : selectedEnd!.slice(5) >= '04-06' ? endYear : endYear - 1;
  const taxYear = startYear === undefined ? undefined : `${startYear}-${String(startYear + 1).slice(-2)}`;

  return (
    <div className="min-w-0 flex-1 p-2 sm:p-3 bg-sky-75 border-2 border-blue-500 rounded-2xl">
      <div className="w-full rounded-2xl bg-white p-3 sm:p-6 flex flex-col">
        <h1 className="text-3xl sm:text-4xl font-extrabold text-gray-900 mt-6 text-center">End of year tax return</h1>
        {selectedType === 'self-employment' && <AnnualSummary
          key={`self-annual:${selectedNino}:${selectedBusiness}:${firstValue(startDate)}:${selectedEnd}`}
          nino={firstValue(nino)}
          businessId={firstValue(businessId)}
          startDate={firstValue(startDate)}
          endDate={firstValue(endDate)}
        />}
        {(selectedType === 'uk-property' || selectedType === 'foreign-property')
          && selectedNino && selectedBusiness && taxYear && startYear !== undefined && startYear >= 2025 && (
            <PropertyAnnualSummary key={`property-annual:${selectedNino}:${selectedBusiness}:${selectedType}:${taxYear}`} nino={selectedNino}
              businessId={selectedBusiness} businessType={selectedType} taxYear={taxYear} />
          )}
        {(selectedType === 'self-employment' || selectedType === 'uk-property' || selectedType === 'foreign-property')
          && selectedNino && selectedBusiness && taxYear && startYear !== undefined && startYear >= 2025 && (
            <AccountingType key={`accounting-type:${selectedNino}:${selectedBusiness}:${taxYear}`} nino={selectedNino} businessId={selectedBusiness} taxYear={taxYear} />
          )}
        {(selectedType === 'self-employment' || selectedType === 'uk-property' || selectedType === 'foreign-property')
          && selectedNino && selectedBusiness && taxYear && startYear !== undefined && startYear >= 2025 && (
            <BusinessSourceSummary key={`bsas:${selectedNino}:${selectedBusiness}:${selectedType}:${taxYear}`} nino={selectedNino} businessId={selectedBusiness} businessType={selectedType} taxYear={taxYear} />
          )}
        {(selectedType === 'self-employment' || selectedType === 'uk-property' || selectedType === 'foreign-property')
          && selectedNino && selectedBusiness && taxYear && (
            <Losses key={`losses:${selectedNino}:${selectedBusiness}:${taxYear}`} nino={selectedNino} businessId={selectedBusiness} taxYear={taxYear} />
          )}
      </div>
    </div>
  )
}