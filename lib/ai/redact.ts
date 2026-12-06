/** Best-effort removal of obvious personal identifiers before text leaves the platform. Not a substitute for a DPA. */
export function redact(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b(?:\+?\d[\d\s().-]{8,}\d)\b/g, '[number]')
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, '[iban]')
}

/** For business documents: invoice numbers and amounts must survive, so only emails and bank account numbers are masked. */
export function redactLight(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, '[iban]')
}

/**
 * For statements and other business documents sent to an AI model. Invoice numbers, quantities and amounts survive; so do chemist names and addresses, which the
 * reading needs. Masked: emails, bank accounts, labelled phone numbers, and labelled tax, licence and registration numbers (GSTIN, PAN, TRN, VAT, drug licence).
 */
export function redactDocument(text: string): string {
  return redactLight(text)
    .replace(/\b(phone|ph|tel|telephone|mobile|mob|cell|contact|whatsapp)(\s*(no|number|#))?\s*[:.\-]?\s*\+?[\d][\d\s().-]{6,}\d/gi, '$1: [number]')
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, '[gstin]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[pan]')
    .replace(/\b(gstin|gst|pan|trn|tax\s*id|tin|vat|d\.?l\.?|drug\s*licen[cs]e|licen[cs]e|reg(istration)?)(\s*(no|number|#))?\s*[:.\-]?\s*(?=[A-Z0-9\/-]*\d)[A-Z0-9][A-Z0-9\/-]{5,}/gi, '$1: [id]')
}
