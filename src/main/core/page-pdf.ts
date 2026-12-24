import { app, type WebContents } from 'electron'
import { paperUsedIn } from '../../shared/paper'

/** As it would come out of a printer: with the page's own print styles, and without what is behind the text. */
export const pageAsPdf = (wc: WebContents): Promise<Buffer> =>
  wc.printToPDF({ pageSize: paperUsedIn(app.getLocaleCountryCode()), preferCSSPageSize: true, generateTaggedPDF: true })
