// deno-lint-ignore-file no-explicit-any
import { brandV2, renderReportPdf, reportBrand } from './report-pdf.ts'
import { renderSectionedPdf } from './report-pdf-v2.ts'

/** Any report → PDF: sectioned reports (content.version 2, migration 0021) in the client's layout, older ones as before. */
export async function renderReport(report: any, client: any, org: any): Promise<Uint8Array> {
  if (report?.content?.version === 2) return renderSectionedPdf(report, client, await brandV2(client, org), client?.report_settings || {})
  return renderReportPdf(report, client, await reportBrand(client))
}
