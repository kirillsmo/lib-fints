import { describe, expect, it } from 'vitest';
import { decode, encode } from '../segment.js';
import type { HIIPZSegment } from '../segments/HIIPZ.js';
import type { HIIPZSSegment } from '../segments/HIIPZS.js';
import { HKIPZ, type HKIPZSegment } from '../segments/HKIPZ.js';
import { registerSegments } from '../segments/registry.js';

registerSegments();

const PAIN_001_09 = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09';
const URN = 'urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.001.001.09';

const segment = (version: number): HKIPZSegment => ({
	header: { segId: HKIPZ.Id, segNr: 4, version },
	account: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' },
	sepaDescriptor: PAIN_001_09,
	sepaPainMessage: '<D/>',
	conversionAllowed: false,
});

describe('HKIPZ', () => {
	it('v1 carries what HKCCS carries', () => {
		expect(encode(segment(1))).toBe(`HKIPZ:4:1+DE02120300000000202051:BYLADEM1001+${URN}+@4@<D/>'`);
	});

	it('v2 forbids the conversion into a standard transfer', () => {
		expect(encode(segment(2))).toBe(
			`HKIPZ:4:2+DE02120300000000202051:BYLADEM1001+${URN}+@4@<D/>+N'`,
		);
	});

	it('decode and encode roundtrip matches', () => {
		const text = `HKIPZ:3:2+DE02120300000000202051+${URN}+@4@<D/>+N'`;
		const decoded = decode(text) as HKIPZSegment;

		expect(decoded.conversionAllowed).toBe(false);
		expect(encode(decoded)).toBe(text);
	});
});

describe('HIIPZ', () => {
	it('reads the order ID and the status', () => {
		const text = "HIIPZ:5:2:4+ORDER-1++3'";
		const decoded = decode(text) as HIIPZSegment;

		expect(decoded).toMatchObject({ orderId: 'ORDER-1', status: 3 });
		expect(decoded.cCode).toBeUndefined();
		expect(encode(decoded)).toBe(text);
	});
});

describe('HIIPZS', () => {
	it('v2 reads whether a conversion may be allowed, the purpose codes and the formats', () => {
		const text = `HIIPZS:71:2:4+1+1+0+J:GDDS;CBFF:${URN}'`;
		const decoded = decode(text) as HIIPZSSegment;

		expect(decoded.params).toEqual({
			conversionAllowed: true,
			allowedPurposeCodes: 'GDDS;CBFF',
			supportedSepaFormats: [PAIN_001_09],
		});
		expect(encode(decoded)).toBe(text);
	});

	it('v1 has no conversion flag', () => {
		const decoded = decode(
			"HIIPZS:71:1:4+1+1+0+:sepade?:xsd?:pain.001.001.09.xsd'",
		) as HIIPZSSegment;

		expect(decoded.params).toEqual({ supportedSepaFormats: ['sepade:xsd:pain.001.001.09.xsd'] });
	});
});
