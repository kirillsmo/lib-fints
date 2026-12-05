import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Binary } from '../dataElements/Binary.js';
import { YesNo } from '../dataElements/YesNo.js';
import { InternationalAccountGroup } from '../dataGroups/InternationalAccount.js';
import { SegmentDefinition } from '../segmentDefinition.js';
import type { HKCCSSegment } from './HKCCS.js';

export type HKIPZSegment = HKCCSSegment & {
	/**
	 * Version 2: whether the bank may turn the order into a standard transfer when it cannot
	 * execute it instantly. This library always sends false: no silent fallback.
	 */
	conversionAllowed?: boolean;
};

/**
 * SEPA Instant Payment, single (Echtzeitüberweisung), FinTS 3.0 C.10.2.9.1.1
 *
 * Carries what HKCCS carries; the pain.001 marks the transfer as instant (LclInstrm INST).
 * Version 2 adds whether the bank may convert it into a standard transfer (layout as in
 * phpFinTS; not yet observed at a bank). The bank answers with HIIPZ.
 */
export class HKIPZ extends SegmentDefinition {
	static Id = 'HKIPZ';
	static Version = 2;
	constructor() {
		super(HKIPZ.Id);
	}
	version = HKIPZ.Version;
	elements = [
		new InternationalAccountGroup('account', 1, 1),
		new AlphaNumeric('sepaDescriptor', 1, 1, 256),
		new Binary('sepaPainMessage', 1, 1),
		new YesNo('conversionAllowed', 1, 1, 2),
	];
}
