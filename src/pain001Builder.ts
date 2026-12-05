import { randomBytes } from 'node:crypto';

export const PAIN_001_001_09 = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09';
export const PAIN_001_001_03 = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.03';

/**
 * The pain.001 schemas this library writes, the preferred one first. The DK made
 * pain.001.001.09 the standard in November 2023; pain.001.001.03 is what banks that
 * have not moved yet still list.
 */
const SUPPORTED_FORMATS = [PAIN_001_001_09, PAIN_001_001_03];

/**
 * The requested execution date that means "as soon as possible" (FinTS C.10.2.1). With the
 * day's own date an Atruvia bank refused HKCCS: 9210 "execution date not allowed" (observed
 * 2026-12-03).
 */
export const EXECUTE_IMMEDIATELY = '1999-01-01';

/** The highest amount a SEPA credit transfer may carry (EPC rulebook) */
const MAX_AMOUNT = 999999999.99;

/**
 * The characters allowed in names and remittance information: the EPC basic Latin set
 * plus the German extension of DK Anlage 3 (umlauts, ß, &, *, $, %). Banks outside
 * Germany may accept fewer; a bank that does not accept one rejects the order.
 */
const TEXT_CHARACTERS = /[A-Za-z0-9/\-?:().,'+ ÄÖÜäöüß&*$%]/;

/** The characters allowed in references such as the end-to-end ID (EPC basic Latin set) */
const ID_CHARACTERS = /[A-Za-z0-9/\-?:().,'+ ]/;

/**
 * The IBAN lengths of the countries and territories of the SEPA scheme with an IBAN
 * country code of their own (SWIFT IBAN registry). An IBAN of a country not listed is
 * checked by its check digits only.
 */
const IBAN_LENGTHS: Record<string, number> = {
	AD: 24,
	AL: 28,
	AT: 20,
	BE: 16,
	BG: 22,
	CH: 21,
	CY: 28,
	CZ: 24,
	DE: 22,
	DK: 18,
	EE: 20,
	ES: 24,
	FI: 18,
	FR: 27,
	GB: 22,
	GI: 23,
	GR: 27,
	HR: 21,
	HU: 28,
	IE: 22,
	IS: 26,
	IT: 27,
	LI: 21,
	LT: 20,
	LU: 20,
	LV: 21,
	MC: 27,
	MD: 24,
	ME: 22,
	MK: 19,
	MT: 31,
	NL: 18,
	NO: 15,
	PL: 28,
	PT: 25,
	RO: 24,
	RS: 22,
	SE: 24,
	SI: 19,
	SK: 24,
	SM: 27,
	VA: 22,
};

/**
 * A SEPA credit transfer to one payee
 */
export type CreditTransfer = {
	/**
	 * The payee's name as the payee's bank holds it, at most 70 characters. This is the
	 * name Verification of Payee checks against the IBAN.
	 */
	name: string;
	/** The payee's IBAN; spaces are removed and letters upper-cased */
	iban: string;
	/** The payee's BIC, may be omitted for payees within the EEA */
	bic?: string;
	/** The amount in euros, positive, at most two decimal places */
	amount: number;
	/** Unstructured remittance information (Verwendungszweck), at most 140 characters */
	purpose?: string;
	/** The end-to-end reference, at most 35 characters; NOTPROVIDED when omitted */
	endToEndId?: string;
	/**
	 * The debtor's name, at most 70 characters. When omitted, the account holder from
	 * the UPD is used.
	 */
	debtorName?: string;
};

/**
 * The account the money comes from
 */
export type Pain001Debtor = {
	name: string;
	iban: string;
	bic?: string;
};

/**
 * One transfer of a pain.001 (CdtTrfTxInf), as the document carries it
 */
export type Pain001Transaction = {
	endToEndId: string;
	/** The amount as the document writes it, such as 0.01 */
	amount: string;
	/** The payee name: the name Verification of Payee checks */
	creditorName: string;
	/** Without spaces and in capitals */
	creditorIban: string;
};

/**
 * A pain.001 document ready for a transfer order. The single payee fields are those of its
 * first transfer.
 */
export type Pain001Message = {
	/** The schema URN, HKCCS's SEPA descriptor */
	descriptor: string;
	/** The document as text */
	xml: string;
	/** The document's UTF-8 bytes, one character per byte, as HKCCS carries it */
	bytes: string;
	messageId: string;
	/** The reference of the document's one payment information block (PmtInfId) */
	paymentInfoId: string;
	/** The amount, as the document carries it in the control sums (CtrlSum) */
	controlSum: string;
	endToEndId: string;
	/** The payee IBAN as the document carries it, without spaces and in capitals */
	creditorIban: string;
	/** The payee name as the document carries it */
	creditorName: string;
	/** The debtor IBAN as the document carries it, without spaces and in capitals */
	debtorIban: string;
	/** Every transfer of the document, in its order */
	transactions: Pain001Transaction[];
	/** Whether the document asks for an instant payment (LclInstrm INST) */
	instant?: boolean;
	/** BtchBookg: whether the bank books the transfers as one line; absent when not given */
	batchBooking?: boolean;
};

/**
 * Thrown before anything is sent when a transfer's data cannot go into a pain.001 as given.
 * The message names the field, never the value.
 */
export class SepaValidationError extends Error {
	constructor(
		public field: string,
		message: string,
	) {
		super(message);
		this.name = 'SepaValidationError';
	}
}

/**
 * Picks the pain.001 schema to write from the formats the bank lists in HISPAS.
 * @param supportedSepaFormats the SEPA formats from the HISPAS parameters
 * @returns the schema URN, or undefined when the bank lists formats but none this library writes
 */
export function selectPain001Format(supportedSepaFormats?: string[]): string | undefined {
	const formats = supportedSepaFormats?.filter((format) => !!format) ?? [];

	// A bank that lists no format at all says nothing about pain.001; the current DK
	// standard is the best guess, and a bank that does not accept it rejects the order.
	if (formats.length === 0) {
		return PAIN_001_001_09;
	}

	return SUPPORTED_FORMATS.find((format) => formats.some((listed) => listsFormat(listed, format)));
}

/**
 * Whether a format the bank lists in HISPAS is the given schema, in whatever spelling:
 * the URN, or the DK's `sepade:xsd:pain.001.001.09.xsd` (listed so by an Atruvia bank,
 * observed 2026-12-03). The order itself always names the URN: in the listed spelling
 * that bank refused it (9050).
 */
export function listsFormat(listed: string, format: string): boolean {
	const name = format.slice(format.lastIndexOf(':') + 1);
	return new RegExp(`(^|[:.\\s])${name.replace(/\./g, '\\.')}(?![\\d_])`).test(listed);
}

/**
 * Normalises and checks an IBAN: only ASCII letters, digits and spaces are allowed;
 * spaces are removed, letters upper-cased, then the structure, the length for the
 * country and the ISO 13616 check digits are verified.
 * @throws SepaValidationError when the IBAN is not valid
 */
export function normalizeIban(iban: string, field = 'iban'): string {
	if (typeof iban !== 'string') {
		throw new SepaValidationError(field, `${field} must be a string`);
	}

	// Checked before upper-casing, which turns some other letters into ASCII ones (ſ into S)
	const normalized = /^[A-Za-z0-9 ]*$/.test(iban) ? iban.replace(/ /g, '').toUpperCase() : '';

	if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(normalized)) {
		throw new SepaValidationError(field, `${field} is not a well-formed IBAN`);
	}

	const length = IBAN_LENGTHS[normalized.slice(0, 2)];

	if (length !== undefined && normalized.length !== length) {
		throw new SepaValidationError(
			field,
			`${field} must have ${length} characters for its country, it has ${normalized.length}`,
		);
	}

	if (ibanChecksum(normalized) !== 1) {
		throw new SepaValidationError(field, `${field} has invalid check digits`);
	}

	return normalized;
}

/**
 * The BIC patterns of the schemas: BICIdentifier in pain.001.001.03, BICFIDec2014Identifier
 * (BICFI) in pain.001.001.09, which allows digits in the first four characters
 */
const BIC_PATTERNS: Record<string, RegExp> = {
	[PAIN_001_001_03]: /^[A-Z]{6}[A-Z2-9][A-NP-Z0-9]([A-Z0-9]{3})?$/,
	[PAIN_001_001_09]: /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/,
};

/**
 * Normalises and checks a BIC (8 or 11 ASCII letters and digits, letters upper-cased)
 * against the pattern of the schema it goes into
 * @param descriptor the pain.001 schema the BIC is written in
 * @throws SepaValidationError when the BIC is not valid
 */
export function normalizeBic(
	bic: string,
	field = 'bic',
	descriptor: string = PAIN_001_001_09,
): string {
	if (typeof bic !== 'string') {
		throw new SepaValidationError(field, `${field} must be a string`);
	}

	// Checked before upper-casing, which turns some other letters into ASCII ones (ſ into S)
	const normalized = /^[A-Za-z0-9]*$/.test(bic) ? bic.toUpperCase() : '';

	if (!(BIC_PATTERNS[descriptor] ?? BIC_PATTERNS[PAIN_001_001_09]).test(normalized)) {
		throw new SepaValidationError(field, `${field} is not a valid BIC`);
	}

	return normalized;
}

/**
 * Builds a pain.001 document for a single SEPA credit transfer, executed as soon as
 * possible. Every value is checked first; nothing is shortened, transliterated or
 * dropped to make it fit.
 * @param debtor the account the money comes from
 * @param transfer the payee, amount and references
 * @param descriptor the schema to write, see selectPain001Format
 * @param now the creation time written into the group header
 * @param options `instant` for an instant payment (HKIPZ)
 * @throws SepaValidationError when a value cannot go into the document as given
 */
export function buildPain001(
	debtor: Pain001Debtor,
	transfer: CreditTransfer,
	descriptor: string = PAIN_001_001_09,
	now: Date = new Date(),
	options: Pain001Options = {},
): Pain001Message {
	if (!transfer || typeof transfer !== 'object') {
		throw new SepaValidationError('transfer', 'transfer must be provided');
	}

	return buildDocument(debtor, [transfer], descriptor, { instant: options.instant }, now);
}

/**
 * @property instant mark the document as an instant payment (LclInstrm INST), for HKIPZ or HKIPM
 */
export type Pain001Options = {
	instant?: boolean;
};

/**
 * How the transfers of a collective pain.001 go
 * @property batchBooking whether the bank books them as one line (BtchBookg); left to the
 * bank when omitted
 */
export type CollectivePain001Options = Pain001Options & {
	batchBooking?: boolean;
};

/**
 * Builds a pain.001 document with several SEPA credit transfers in one payment information
 * block, executed as soon as possible, for a collective order (HKCCM). Each transfer needs
 * an end-to-end reference of its own: the payee check reports each by it.
 * @param debtor the account the money comes from
 * @param transfers the transfers, at least one; their debtorName is not read
 * @param descriptor the schema to write, see selectPain001Format
 * @param options batch booking
 * @param now the creation time written into the group header
 * @throws SepaValidationError when a value cannot go into the document as given, or two
 * transfers share an end-to-end reference
 */
export function buildCollectivePain001(
	debtor: Pain001Debtor,
	transfers: CreditTransfer[],
	descriptor: string = PAIN_001_001_09,
	options: CollectivePain001Options = {},
	now: Date = new Date(),
): Pain001Message {
	if (!Array.isArray(transfers) || transfers.length === 0) {
		throw new SepaValidationError('transfers', 'at least one transfer must be provided');
	}

	for (const [index, transfer] of transfers.entries()) {
		if (!transfer || typeof transfer !== 'object') {
			throw new SepaValidationError(`transfers[${index}]`, 'transfer must be provided');
		}

		if (transfer.endToEndId === undefined || transfer.endToEndId === '') {
			throw new SepaValidationError(
				`transfers[${index}].endToEndId`,
				'every transfer of a collective order needs its own end-to-end reference',
			);
		}
	}

	const ids = transfers.map((transfer) => transfer.endToEndId);

	if (new Set(ids).size !== ids.length) {
		throw new SepaValidationError('endToEndId', 'the end-to-end references must differ');
	}

	return buildDocument(debtor, transfers, descriptor, options, now);
}

type DocumentOptions = CollectivePain001Options;

function buildDocument(
	debtor: Pain001Debtor,
	transfers: CreditTransfer[],
	descriptor: string,
	options: DocumentOptions,
	now: Date,
): Pain001Message {
	if (!SUPPORTED_FORMATS.includes(descriptor)) {
		throw new SepaValidationError('descriptor', 'the pain.001 format is not supported');
	}

	const debtorName = checkText(debtor.name, 'debtorName', 70);
	const debtorIban = normalizeIban(debtor.iban, 'debtor iban');
	const debtorBic = debtor.bic ? normalizeBic(debtor.bic, 'debtor bic', descriptor) : undefined;
	// A single transfer keeps the field names the caller knows; several name their index
	const at = (field: string, index: number) =>
		transfers.length === 1 ? field : `transfers[${index}].${field}`;
	const checked = transfers.map((transfer, index) => ({
		name: checkText(transfer.name, at('name', index), 70),
		iban: normalizeIban(transfer.iban, at('iban', index)),
		bic: transfer.bic ? normalizeBic(transfer.bic, at('bic', index), descriptor) : undefined,
		amount: formatAmount(transfer.amount, at('amount', index)),
		purpose:
			transfer.purpose === undefined || transfer.purpose === ''
				? undefined
				: checkText(transfer.purpose, at('purpose', index), 140),
		endToEndId:
			transfer.endToEndId === undefined || transfer.endToEndId === ''
				? 'NOTPROVIDED'
				: checkReference(transfer.endToEndId, at('endToEndId', index)),
	}));
	const cents = checked.reduce(
		(sum, transfer) => sum + Math.round(Number(transfer.amount) * 100),
		0,
	);
	const controlSum = (cents / 100).toFixed(2);

	if (cents > Math.round(MAX_AMOUNT * 100)) {
		throw new SepaValidationError('amount', `the sum must not exceed ${MAX_AMOUNT} EUR`);
	}

	const messageId = randomBytes(16).toString('hex');
	const paymentInfoId = randomBytes(16).toString('hex');
	const isV09 = descriptor === PAIN_001_001_09;
	const bicTag = isV09 ? 'BICFI' : 'BIC';
	const agent = (agentBic: string | undefined) =>
		agentBic
			? `<FinInstnId><${bicTag}>${agentBic}</${bicTag}></FinInstnId>`
			: '<FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId>';
	const count = checked.length;

	const xml =
		'<?xml version="1.0" encoding="UTF-8"?>' +
		`<Document xmlns="${descriptor}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
		'<CstmrCdtTrfInitn>' +
		'<GrpHdr>' +
		`<MsgId>${messageId}</MsgId>` +
		`<CreDtTm>${formatDateTime(now)}</CreDtTm>` +
		`<NbOfTxs>${count}</NbOfTxs>` +
		`<CtrlSum>${controlSum}</CtrlSum>` +
		`<InitgPty><Nm>${escapeXml(debtorName)}</Nm></InitgPty>` +
		'</GrpHdr>' +
		'<PmtInf>' +
		`<PmtInfId>${paymentInfoId}</PmtInfId>` +
		'<PmtMtd>TRF</PmtMtd>' +
		(options.batchBooking === undefined ? '' : `<BtchBookg>${options.batchBooking}</BtchBookg>`) +
		`<NbOfTxs>${count}</NbOfTxs>` +
		`<CtrlSum>${controlSum}</CtrlSum>` +
		'<PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl>' +
		// The DK's marking of an instant payment (DFÜ-Abkommen Anlage 3); not yet sent to a bank
		(options.instant ? '<LclInstrm><Cd>INST</Cd></LclInstrm>' : '') +
		'</PmtTpInf>' +
		(isV09
			? `<ReqdExctnDt><Dt>${EXECUTE_IMMEDIATELY}</Dt></ReqdExctnDt>`
			: `<ReqdExctnDt>${EXECUTE_IMMEDIATELY}</ReqdExctnDt>`) +
		`<Dbtr><Nm>${escapeXml(debtorName)}</Nm></Dbtr>` +
		`<DbtrAcct><Id><IBAN>${debtorIban}</IBAN></Id></DbtrAcct>` +
		`<DbtrAgt>${agent(debtorBic)}</DbtrAgt>` +
		'<ChrgBr>SLEV</ChrgBr>' +
		checked
			.map(
				(transfer) =>
					'<CdtTrfTxInf>' +
					`<PmtId><EndToEndId>${escapeXml(transfer.endToEndId)}</EndToEndId></PmtId>` +
					`<Amt><InstdAmt Ccy="EUR">${transfer.amount}</InstdAmt></Amt>` +
					// The creditor agent only when a BIC is given: within the EEA the IBAN is enough,
					// and an empty or NOTPROVIDED agent is not allowed in this position.
					(transfer.bic ? `<CdtrAgt>${agent(transfer.bic)}</CdtrAgt>` : '') +
					`<Cdtr><Nm>${escapeXml(transfer.name)}</Nm></Cdtr>` +
					`<CdtrAcct><Id><IBAN>${transfer.iban}</IBAN></Id></CdtrAcct>` +
					(transfer.purpose
						? `<RmtInf><Ustrd>${escapeXml(transfer.purpose)}</Ustrd></RmtInf>`
						: '') +
					'</CdtTrfTxInf>',
			)
			.join('') +
		'</PmtInf>' +
		'</CstmrCdtTrfInitn>' +
		'</Document>';

	const [first] = checked;
	return {
		descriptor,
		xml,
		bytes: Buffer.from(xml, 'utf8').toString('latin1'),
		messageId,
		paymentInfoId,
		controlSum,
		endToEndId: first.endToEndId,
		creditorIban: first.iban,
		creditorName: first.name,
		debtorIban,
		transactions: checked.map((transfer) => ({
			endToEndId: transfer.endToEndId,
			amount: transfer.amount,
			creditorName: transfer.name,
			creditorIban: transfer.iban,
		})),
		batchBooking: options.batchBooking,
		instant: !!options.instant,
	};
}

function ibanChecksum(iban: string): number {
	const rearranged = iban.slice(4) + iban.slice(0, 4);
	let remainder = 0;

	for (const char of rearranged) {
		const value = char >= 'A' && char <= 'Z' ? char.charCodeAt(0) - 55 : Number(char);
		remainder = (remainder * (value >= 10 ? 100 : 10) + value) % 97;
	}

	return remainder;
}

function checkText(value: string, field: string, maxLength: number): string {
	if (typeof value !== 'string' || value.trim() === '') {
		throw new SepaValidationError(field, `${field} must be provided`);
	}

	checkCharacters(value, field, TEXT_CHARACTERS);
	checkWhitespace(value, field);

	if (value.length > maxLength) {
		throw new SepaValidationError(
			field,
			`${field} must not exceed ${maxLength} characters, it has ${value.length}`,
		);
	}

	return value;
}

function checkReference(value: string, field: string): string {
	if (typeof value !== 'string') {
		throw new SepaValidationError(field, `${field} must be a string`);
	}

	checkCharacters(value, field, ID_CHARACTERS);
	checkWhitespace(value, field);

	if (value.length > 35) {
		throw new SepaValidationError(
			field,
			`${field} must not exceed 35 characters, it has ${value.length}`,
		);
	}

	if (value.startsWith('/') || value.endsWith('/') || value.includes('//')) {
		throw new SepaValidationError(field, `${field} must not start or end with '/' or contain '//'`);
	}

	return value;
}

/**
 * Names the positions of the characters not allowed, not the characters: the error
 * message must not repeat the value (it may end up in logs)
 */
function checkCharacters(value: string, field: string, allowed: RegExp) {
	const positions = [...value].flatMap((char, index) => (allowed.test(char) ? [] : [index + 1]));

	if (positions.length > 0) {
		throw new SepaValidationError(
			field,
			`${field} contains characters outside the SEPA character set at position${
				positions.length > 1 ? 's' : ''
			} ${positions.join(', ')}`,
		);
	}
}

function checkWhitespace(value: string, field: string) {
	if (value !== value.trim()) {
		throw new SepaValidationError(field, `${field} must not start or end with a space`);
	}
}

function formatAmount(amount: number, field = 'amount'): string {
	if (typeof amount !== 'number' || !Number.isFinite(amount)) {
		throw new SepaValidationError(field, `${field} must be a finite number`);
	}

	if (amount <= 0) {
		throw new SepaValidationError(field, `${field} must be positive`);
	}

	if (amount > MAX_AMOUNT) {
		throw new SepaValidationError(field, `${field} must not exceed ${MAX_AMOUNT} EUR`);
	}

	if (Math.round(amount * 100) / 100 !== amount) {
		throw new SepaValidationError(field, `${field} must not have more than two decimal places`);
	}

	return amount.toFixed(2);
}

function formatDateTime(date: Date): string {
	const pad = (value: number) => value.toString().padStart(2, '0');
	return (
		`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
		`T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
	);
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}
