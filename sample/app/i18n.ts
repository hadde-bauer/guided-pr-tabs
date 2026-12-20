export type Locale = "en" | "de";

const MESSAGES: Record<Locale, Record<string, string>> = {
  en: {
    fare: "Fare",
    tax: "Tax",
    refund: "Refund",
    freeCancellation: "Free cancellation",
    feeWaived: "Fee waived — car arrived late",
  },
  de: {
    fare: "Fahrpreis",
    tax: "Steuer",
    refund: "Erstattung",
    freeCancellation: "Kostenlose Stornierung",
    feeWaived: "Gebühr erlassen — Fahrzeug kam zu spät",
  },
};

export function t(locale: Locale, key: string): string {
  return MESSAGES[locale][key] ?? MESSAGES.en[key] ?? key;
}
