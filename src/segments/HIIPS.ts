import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Binary } from '../dataElements/Binary.js';
import { Numeric } from '../dataElements/Numeric.js';
import {
	type InternationalAccount,
	InternationalAccountGroup,
} from '../dataGroups/InternationalAccount.js';
import type { Segment } from '../segment.js';
import { SegmentDefinition } from '../segmentDefinition.js';

export type HIIPSSegment = Segment & {
	account: InternationalAccount;
	sepaDescriptor?: string;
	/** The status report, as a byte string */
	sepaPainMessage?: string;
	orderId: string;
	/** SEPA C-Code: 3 delete, 4 recall */
	cCode?: number;
	/** The status of the payment, see `InstantPaymentStatus` */
	status?: number;
};

/**
 * SEPA Instant Payment, status (FinTS 3.0 C.10.2.9.2 b). Layout as in phpFinTS; status 7
 * read at an Atruvia bank (2026-12-07).
 */
export class HIIPS extends SegmentDefinition {
	static Id = 'HIIPS';
	static Version = 1;
	constructor() {
		super(HIIPS.Id);
	}
	version = HIIPS.Version;
	elements = [
		new InternationalAccountGroup('account', 1, 1),
		new AlphaNumeric('sepaDescriptor', 0, 1, 256),
		new Binary('sepaPainMessage', 0, 1),
		new AlphaNumeric('orderId', 1, 1, 99),
		new Numeric('cCode', 0, 1, 1),
		new Numeric('status', 0, 1, 2),
	];
}
