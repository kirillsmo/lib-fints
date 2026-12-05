import { describe, expect, it } from 'vitest';
import { decode, encode } from '../segment.js';
import type { HICCMSSegment } from '../segments/HICCMS.js';
import { registerSegments } from '../segments/registry.js';

registerSegments();

describe('HICCMS v1', () => {
	it('decode and encode roundtrip matches', () => {
		const text = "HICCMS:62:1:4+1+1+1+500:J:J'";
		const segment = decode(text) as HICCMSSegment;

		expect(segment.params).toEqual({
			maxTransfers: 500,
			sumRequired: true,
			singleBookingAllowed: true,
		});
		expect(encode(segment)).toBe(text);
	});

	it('reads parameters a bank leaves out as unknown, not as an error', () => {
		const segment = decode("HICCMS:62:1:4+1+1+1+500'") as HICCMSSegment;

		expect(segment.params.maxTransfers).toBe(500);
		expect(segment.params.sumRequired).toBeUndefined();
	});
});
