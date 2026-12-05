import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Numeric } from '../dataElements/Numeric.js';
import type { Segment } from '../segment.js';
import { SegmentDefinition } from '../segmentDefinition.js';

export type HIIPZSegment = Segment & {
	/** The bank's reference of the instant payment, for its status request (HKIPS) */
	orderId: string;
	/** SEPA C-Code: 3 delete, 4 recall */
	cCode?: number;
	/** The status of the payment, see `InstantPaymentStatus` */
	status?: number;
};

/**
 * SEPA Instant Payment, answer (FinTS 3.0 C.10.2.9.1.1 b): the bank's reference of the
 * payment and, where it knows it, its status. Versions 1 and 2 are laid out alike.
 */
export class HIIPZ extends SegmentDefinition {
	static Id = 'HIIPZ';
	static Version = 2;
	constructor() {
		super(HIIPZ.Id);
	}
	version = HIIPZ.Version;
	elements = [
		new AlphaNumeric('orderId', 1, 1, 99),
		new Numeric('cCode', 0, 1, 1),
		new Numeric('status', 0, 1, 2),
	];
}
