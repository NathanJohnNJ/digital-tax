'use client';
import { ReactElement, useState } from "react";
import YearEnd from './obligations/YearEnd';
import Quarterly from './obligations/Quarterly';
import QuarterlyType from './obligations/QuarterlyType';
import Link from 'next/link';

export default function Obligations(props: any){
  const { businessId, nino, businessType } = props;
  const [ year, setYear ] = useState("2018-19")

  const options: Array<ReactElement> = [];
  const thisYear = new Date().getFullYear();
  for(let year = 2018; year <= thisYear; year++){
    const taxYear = `${year}-${String(year + 1).slice(-2)}`
    options.push(<option key={year} className="" value={taxYear}>{taxYear}</option>)
  }
  const start = Number(year.slice(0, 4));
  const standardPeriods = [
    [`${start}-04-06`, `${start}-07-05`],
    [`${start}-07-06`, `${start}-10-05`],
    [`${start}-10-06`, `${start + 1}-01-05`],
    [`${start + 1}-01-06`, `${start + 1}-04-05`],
  ];
  const calendarPeriods = [
    [`${start}-04-01`, `${start}-06-30`],
    [`${start}-07-01`, `${start}-09-30`],
    [`${start}-10-01`, `${start}-12-31`],
    [`${start + 1}-01-01`, `${start + 1}-03-31`],
  ];
  
  return (
    <div className="border-2 border-blue-400 shadow-2xl rounded-2xl p-4 mt-6 flex flex-col justify-self-start bg-linear-to-tr from-gray-200 to-40% to-gray-50">
      <h3 className="font-extrabold text-2xl text-center mb-2">Obligations</h3>
      <label className="flex flex-wrap items-center gap-2" htmlFor="taxYear">
        Please select a tax year to see your obligations:
        <select id="taxYear" name="taxYear" className="w-fit flex rounded-2xl border p-1" onChange={(e) => setYear(e.target.value)}>
          {options}
        </select>
      </label>
      <div className="flex flex-col mt-4 items-start justify-start">
        <h4 className="text-2xl font-bold -mb-4">Quarterly Obligations</h4>
        <Quarterly businessId={businessId} nino={nino} year={year} businessType={businessType}/>
      </div>
      <div className="">
        <h4 className="text-2xl font-bold -mb-4">Year End Obligations</h4>
        <YearEnd businessId={businessId} nino={nino} year={year} businessType={businessType}/>
      </div>
      {start >= 2025 && <QuarterlyType key={`${businessId}:${year}`} nino={nino} businessId={businessId} taxYear={year} />}
      {start >= 2025 && (
        <div className="mt-4 rounded-lg border border-blue-300 bg-white/60 p-4">
          <h4 className="text-xl font-bold text-gray-900">Stateful Sandbox testing</h4>
          <p className="my-3 text-sm text-gray-700">These standard-period links are not HMRC obligations. Use them only when the test business has standard 6 April reporting periods. HMRC validates the selected dates and test setup.</p>
          <div className="flex flex-wrap gap-3">
            {standardPeriods.map(([startDate, endDate], index) => <Link key={endDate} href={{ pathname: '/account/quarterly', query: { nino, businessId, taxYear: year, ...(businessType && { businessType }), startDate, endDate } }} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Quarter {index + 1}</Link>)}
            <Link href={{ pathname: '/account/taxReturn', query: { nino, businessId, ...(businessType && { businessType }), startDate: `${start}-04-06`, endDate: `${start + 1}-04-05` } }} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Year-end review</Link>
          </div>
          <p className="my-3 text-sm text-gray-700">Calendar navigation below is also not an obligation or an election. Check the HMRC choice and the cumulative start date, including transition rules, before submission.</p>
          <div className="flex flex-wrap gap-3">
            {calendarPeriods.map(([startDate, endDate], index) => <Link key={endDate} href={{ pathname: '/account/quarterly', query: { nino, businessId, taxYear: year, ...(businessType && { businessType }), startDate, endDate } }} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Calendar quarter {index + 1}</Link>)}
          </div>
        </div>
      )}
    </div>
  )
}