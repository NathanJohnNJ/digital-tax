'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { buildClientPayload } from '@/client/fraud/clientData';
import type { QuarterlyObligations } from '@/lib/types/hmrc';
import { formatDisplayDate } from '@/app/api/utils/ukTaxYear';

type QuarterlyProps = {
  businessId: string
  nino: string
  year: string
  businessType?: string
}

export default function Quarterly(props: QuarterlyProps){
  const { businessId, nino, year, businessType } = props;
  const [ quarterlyObligations, setQuarterlyObligations ] = useState<QuarterlyObligations>();
  const [ error, setError ] = useState<string>();

  useEffect(() => {
    let active = true;
    setQuarterlyObligations(undefined);
    setError(undefined);

    async function getQuarterlyObligations(){
      try {
        const clientData = await buildClientPayload();
        if (!active) return;
        const req = await fetch(`/api/hmrc/userRestrictedAuth/obligations/quarterly`, {
          method: 'POST',
          body: JSON.stringify({
            nino: nino,
            businessId: businessId,
            clientData: clientData,
            taxYear: year,
            ...(businessType && { businessType })
          })
        });
        if (!req.ok) {
          let message = 'Unable to load quarterly obligations. Please try again.';
          if (req.status === 404) {
            let code: unknown;
            try {
              const body = await req.json();
              code = body?.details?.code;
            } catch {
              // A missing or malformed error body does not establish why it failed.
            }
            if (code === 'NO_OBLIGATIONS_FOUND') {
              message = 'HMRC Sandbox returned no obligations for these filters. This does not confirm whether the business has obligations.';
            } else if (code === 'MATCHING_RESOURCE_NOT_FOUND') {
              message = 'HMRC Sandbox could not find the requested income source in this scenario. This does not confirm whether the business has obligations.';
            } else {
              message = 'The quarterly obligations request returned HTTP 404. This does not confirm whether the business has obligations.';
            }
          }
          if (active) setError(message);
          return;
        }
        const obligations = await req.json() as QuarterlyObligations;
        if (active) setQuarterlyObligations(obligations);
      } catch (error) {
        if (active) {
          console.error('Unable to load quarterly obligations', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
          setError('Unable to load quarterly obligations. Please try again.');
        }
      }
    }
    getQuarterlyObligations();
    return () => { active = false; };
  }, [year, nino, businessId, businessType])

  return(
    <div className="">
      <p className="my-3 text-sm text-gray-700">HMRC Sandbox uses simulated quarterly obligations with fixed test business IDs. They may not match your stateful test business or its submission history. Check reporting dates and obligations separately; the navigation links below are not obligations.</p>
      {error && <p role="alert">{error}</p>}
      { quarterlyObligations &&
        <div className="p-2 m-4 flex flex-col">
          {quarterlyObligations.obligations.every((business) => business.obligationDetails.length === 0) && <p>No quarterly obligations were returned in this Sandbox response. This does not confirm whether the business has obligations.</p>}
          {quarterlyObligations.obligations.flatMap((business) => business.obligationDetails).map((obligation) => (
            <div key={`${obligation.periodStartDate}-${obligation.periodEndDate}`} className="flex items-center justify-between gap-3 border-b border-sky-100 py-4">
              <div className="mr-4">
                <h5 className="font-semibold">
                  {formatDisplayDate(obligation.periodStartDate)} to {formatDisplayDate(obligation.periodEndDate)}
                </h5>
                <p className="text-sm text-gray-600">Due {formatDisplayDate(obligation.dueDate)}</p>
              </div>
              {obligation.status === 'fulfilled' ? (
                <p className="font-extrabold text-green-700 px-2 text-right">
                  Fulfilled{obligation.receivedDate && ` on ${formatDisplayDate(obligation.receivedDate)}`}
                </p>
              ) : obligation.status === 'open' ? (
                <Link href={{
                  pathname: '/account/quarterly',
                  query: {
                    nino: nino,
                    businessId: businessId,
                    taxYear: year,
                    ...(businessType && { businessType }),
                    startDate: obligation.periodStartDate,
                    endDate: obligation.periodEndDate
                  }
                }} className="rounded-lg bg-linear-sky-600 px-2 py-2 text-sm text-center font-medium text-white bg-linear-to-tr from-blue-700 to-blue-400 hover:to-blue-500 hover:scale-105 shadow-xs hover:shadow-2xl text-nowrap">
                  Go To Quarterly updates
                </Link>
              ) : (
                <p className="font-medium capitalize">{obligation.status}</p>
              )}
            </div>
          ))}
        </div>
      }
    </div>
  )
}