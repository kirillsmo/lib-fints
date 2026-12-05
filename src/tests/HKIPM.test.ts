import { describe, expect, it } from 'vitest';
import { decode, encode } from '../segment.js';
import type { HIIPMSSegment } from '../segments/HIIPMS.js';
import type { HKIPMSegment } from '../segments/HKIPM.js';
import { registerSegments } from '../segments/registry.js';

registerSegments();

const URN = 'urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.001.001.09';

describe('HKIPM v1', () => {
	it('decode and encode roundtrip matches, laid out as HKCCM', () => {
		const text = `HKIPM:3:1+DE02120300000000202051+0,02:EUR+N+${URN}+@4@<D/>'`;
		const segment = decode(text) as HKIPMSegment;

		expect(segment.header.segId).toBe('HKIPM');
		expect(segment.sum).toEqual({ value: 0.02, currency: 'EUR' });
		expect(segment.singleBookings).toBe(false);
		expect(encode(segment)).toBe(text);
	});
});

describe('HIIPMS v1', () => {
	it('keeps the parameters as the bank sends them, unread', () => {
		const text = "HIIPMS:70:1:4+1+1+1+500:J:N'";
		const segment = decode(text) as HIIPMSSegment;

		expect(segment.params).toEqual(['500', 'J', 'N']);
		expect(encode(segment)).toBe(text);
	});
});
