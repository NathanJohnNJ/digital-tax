import QuarterlyUpdates from '@/app/components/ui/account/updates/QuarterlyUpdates';
import PropertyQuarterlyUpdates from '@/app/components/ui/account/updates/PropertyQuarterlyUpdates';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { nino, businessId, startDate, endDate, incomeTransfer, businessType, taxYear } = (await searchParams);
  const firstValue = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const type = firstValue(businessType);

  return (
    <div className="min-w-0 flex-1 p-2 sm:p-3 bg-sky-75 border-2 border-blue-500 rounded-2xl">
      <div className="w-full rounded-2xl bg-white p-3 sm:p-6 flex flex-col">
        <h1 className="text-3xl sm:text-4xl font-extrabold text-gray-900 mt-6 text-center">Quarterly Updates</h1>
        {type === 'uk-property' || type === 'foreign-property' ? <PropertyQuarterlyUpdates
          key={`${firstValue(nino)}:${firstValue(businessId)}:${type}:${firstValue(startDate)}:${firstValue(endDate)}:${firstValue(taxYear)}`}
          nino={firstValue(nino)} businessId={firstValue(businessId)} businessType={type}
          startDate={firstValue(startDate)} endDate={firstValue(endDate)} selectedTaxYear={firstValue(taxYear)}
        /> : <QuarterlyUpdates
          nino={firstValue(nino)}
          businessId={firstValue(businessId)}
          startDate={firstValue(startDate)}
          endDate={firstValue(endDate)}
          selectedTaxYear={firstValue(taxYear)}
          incomeTransfer={firstValue(incomeTransfer) === '1'}
        />}
      </div>
    </div>
  )
}