import { describe, expect, it } from 'vitest';
import { luhnCheck, redact } from '../../../src/privacy/redact';

describe('luhnCheck', () => {
  it('accepts valid 13-19 digit Luhn numbers and rejects invalid ones', () => {
    expect(luhnCheck('4532015112830366')).toBe(true); // valid 16-digit Visa test number
    expect(luhnCheck('4532015112830367')).toBe(false);
    expect(luhnCheck('12345')).toBe(false);
    expect(luhnCheck('abcd123456789012')).toBe(false);
  });
});

describe('redact (R5.1, design 6.1)', () => {
  it('redacts emails and leaves non-emails alone', () => {
    const r = redact('Contact edith.marlow@harbor-archive.org or @handle.');
    expect(r.text).toBe('Contact [EMAIL] or @handle.');
    expect(r.counts.email).toBe(1);
  });

  it('redacts US and E.164 phone numbers (>= 7 digits) and leaves short numbers alone', () => {
    const r = redact('Call +1 (312) 555-0199 or 555-0142, ref 12-34.');
    expect(r.text).toBe('Call [PHONE] or [PHONE], ref 12-34.');
    expect(r.counts.phone).toBe(2);
  });

  it('redacts SSN-like and >= 9-digit national-ID numbers', () => {
    const r = redact('SSN 123-45-6789 and ID 9876543210, year 2015.');
    expect(r.text).toBe('SSN [ID] and ID [ID], year 2015.');
    expect(r.counts.id).toBe(2);
  });

  it('redacts Luhn card numbers and labeled account/IBAN numbers without touching prose', () => {
    const r = redact('Card 4532-0151-1283-0366, acct #AB994412, IBAN DE89370400440532013000. On account of rain.');
    expect(r.text).toBe('Card [ACCOUNT], acct #[ACCOUNT], IBAN [ACCOUNT]. On account of rain.');
    expect(r.counts.account).toBe(3);
  });

  it('redacts street addresses with house numbers and leaves bare street names alone', () => {
    const r = redact('Met at 742 Harbor Ave and 10 N. Main Street, near Main Street.');
    expect(r.text).toBe('Met at [ADDRESS] and [ADDRESS], near Main Street.');
    expect(r.counts.address).toBe(2);
  });

  it('redacts dates following born / DOB / date of birth and leaves ordinary dates alone', () => {
    const r = redact('Born March 4, 1952; DOB: 1961-07-19. Meeting held on November 6, 2015.');
    expect(r.text).toBe('Born [DOB]; DOB: [DOB]. Meeting held on November 6, 2015.');
    expect(r.counts.dob).toBe(2);
  });

  it('is idempotent on mixed PII text and adjacent SSN + Luhn card numbers', () => {
    const sample =
      'Alice (alice@example.com, born 1970-01-02) lives at 120 Oak Rd, phone (312) 555-0123, SSN 123-45-6789, card 4532015112830366.';
    const once = redact(sample);
    const twice = redact(once.text);
    expect(twice.text).toBe(once.text);

    // Regression from fast-check idempotence property: adjacent SSN + Luhn card number.
    const adj = redact('123-45-6789 4532-0151-1283-0366');
    expect(adj.text).toBe('[ID] [ACCOUNT]');
    expect(redact(adj.text).text).toBe(adj.text);
  });
});
