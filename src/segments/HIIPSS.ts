import { AlphaNumeric } from '../dataElements/AlphaNumeric.js';
import { Numeric } from '../dataElements/Numeric.js';
import {
	BusinessTransactionParameter,
	type BusinessTransactionParameterSegment,
} from './businessTransactionParameter.js';

export type HIIPSSSegment = BusinessTransactionParameterSegment<HIIPSSParameter>;

export type HIIPSSParameter = {
	/** The seconds to wait before asking for the status: earlier the bank knows nothing yet */
	minWaitSeconds?: number;
	/** The formats the bank reports the status in */
	supportedSepaFormats?: string[];
};

/**
 * Parameters for the HKIPS business transaction (SEPA Instant Payment, status request).
 * Read leniently: the layout comes from phpFinTS; an Atruvia bank names 35 s (2026-12-07).
 */
export class HIIPSS extends BusinessTransactionParameter {
	static Id = 'HIIPSS';
	version = 1;

	constructor() {
		super(HIIPSS.Id, [
			new Numeric('minWaitSeconds', 0, 1, 4),
			new AlphaNumeric('supportedSepaFormats', 0, 9, 256),
		]);
	}
}
