export type RedactionRuleId = 'email' | 'dob' | 'account' | 'id' | 'phone' | 'address';

export interface RedactionRuleInfo {
  id: RedactionRuleId;
  label: string;
  placeholder: string;
}

export const REDACTION_RULES: readonly RedactionRuleInfo[] = Object.freeze([
  { id: 'email', label: 'Email addresses', placeholder: '[EMAIL]' },
  { id: 'phone', label: 'Phone numbers', placeholder: '[PHONE]' },
  { id: 'id', label: 'SSN & national-ID numbers', placeholder: '[ID]' },
  { id: 'account', label: 'Bank/card & account numbers (Luhn / labeled)', placeholder: '[ACCOUNT]' },
  { id: 'address', label: 'Street addresses with house numbers', placeholder: '[ADDRESS]' },
  { id: 'dob', label: 'Dates of birth (after born/DOB/birth)', placeholder: '[DOB]' }
]);

export interface RedactionResult {
  text: string;
  counts: Record<RedactionRuleId, number>;
}

/** Standard Luhn check for 13–19 digit payment/account numbers. */
export function luhnCheck(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let doubleIt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleIt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleIt = !doubleIt;
  }
  return sum % 10 === 0;
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_PART = `(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|${MONTH}\\.?\\s+\\d{1,2},?\\s+\\d{2,4}|\\d{1,2}\\s+${MONTH}\\.?\\s+\\d{2,4})`;
const DOB_RE = new RegExp(`(\\b(?:date\\s+of\\s+birth|birth\\s+date|born|DOB|birth)\\b[\\s:,-]+)${DATE_PART}\\b`, 'gi');

// Labeled account / IBAN: requires at least 4 digits in the value so prose words are never redacted.
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30}\b/g;
const LABELED_ACCOUNT_RE = /(\b(?:account|acct|IBAN)\b(?:\s*(?:no\.?|number|#|:))?\s*)([A-Z0-9][A-Z0-9-]{3,28}[A-Z0-9])\b/gi;

// Candidate 13-19 digit runs (bare or standard card groupings) tested with Luhn.
const LUHN_CANDIDATE_RE = /\b(?:\d{13,19}|\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?|\d{4}[ -]\d{6}[ -]\d{5})\b/g;

// SSN-like 123-45-6789 or bare contiguous digit runs >= 9 digits.
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const NATIONAL_ID_RE = /\b\d{9,}\b/g;

// E.164-ish and US phone formats (>= 7 digits).
const PHONE_RE = /(?:(?<!\w)\+\d{1,3}[\s.-]?(?:\(?\d{1,4}\)?[\s.-]?){2,4}\d{2,4}\b|(?:\b1[\s.-]?)?\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}\b|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{3}-\d{4}\b)/g;

const STREET_SUFFIX = '(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Ln|Lane|Dr|Drive|Ct|Court|Pl|Place)';
const ADDRESS_RE = new RegExp(`\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Z][a-zA-Z0-9.'-]+\\s+){1,4}${STREET_SUFFIX}\\b`, 'g');

function emptyCounts(): Record<RedactionRuleId, number> {
  return { email: 0, dob: 0, account: 0, id: 0, phone: 0, address: 0 };
}

/**
 * Deterministic, idempotent redaction (design 6.1, R5.1).
 * Guarantee: redact(redact(x).text).text === redact(x).text.
 */
export function redact(input: string): RedactionResult {
  const counts = emptyCounts();
  let text = input;

  text = text.replace(EMAIL_RE, () => {
    counts.email++;
    return '[EMAIL]';
  });

  text = text.replace(DOB_RE, (_m, prefix: string) => {
    counts.dob++;
    return `${prefix}[DOB]`;
  });

  text = text.replace(IBAN_RE, (m) => {
    const compact = m.replace(/[\s-]/g, '');
    if (compact.length < 15 || compact.length > 34) return m;
    counts.account++;
    return '[ACCOUNT]';
  });

  text = text.replace(LABELED_ACCOUNT_RE, (full, prefix: string, val: string) => {
    const digitCount = (val.match(/\d/g) ?? []).length;
    if (digitCount < 4) return full;
    counts.account++;
    return `${prefix}[ACCOUNT]`;
  });

  text = text.replace(SSN_RE, () => {
    counts.id++;
    return '[ID]';
  });

  text = text.replace(LUHN_CANDIDATE_RE, (m) => {
    const digits = m.replace(/[\s-]/g, '');
    if (!luhnCheck(digits)) return m;
    counts.account++;
    return '[ACCOUNT]';
  });

  text = text.replace(PHONE_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return m;
    counts.phone++;
    return '[PHONE]';
  });

  text = text.replace(NATIONAL_ID_RE, () => {
    counts.id++;
    return '[ID]';
  });

  text = text.replace(ADDRESS_RE, () => {
    counts.address++;
    return '[ADDRESS]';
  });

  return { text, counts };
}
