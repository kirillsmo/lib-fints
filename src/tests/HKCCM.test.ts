import { describe, expect, it } from 'vitest';
import { decode, encode } from '../segment.js';
import { HKCCM, type HKCCMSegment } from '../segments/HKCCM.js';
import { registerSegments } from '../segments/registry.js';

registerSegments();

const PAIN_001_09 = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09';
const URN = 'urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.001.001.09';

describe('HKCCM v1', () => {
	it('encodes the sum and the wish for single bookings', () => {
		const pain = '<Document/>';
		const segment: HKCCMSegment = {
			header: { segId: HKCCM.Id, segNr: 4, version: 1 },
			account: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' },
			sum: { value: 0.02, currency: 'EUR' },
			singleBookings: false,
			sepaDescriptor: PAIN_001_09,
			sepaPainMessage: pain,
		};

		expect(encode(segment)).toBe(
			`HKCCM:4:1+DE02120300000000202051:BYLADEM1001+0,02:EUR+N+${URN}+@11@<Document/>'`,
		);
	});

	it('leaves out what is not given', () => {
		const segment: HKCCMSegment = {
			header: { segId: HKCCM.Id, segNr: 3, version: 1 },
			account: { iban: 'DE02120300000000202051' },
			sepaDescriptor: PAIN_001_09,
			sepaPainMessage: '<D/>',
		};

		expect(encode(segment)).toBe(`HKCCM:3:1+DE02120300000000202051+++${URN}+@4@<D/>'`);
	});

	it('decode and encode roundtrip matches', () => {
		const text = `HKCCM:3:1+DE02120300000000202051:BYLADEM1001+1234,5:EUR+J+${URN}+@4@<D/>'`;
		const segment = decode(text) as HKCCMSegment;

		expect(segment.sum).toEqual({ value: 1234.5, currency: 'EUR' });
		expect(segment.singleBookings).toBe(true);
		expect(segment.sepaPainMessage).toBe('<D/>');
		expect(encode(segment)).toBe(text);
	});
});
