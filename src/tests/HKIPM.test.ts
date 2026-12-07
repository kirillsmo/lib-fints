import { describe, expect, it } from 'vitest';
import { decode, encode } from '../segment.js';
import type { HIIPMSSegment } from '../segments/HIIPMS.js';
import type { HKIPMSegment } from '../segments/HKIPM.js';
import { registerSegments } from '../segments/registry.js';

registerSegments();

const URN = 'urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.001.001.09';

describe('HKIPM v1 (unconfirmed layout)', () => {
	it('encodes 4 fields: account, sum, descriptor, document; no single booking field', () => {
		const segment = {
			header: { segId: 'HKIPM', segNr: 3, version: 1 },
			account: { iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
			sum: { value: 40, currency: 'EUR' },
			singleBookings: true,
			sepaDescriptor: 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09',
			sepaPainMessage: '<D/>',
		} as unknown as HKIPMSegment;

		expect(encode(segment)).toBe(
			`HKIPM:3:1+DE89370400440532013000:COBADEFFXXX+40,:EUR+${URN}+@4@<D/>'`,
		);
	});

	it('decode and encode roundtrip matches', () => {
		const text = `HKIPM:3:1+DE02120300000000202051+0,02:EUR+${URN}+@4@<D/>'`;
		const segment = decode(text) as HKIPMSegment;

		expect(segment.sum).toEqual({ value: 0.02, currency: 'EUR' });
		expect(segment.sepaDescriptor).toBe('urn:iso:std:iso:20022:tech:xsd:pain.001.001.09');
		expect(encode(segment)).toBe(text);
	});
});

describe('HIIPMS v1 (unconfirmed layout)', () => {
	it('reads an Atruvia bank: 999 transfers, sum required, the unnamed field empty, two formats', () => {
		const text =
			"HIIPMS:70:1:4+1+1+0+999:J::sepade?:xsd?:pain.001.001.09.xsd:urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.001.001.09'";
		const segment = decode(text) as HIIPMSSegment;

		expect(segment.params).toMatchObject({
			maxTransfers: 999,
			sumRequired: true,
			supportedSepaFormats: [
				'sepade:xsd:pain.001.001.09.xsd',
				'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09',
			],
		});
		expect(segment.params.unnamed ?? '').toBe('');
	});

	it('keeps the unnamed field raw, whatever it holds', () => {
		const segment = decode(`HIIPMS:138:1:3+1+1+0+1000:J:;:${URN}'`) as HIIPMSSegment;

		expect(segment.params).toMatchObject({ maxTransfers: 1000, sumRequired: true, unnamed: ';' });
	});
});
