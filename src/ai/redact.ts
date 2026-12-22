/**
 * Remove common personal data before text leaves our infrastructure.
 * Not perfect — it is a defence-in-depth layer, documented as such in the README.
 * Order matters: IBANs before card numbers before phone numbers.
 */
export function redactPII(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, "[iban]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[card-number]")
    .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{2,4}(?:[\s.-]?\d{2})?/g, "[phone]");
}
