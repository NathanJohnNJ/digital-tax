import Link from 'next/link';

export default async function Page() {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center p-2 sm:p-3 bg-neutral-75 border-2 border-neutral-500 rounded-2xl text-slate-700">
      <div className="flex flex-col items-center p-4 sm:p-8 w-full bg-white rounded-xl shadow-2xl">
        <h2 className="text-center font-extrabold text-3xl sm:text-5xl">Digital Tax</h2>
        <h2 className="text-center font-extrabold text-3xl sm:text-5xl">Privacy Policy</h2>

        <div className="pt-6 max-w-5xl">
          <p className="ml-2">
            This Privacy Policy explains how NJTD (developer: <strong>Nathan John</strong>) collects, uses, stores, and shares personal data when you use the Digital Tax web application (“Digital Tax”, “the App”) available at <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://tax.njtd.xyz">https://tax.njtd.xyz</Link>. It also explains your rights under UK data protection law.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Controller</h3>
          <p className="ml-2">
            The data controller for Digital Tax is <strong>Nathan John</strong> trading as <strong>NJTD</strong>. Our main website is <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://njtd.xyz">https://njtd.xyz</Link>.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Contact</h3>
          <p className="ml-2">
            For privacy enquiries, data access requests, or to exercise your rights, contact: <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="mailto:dt@njtd.xyz?subject=Digital%20Tax%20-%20Privacy%20enquiry">dt@njtd.xyz</Link>.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Personal Data We Collect</h3>
          <p className="ml-2">
            We collect and process the following categories of personal data:
          </p>
          <ul className="ml-6 list-disc">
            <li><strong>Account and authentication data:</strong> email address, name (if provided), authentication identifiers processed by <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://auth0.com/" rel="noreferrer" target="_blank">Auth0</Link>.</li>
            <li><strong>Identifiers and HMRC authorisation:</strong> your National Insurance number and HMRC business identifiers are stored with your app account. HMRC OAuth tokens are encrypted by the application before database storage and are not returned to browser code or CSV exports.</li>
            <li><strong>Digital tax records and submission evidence:</strong> records you enter or import, including dates, categories, original and GBP amounts, currency-conversion details, descriptions, foreign-property identifiers, edits, archive events and import outcomes. We also store relevant quarterly and annual submission payloads, record-version snapshots, outcomes, and safe HMRC status/correlation metadata so you can review what was sent.</li>
            <li><strong>HMRC information:</strong> authorised requests retrieve business and tax information needed to display your account and prepare submissions. Business identifiers and the HMRC responses required as submission evidence may be stored as described above; the app does not fetch or store information for unrelated purposes.</li>
            <li><strong>Technical and fraud-prevention data:</strong> browser, device, connection and request information may be used to construct HMRC fraud-prevention headers and may be sent to HMRC with your request. Hosting and network providers may also process standard connection logs. Application error logs are designed not to include OAuth tokens or full record/submission payloads.</li>
          </ul>

          <h3 className="font-bold text-2xl mt-6 mb-1">How We Obtain Data</h3>
          <p className="ml-2">
            Account information and digital records are supplied by you, including through CSV import. HMRC business and submission information is retrieved only after authorisation and relevant submission instructions. Authentication is handled by <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://auth0.com/" rel="noreferrer" target="_blank">Auth0</Link>; database storage is provided by <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://supabase.com/" rel="noreferrer" target="_blank">Supabase</Link>. NJTD also maintains an encrypted database-backup repository on separate USB media; it is not an off-site Supabase backup service.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Processing Inventory</h3>
          <p className="ml-2">
            The application stores identity and authentication records (name, email and Auth0 subject), saved NI numbers, encrypted HMRC access/refresh tokens, HMRC business identifiers and synchronised business details. Digital records include date, income/expense category, original amount and currency, GBP amount, exchange-rate provenance, optional description and foreign-property identifiers. The app also stores record versions and history, CSV batch outcomes, quarterly/annual/BSAS payload evidence and safe HMRC status/correlation metadata. Technical request data may be used at the server boundary to construct HMRC fraud-prevention headers; those values are not to be copied into ordinary application logs.
          </p>
          <p className="ml-2 mt-2">
            The intended purposes are account authentication, delivery of the record workspace and exports, HMRC authorisation and the submissions the user instructs, security, support and compliance. Personal data may be provided by the user, their authorised HMRC requests, identity-provider metadata, or server/platform connection data. It is not used for advertising.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Purposes and Legal Bases for Processing</h3>
          <p className="ml-2">
            We process personal data for the following purposes and legal bases:
          </p>
          <ul className="ml-6 list-disc">
            <li><strong>Providing the service:</strong> creating and managing your account, keeping your records, linking to <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://gov.uk/" rel="noreferrer" target="_blank">HMRC</Link>, and preparing or submitting updates when you instruct the App. <em>Legal basis:</em> contract performance and, where processing goes beyond what is necessary for the service, the applicable legitimate interests or consent basis identified in a controller review.</li>
            <li><strong>Authentication and security:</strong> to authenticate users and protect accounts. <em>Legal basis:</em> legitimate interests (security) and contract performance.</li>
            <li><strong>Compliance and legal obligations:</strong> to comply with legal obligations where applicable. <em>Legal basis:</em> legal obligation.</li>
            <li><strong>Cookies and analytics:</strong> where we use cookies or analytics, we rely on consent for non-essential cookies. You can withdraw consent at any time. <em>Legal basis:</em> consent.</li>
          </ul>

          <h3 className="font-bold text-2xl mt-6 mb-1">Sharing and Third Parties</h3>
          <p className="ml-2">
            We share personal data only as necessary to provide the App:
          </p>
          <ul className="ml-6 list-disc">
            <li><strong><Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://auth0.com/" rel="noreferrer" target="_blank">Auth0</Link></strong> — authentication provider; processes authentication data on our behalf.</li>
            <li><strong><Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://supabase.com/" rel="noreferrer" target="_blank">Supabase</Link></strong> — database provider; the configured project is in the London (`eu-west-2`) region and stores account, digital-record and submission evidence. Encrypted database backups are stored separately.</li>
            <li><strong><Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://gov.uk/" rel="noreferrer" target="_blank">HMRC</Link></strong> — we access HMRC data only with your authorisation via the official MTD APIs and submit returns/updates when you instruct the App to do so.</li>
            <li>Other service providers where required for operation, security, or legal compliance (e.g., hosting, monitoring). We require processors to implement appropriate safeguards and process data only on our instructions.</li>
          </ul>

          <h3 className="font-bold text-2xl mt-6 mb-1">International Transfers</h3>
          <p className="ml-2">
            The Supabase database is configured in London (`eu-west-2`). The Auth0 tenant is configured for the UK-1 region. The primary application/backup host is operated in the UK. Other providers, including network or support providers, may process data in other locations. Where data leaves the UK or an otherwise protected location, the controller must apply the applicable transfer assessment or safeguards. Contact us for current provider and transfer details.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Data Retention</h3>
          <p className="ml-2">
            Digital records, their history and submission evidence remain available while the account is active; archiving does not erase them. CSV exports are generated on request and are not retained as hosted downloads. The exported file remains only in the location chosen by you and is not assigned an app-side download-expiry period.
          </p>
          <p className="ml-2 mt-2">
            <strong>Account closure:</strong> this is an operator-assisted, identity-verified process, not an immediate self-service deletion. Before closing an account, download an unfiltered CSV export and contact <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="mailto:dt@njtd.xyz?subject=Digital%20Tax%20-%20Account%20closure%20or%20deletion%20request">dt@njtd.xyz</Link>. <strong>Policy default:</strong> once identity and any outstanding account instructions are verified, the active live database account and its associated records, history and encrypted HMRC tokens will be deleted unless a separately confirmed legal, regulatory or dispute hold requires their retention. We will not delete evidence you need us to preserve while handling a pending request or dispute. The operator aims to acknowledge and complete eligible requests within 30 calendar days of verification. We do not promise that this deadline is a legal maximum or that every request can be completed where a verified statutory or backup exception applies.
          </p>
          <p className="ml-2 mt-2">
            <strong>Backups and statutory records:</strong> encrypted database backups are separate copies, not live user data. The operator policy is to retain daily backup snapshots for 35 days, 8 weekly snapshots and 12 monthly snapshots, and to prune older snapshots. A closure deletion is therefore not expected to purge an older backup until that snapshot expires under the backup policy. If a backup is restored, the closure must be reapplied and recorded. This app policy does not replace the user’s independent tax-record-preservation obligation. GOV.UK guidance states a general five-year record-preservation period for sole-trader and landlord records, subject to the relevant tax year, submission deadline and HMRC late-return variation described in our record guide; this policy does not decide which tax records you must personally retain.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Security</h3>
          <p className="ml-2">
            We implement reasonable technical and organisational measures to protect personal data, including encryption in transit (HTTPS), secure authentication via <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://auth0.com/" rel="noreferrer" target="_blank">Auth0</Link>, and access controls for our <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="https://supabase.com/" rel="noreferrer" target="_blank">Supabase</Link> database. However, no system is completely secure; if a data breach affecting your personal data occurs, we will notify you and the Information Commissioner's Office (ICO) where required by law.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Your Rights</h3>
          <p className="ml-2">
            Under UK data protection law you have rights in relation to your personal data, including:
          </p>
          <ul className="ml-6 list-disc">
            <li>Right of access to the personal data we hold about you.</li>
            <li>Right to rectification of inaccurate or incomplete data.</li>
            <li>Right to erasure (right to be forgotten) in certain circumstances.</li>
            <li>Right to restriction of processing in certain circumstances.</li>
            <li>Right to data portability where processing is based on consent or contract and carried out by automated means.</li>
            <li>Right to object to processing based on legitimate interests.</li>
            <li>Right to withdraw consent where processing is based on consent (for example non-essential cookies).</li>
          </ul>
          <p className="ml-2">
            To exercise any of these rights, contact us at <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="mailto:dt@njtd.xyz?subject=Digital%20Tax%20-%20Data%20Subject%20Request">dt@njtd.xyz</Link>. You also have the right to lodge a complaint with the Information Commissioner's Office (ICO) if you believe your rights have been violated.
          </p>
          <p className="ml-2 mt-2">
            We will verify identity before changing or deleting account data. Access/export requests use the unfiltered CSV export or a structured response where appropriate, and are handled without undue delay and within the UK GDPR one-month timeframe subject to the lawful clarification and extension rules. Correction requests use the account's record-history workflow where the data is an in-app record; we retain submission evidence and explain the correction as a later applicable update rather than rewriting an earlier submission. Deletion and restriction requests are reviewed for statutory tax-record, legal-dispute and backup exceptions; where restriction is appropriate, processing is limited while the account remains identifiable. These exceptions are case-specific and are not an automatic unlimited retention period.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Children</h3>
          <p className="ml-2">
            Digital Tax is intended for use by adults. We do not knowingly collect personal data from children under 16. If you believe we have collected data from a child, contact us and we will take steps to delete it.
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Changes to this Policy</h3>
          <p className="ml-2">
            We may update this Privacy Policy from time to time. We will publish the updated policy on this page. Continued use of the App after changes are posted constitutes acceptance of the updated policy.
          </p>

          <p className="ml-2 mt-6">
            <strong>Last updated:</strong> <span className="underline font-semibold">13/12/2026</span>
          </p>

          <h3 className="font-bold text-2xl mt-6 mb-1">Contact</h3>
          <p className="ml-2">
            For privacy questions or to exercise your rights, contact: <Link className="cursor-pointer font-semibold text-neutral-800 hover:underline hover:decoration-double hover:decoration-blue-600/80 hover:font-bold hover:text-neutral-600" href="mailto:dt@njtd.xyz?subject=Digital%20Tax%20-%20Privacy%20enquiry">dt@njtd.xyz</Link>.
          </p>
        </div>
      </div>
    </div>
  );
}
