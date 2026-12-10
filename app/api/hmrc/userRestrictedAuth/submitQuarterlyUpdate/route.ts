import { NextResponse } from 'next/server';

// Manual replacement totals cannot be linked to the source records. Use the
// reviewed record snapshot and explicit adjustment flow for every submission.
export async function POST() {
  return NextResponse.json({
    error: 'Manual replacement totals are not accepted. Review saved records and enter explained category adjustments before submitting.',
  }, { status: 410 });
}
