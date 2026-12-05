import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Binary } from '../dataElements/Binary.js';
import { YesNo } from '../dataElements/YesNo.js';
import {
	type InternationalAccount,
	InternationalAccountGroup,
} from '../dataGroups/InternationalAccount.js';
import { type Money, MoneyGroup } from '../dataGroups/Money.js';
import type { Segment } from '../segment.js';
import { SegmentDefinition } from '../segmentDefinition.js';

export type HKCCMSegment = Segment & {
	account: InternationalAccount;
	/** The control sum of the document; required where HICCMS says sumRequired */
	sum?: Money;
	/** Whether each transfer is booked on its own; only where HICCMS says singleBookingAllowed */
	singleBookings?: boolean;
	/** The URN of the pain.001 schema the message follows */
	sepaDescriptor: string;
	/** The pain.001 document as a byte string (UTF-8 bytes, one character per byte) */
	sepaPainMessage: string;
};

/**
 * SEPA credit transfer, collective (Sammelüberweisung), FinTS 3.0 C.10.3.1.1
 *
 * One pain.001 with several transfers, approved once. Whether the bank books them as
 * one line is the document's BtchBookg; `singleBookings` asks for one line each.
 */
export class HKCCM extends SegmentDefinition {
	static Id = 'HKCCM';
	static Version = 1;
	constructor() {
		super(HKCCM.Id);
	}
	version = HKCCM.Version;
	elements = [
		new InternationalAccountGroup('account', 1, 1),
		new MoneyGroup('sum', 0, 1),
		new YesNo('singleBookings', 0, 1),
		new AlphaNumeric('sepaDescriptor', 1, 1, 256),
		new Binary('sepaPainMessage', 1, 1),
	];
}
