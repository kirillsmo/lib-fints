import { describe, expect, it } from 'vitest';
import { decode, encode } from '../segment.js';
import type { HIIPSSegment } from '../segments/HIIPS.js';
import type { HIIPSSSegment } from '../segments/HIIPSS.js';
import { HKIPS, type HKIPSSegment } from '../segments/HKIPS.js';
import { registerSegments } from '../segments/registry.js';

registerSegments();

describe('HKIPS v1', () => {
	it('encodes the account, the formats read and the order ID', () => {
		const segment: HKIPSSegment = {
			header: { segId: HKIPS.Id, segNr: 3, version: 1 },
			account: { iban: 'DE02120300000000202051' },
			supportedPainMessages: ['urn:iso:std:iso:20022:tech:xsd:pain.002.001.10'],
			orderId: 'ORDER-1',
		};

		expect(encode(segment)).toBe(
			"HKIPS:3:1+DE02120300000000202051+urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.002.001.10+ORDER-1'",
		);
	});
});

describe('HIIPS v1', () => {
	it('reads the status, with or without a report', () => {
		const text = "HIIPS:5:1:3+DE02120300000000202051+++ORDER-1++7'";
		const decoded = decode(text) as HIIPSSegment;

		expect(decoded).toMatchObject({ orderId: 'ORDER-1', status: 7 });
		expect(decoded.sepaPainMessage).toBeUndefined();
		expect(encode(decoded)).toBe(text);

		const withReport = decode(
			"HIIPS:5:1:3+DE02120300000000202051+urn?:x+@4@<D/>+ORDER-1+4+9'",
		) as HIIPSSegment;
		expect(withReport).toMatchObject({ sepaPainMessage: '<D/>', cCode: 4, status: 9 });
	});
});

describe('HIIPSS v1', () => {
	it('reads the wait before a status request', () => {
		const text = "HIIPSS:72:1:4+1+1+0+5'";
		const decoded = decode(text) as HIIPSSSegment;

		expect(decoded.params).toEqual({ minWaitSeconds: 5 });
		expect(encode(decoded)).toBe(text);
	});
});
