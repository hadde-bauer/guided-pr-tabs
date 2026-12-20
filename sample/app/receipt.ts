import { Quote, formatUsd, subtotalCents, taxCents, totalCents } from "./pricing";
import { Refund, totalRefundedCents } from "./refunds";
import { t, Locale } from "./i18n";

export interface ReceiptLine {
  label: string;
  amount: string;
  muted?: boolean;
}

export interface Receipt {
  tripId: string;
  lines: ReceiptLine[];
  total: string;
  refunded: string | null;
}

export function buildReceipt(tripId: string, quote: Quote, refunds: Refund[], locale: Locale = "en"): Receipt {
  const lines: ReceiptLine[] = [
    { label: t(locale, "fare"), amount: formatUsd(subtotalCents(quote)) },
    { label: t(locale, "tax"), amount: formatUsd(taxCents(quote)), muted: true },
  ];
  for (const refund of refunds) {
    lines.push({ label: `${t(locale, "refund")} — ${refund.note}`, amount: formatUsd(-refund.amountCents) });
  }
  const refunded = totalRefundedCents(refunds);
  return {
    tripId,
    lines,
    total: formatUsd(totalCents(quote) - refunded),
    refunded: refunded ? formatUsd(refunded) : null,
  };
}

export function receiptText(receipt: Receipt): string {
  const width = 36;
  const rows = receipt.lines.map((line) => {
    const gap = Math.max(1, width - line.label.length - line.amount.length);
    return line.label + " ".repeat(gap) + line.amount;
  });
  return [`Receipt ${receipt.tripId}`, ...rows, "-".repeat(width), `Total ${receipt.total}`].join("\n");
}
