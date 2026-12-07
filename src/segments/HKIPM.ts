import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Binary } from '../dataElements/Binary.js';
import { InternationalAccountGroup } from '../dataGroups/InternationalAccount.js';
import { MoneyGroup } from '../dataGroups/Money.js';
import { SegmentDefinition } from '../segmentDefinition.js';
import type { HKCCMSegment } from './HKCCM.js';

export type HKIPMSegment = Omit<HKCCMSegment, 'singleBookings'>;

/**
 * SEPA Instant Payment, collective (FinTS 3.0 C.10.3.4)
 *
 * UNCONFIRMED: HKCCM without „Einzelbuchung gewünscht“. An Atruvia bank refused HKCCM's layout
 * with 9160 (2026-12-07), and HIIPMS v1 at real banks lacks HICCMS's „single booking allowed“.
 * No published layout was found.
 */
export class HKIPM extends SegmentDefinition {
	static Id = 'HKIPM';
	static Version = 1;
	constructor() {
		super(HKIPM.Id);
	}
	version = HKIPM.Version;
	elements = [
		new InternationalAccountGroup('account', 1, 1),
		new MoneyGroup('sum', 0, 1),
		new AlphaNumeric('sepaDescriptor', 1, 1, 256),
		new Binary('sepaPainMessage', 1, 1),
	];
}
