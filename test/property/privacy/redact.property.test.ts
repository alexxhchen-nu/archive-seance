import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { redact } from '../../../src/privacy/redact';

const piiFragmentArb = fc.oneof(
  fc.constant('alice@example.org'),
  fc.constant('+1 312-555-0199'),
  fc.constant('123-45-6789'),
  fc.constant('4532-0151-1283-0366'),
  fc.constant('account 99887766'),
  fc.constant('42 Harbor Blvd'),
  fc.constant('born 1954-09-12'),
  fc.string({ minLength: 0, maxLength: 30 })
);

describe('redact properties (design 6.1, 12)', () => {
  it('is strictly idempotent: redact(redact(x).text).text === redact(x).text', () => {
    fc.assert(
      fc.property(fc.array(piiFragmentArb, { minLength: 0, maxLength: 8 }), (parts) => {
        const input = parts.join(' ');
        const once = redact(input);
        const twice = redact(once.text);
        expect(twice.text).toBe(once.text);
        const totalSecond = Object.values(twice.counts).reduce((a, b) => a + b, 0);
        expect(totalSecond).toBe(0);
      }),
      { numRuns: 300 }
    );
  });
});
