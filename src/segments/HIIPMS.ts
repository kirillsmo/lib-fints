import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import {
	BusinessTransactionParameter,
	type BusinessTransactionParameterSegment,
} from './businessTransactionParameter.js';

export type HIIPMSSegment = BusinessTransactionParameterSegment<HIIPMSParameter>;

/**
 * The parameters as the bank sends them, unread: their layout has not been confirmed at a
 * bank, and a wrong one would fail the whole dialog initialisation
 */
export type HIIPMSParameter = string[];

/**
 * Parameters for the HKIPM business transaction (SEPA Instant Payment, collective)
 */
export class HIIPMS extends BusinessTransactionParameter {
	static Id = 'HIIPMS';
	version = 1;

	constructor() {
		super(HIIPMS.Id, [new AlphaNumeric('values', 0, 99, 4096)]);
	}
}
