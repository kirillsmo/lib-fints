import { SegmentDefinition } from '../segmentDefinition.js';
import { HKCCM, type HKCCMSegment } from './HKCCM.js';

export type HKIPMSegment = HKCCMSegment;

/**
 * SEPA Instant Payment, collective (FinTS 3.0 C.10.3.4)
 *
 * Assumed to carry what HKCCM carries: account, sum, single bookings, descriptor and
 * document. Neither this layout nor HIIPMS has been observed at a bank.
 */
export class HKIPM extends SegmentDefinition {
	static Id = 'HKIPM';
	static Version = 1;
	constructor() {
		super(HKIPM.Id);
	}
	version = HKIPM.Version;
	elements = new HKCCM().elements;
}
