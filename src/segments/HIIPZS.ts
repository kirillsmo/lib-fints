import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { YesNo } from '../dataElements/YesNo.js';
import {
	BusinessTransactionParameter,
	type BusinessTransactionParameterSegment,
} from './businessTransactionParameter.js';

export type HIIPZSSegment = BusinessTransactionParameterSegment<HIIPZSParameter>;

export type HIIPZSParameter = {
	/** Version 2: whether the bank lets the customer allow a conversion into a standard transfer */
	conversionAllowed?: boolean;
	/** The purpose codes the bank allows, as it lists them */
	allowedPurposeCodes?: string;
	/** The pain.001 formats the bank accepts for HKIPZ */
	supportedSepaFormats?: string[];
};

/**
 * Parameters for the HKIPZ business transaction (SEPA Instant Payment, single)
 */
export class HIIPZS extends BusinessTransactionParameter {
	static Id = 'HIIPZS';
	version = 2;

	constructor() {
		super(HIIPZS.Id, [
			new YesNo('conversionAllowed', 0, 1, 2),
			new AlphaNumeric('allowedPurposeCodes', 0, 1, 4096),
			new AlphaNumeric('supportedSepaFormats', 0, 9, 256),
		]);
	}
}
