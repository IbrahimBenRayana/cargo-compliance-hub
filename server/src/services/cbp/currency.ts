/**
 * CBP certified currency rates (audit ENG-02, BNA-04).
 *
 * %R broadcasts arrive unsolicited on our outbound queue; the dispatcher
 * stores every rate. Native entries convert foreign invoice values to USD
 * with the certified rate for the date of exportation (19 CFR 159.32),
 * never with a user-typed rate.
 *
 * Rate direction: the %R chapter does not say whether a rate is dollars per
 * unit or units per dollar, and the Federal Reserve quotes most currencies
 * as units per dollar but EUR/GBP/AUD/NZD as dollars per unit. Only
 * directions proven in CERT are converted (EUR: scenario 045, EUR 5,000 x
 * 1.1592 = $5,796 accepted); any other foreign currency is refused rather
 * than sent with a guessed value. Add a currency here only once proven.
 */
import { prisma } from '../../config/database.js';
import { parseCurrencyUpdateBatch } from '../../abi-engine/apps/currency/updateParser.js';
import type { AbiDocumentBody } from '../abi/types.js';
import type { InboundHandler } from './dispatcher.js';

/** Currencies whose CBP rate is applied as USD = amount x rate (proven in CERT). */
const MULTIPLY_VERIFIED = new Set(['EUR']);

export class CurrencyConversionError extends Error {
  readonly code = 'CURRENCY_NOT_CONVERTIBLE';
}

/**
 * Is this row CBP's rate for the date? A weekend or holiday takes the last
 * business day's daily rate, and a quarterly rate covers its own quarter. An
 * older row means broadcasts are missing, not that the rate still holds.
 */
const DAILY_GAP_DAYS = 7;
function coversDate(row: { rateDate: Date; indicator: string }, date: Date): boolean {
  if (row.indicator === 'Q') {
    const quarter = (d: Date) => d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3);
    return quarter(row.rateDate) === quarter(date);
  }
  return date.getTime() - row.rateDate.getTime() <= DAILY_GAP_DAYS * 86_400_000;
}

export interface CurrencyConversion {
  currency: string;
  amount: number;
  usd: number;
  rate: number;
  rateDate: string;
  indicator: string;
}

const isoDate = (yyyymmdd: string) => new Date(`${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}T00:00:00Z`);

/**
 * A copy of the entry with every foreign line value converted to USD, plus
 * the conversions applied (for the audit trail). Throws when a currency is
 * not convertible, CBP has published no rate for the date, or a line's
 * currency is not its invoice's (euros would go out as dollars). The
 * exchangeRate stored on a draft is never used.
 */
export async function convertInvoiceValuesToUsd(body: AbiDocumentBody): Promise<{ body: AbiDocumentBody; conversions: CurrencyConversion[] }> {
  const copy = JSON.parse(JSON.stringify(body)) as AbiDocumentBody;
  const conversions: CurrencyConversion[] = [];
  let invoiceNumber = 0;
  for (const manifest of copy.manifest ?? []) {
    for (const invoice of manifest.invoices ?? []) {
      invoiceNumber += 1;
      const onDate = (invoice as { exportDate?: string }).exportDate || copy.dates?.importDate;
      for (const [i, item] of (invoice.items ?? []).entries()) {
        const currency = (item.values?.currency || 'USD').toUpperCase();
        const invoiceCurrency = (invoice.currency || currency).toUpperCase();
        if (invoiceCurrency !== currency) {
          throw new CurrencyConversionError(
            `Invoice ${invoiceNumber} is in ${invoiceCurrency} but its line ${i + 1} is in ${currency}. Use one currency for the invoice and its lines.`,
          );
        }
        if (currency === 'USD') continue;
        if (!MULTIPLY_VERIFIED.has(currency)) {
          throw new CurrencyConversionError(
            `Invoices in ${currency} cannot be converted automatically yet; enter the value in US dollars.`,
          );
        }
        if (!onDate) throw new CurrencyConversionError('An export or import date is needed to convert the invoice currency.');
        // CBP broadcasts one rate per currency and day, the one that governs it: the
        // quarter's, or the day's when that differs by 5% or more (19 CFR 159.34).
        const row = await prisma.cbpCurrencyRate.findFirst({
          where: { currencyCode: currency, indicator: { in: ['D', 'Q'] }, rateDate: { lte: isoDate(onDate) } },
          // D before Q if a date ever holds both: the day's rate governs (19 CFR 159.34).
          orderBy: [{ rateDate: 'desc' }, { indicator: 'asc' }],
        });
        if (!row || !coversDate(row, isoDate(onDate))) {
          throw new CurrencyConversionError(`There is no ${currency} rate from CBP for ${isoDate(onDate).toISOString().slice(0, 10)}. Enter the values in US dollars, or try again once CBP publishes it.`);
        }
        const rate = Number(row.rate);
        const amount = item.values.totalValueOfGoods;
        const usd = Math.round(amount * rate * 100) / 100;
        item.values = { ...item.values, currency: 'USD', exchangeRate: 1, totalValueOfGoods: usd };
        conversions.push({ currency, amount, usd, rate, rateDate: row.rateDate.toISOString().slice(0, 10), indicator: row.indicator });
      }
    }
  }
  return { body: copy, conversions };
}

/** Dispatcher handler: store the rates of a %R broadcast. */
export const currencyRateHandler: InboundHandler = async (row) => {
  if (row.application !== '%R') return null;
  const rates = parseCurrencyUpdateBatch(row.lines);
  if (rates.length > 0) {
    await prisma.cbpCurrencyRate.createMany({
      data: rates.map((r) => ({
        countryCode: r.countryCode,
        currencyCode: r.currencyCode,
        rateDate: isoDate(r.rateDate),
        rate: r.rate,
        indicator: r.indicator,
        remarks: r.remarks?.slice(0, 50),
        inboundMessageId: row.id,
      })),
      skipDuplicates: true,
    });
  }
  return { entityType: 'currency_rate', entityId: row.id, parsed: { rates } };
};
