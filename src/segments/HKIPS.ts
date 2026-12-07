import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { DataGroup } from '../dataGroups/DataGroup.js';
import {
	type InternationalAccount,
	InternationalAccountGroup,
} from '../dataGroups/InternationalAccount.js';
import type { Segment } from '../segment.js';
import { SegmentDefinition } from '../segmentDefinition.js';

export type HKIPSSegment = Segment & {
	account: InternationalAccount;
	/** The pain formats the client reads for the status report */
	supportedPainMessages: string[];
	/** The bank's reference of the payment, from HIIPZ */
	orderId: string;
};

/**
 * SEPA Instant Payment, status request (FinTS 3.0 C.10.2.9.2 a), for a payment the bank
 * accepted without a final status (3045, or 0010 with HIIPZ's reference). Layout as in
 * phpFinTS; v1 without HKTAN answered at an Atruvia bank (2026-12-07).
 */
export class HKIPS extends SegmentDefinition {
	static Id = 'HKIPS';
	static Version = 1;
	constructor() {
		super(HKIPS.Id);
	}
	version = HKIPS.Version;
	elements = [
		new InternationalAccountGroup('account', 1, 1),
		new DataGroup('supportedPainMessages', [new AlphaNumeric('descriptor', 1, 99, 256)], 1, 1),
		new AlphaNumeric('orderId', 1, 1, 99),
	];
}
