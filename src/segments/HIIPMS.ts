import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Numeric } from '../dataElements/Numeric.js';
import { YesNo } from '../dataElements/YesNo.js';
import {
	BusinessTransactionParameter,
	type BusinessTransactionParameterSegment,
} from './businessTransactionParameter.js';

export type HIIPMSSegment = BusinessTransactionParameterSegment<HIIPMSParameter>;

export type HIIPMSParameter = {
	/** The most transfers (CdtTrfTxInf) one HKIPM may carry */
	maxTransfers?: number;
	/** Whether HKIPM must carry the control sum */
	sumRequired?: boolean;
	/** The field HIIPZS v1 has before its formats, kept as the bank sends it: its meaning is unknown */
	unnamed?: string;
	/** The pain.001 formats the bank lists for HKIPM */
	supportedSepaFormats?: string[];
};

/**
 * Parameters for the HKIPM business transaction (SEPA Instant Payment, collective)
 *
 * UNCONFIRMED: read from real HIIPMS v1 (`500:J::urn…`, `999:J::sepade…`), not from a published
 * layout. Every field optional, so a bank sending something else cannot fail the dialog.
 */
export class HIIPMS extends BusinessTransactionParameter {
	static Id = 'HIIPMS';
	version = 1;

	constructor() {
		super(HIIPMS.Id, [
			new Numeric('maxTransfers', 0, 1, 7),
			new YesNo('sumRequired', 0, 1),
			new AlphaNumeric('unnamed', 0, 1, 4096),
			new AlphaNumeric('supportedSepaFormats', 0, 99, 256),
		]);
	}
}
