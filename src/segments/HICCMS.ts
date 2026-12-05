import { Numeric } from '../dataElements/Numeric.js';
import { YesNo } from '../dataElements/YesNo.js';
import {
	BusinessTransactionParameter,
	type BusinessTransactionParameterSegment,
} from './businessTransactionParameter.js';

export type HICCMSSegment = BusinessTransactionParameterSegment<HICCMSParameter>;

export type HICCMSParameter = {
	/** The most transfers (CdtTrfTxInf) one HKCCM may carry */
	maxTransfers?: number;
	/** Whether HKCCM must carry the control sum */
	sumRequired?: boolean;
	/** Whether HKCCM may ask for each transfer to be booked on its own */
	singleBookingAllowed?: boolean;
};

/**
 * Parameters for the HKCCM business transaction (SEPA credit transfer, collective)
 */
export class HICCMS extends BusinessTransactionParameter {
	static Id = 'HICCMS';
	version = 1;

	constructor() {
		super(HICCMS.Id, [
			// Optional here, though not in the specification: a bank leaving one out must not
			// fail the dialog initialisation of every user, transfers or not
			new Numeric('maxTransfers', 0, 1, 7),
			new YesNo('sumRequired', 0, 1),
			new YesNo('singleBookingAllowed', 0, 1),
		]);
	}
}
