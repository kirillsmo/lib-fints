import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {
	EXECUTE_IMMEDIATELY,
	normalizeIban,
	PAIN_001_001_03,
	PAIN_001_001_09,
	type Pain001Message,
	type Pain001Transaction,
	SepaValidationError,
} from './pain001Builder.js';

type XmlNode = Record<string, unknown>;

/**
 * Reads a pain.001 the caller built, for an order the library sends as it is: what the
 * payee check and the bank's answers are compared with. Nothing in it is changed; its
 * character set and texts are the caller's.
 * @param xml the document as text, one payment information block (PmtInf), executed as soon
 * as possible (ReqdExctnDt 1999-01-01): a dated transfer is another order (HKCSE)
 * @throws SepaValidationError naming the field that is missing or does not add up
 */
export function readPain001(xml: string): Pain001Message {
	if (typeof xml !== 'string' || XMLValidator.validate(xml) !== true) {
		throw new SepaValidationError('painMessage', 'the pain.001 is not well-formed XML');
	}

	const parser = new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@',
		removeNSPrefix: true,
		parseTagValue: false,
		parseAttributeValue: false,
		processEntities: true,
		htmlEntities: true,
	});
	const document = node(parser.parse(xml)?.Document);
	// The parser drops namespace declarations along with the prefixes
	const descriptor = /<(?:\w+:)?Document\b[^>]*?\sxmlns(?::\w+)?="([^"]*)"/.exec(xml)?.[1];

	if (descriptor !== PAIN_001_001_09 && descriptor !== PAIN_001_001_03) {
		throw new SepaValidationError('descriptor', 'the pain.001 format is not supported');
	}

	const initiation = node(document?.CstmrCdtTrfInitn);
	const header = node(initiation?.GrpHdr);
	const blocks = list(initiation?.PmtInf);

	if (blocks.length !== 1) {
		throw new SepaValidationError('PmtInf', 'the pain.001 must hold one payment information block');
	}

	const [block] = blocks;
	const executionDate = node(block.ReqdExctnDt);
	// pain.001.001.09 wraps the date in Dt, pain.001.001.03 does not
	const executionDay = text(executionDate?.Dt) ?? text(block.ReqdExctnDt);

	// An Atruvia bank refused HKCCS with a real date: 9210 (observed 2026-12-03)
	if (executionDay !== EXECUTE_IMMEDIATELY) {
		throw new SepaValidationError(
			'ReqdExctnDt',
			`the pain.001 must request execution as soon as possible (${EXECUTE_IMMEDIATELY})`,
		);
	}

	const transactions: Pain001Transaction[] = list(block.CdtTrfTxInf).map((transaction) => ({
		endToEndId: required(text(node(transaction.PmtId)?.EndToEndId), 'EndToEndId'),
		amount: amountOf(node(transaction.Amt)?.InstdAmt),
		creditorName: required(text(node(transaction.Cdtr)?.Nm), 'Cdtr'),
		creditorIban: normalizeIban(
			required(text(node(node(transaction.CdtrAcct)?.Id)?.IBAN), 'CdtrAcct'),
			'CdtrAcct',
		),
	}));

	if (transactions.length === 0) {
		throw new SepaValidationError('CdtTrfTxInf', 'the pain.001 holds no transfer');
	}

	const ids = transactions.map((transaction) => transaction.endToEndId);

	if (transactions.length > 1 && new Set(ids).size !== ids.length) {
		throw new SepaValidationError('EndToEndId', 'the end-to-end references must differ');
	}

	const cents = transactions.reduce((sum, transaction) => sum + toCents(transaction.amount), 0);
	const controlSum = (cents / 100).toFixed(2);

	for (const [field, value] of [
		['GrpHdr NbOfTxs', header?.NbOfTxs],
		['PmtInf NbOfTxs', block.NbOfTxs],
	] as const) {
		if (text(value) !== undefined && Number(text(value)) !== transactions.length) {
			throw new SepaValidationError(field, 'the number of transactions does not add up');
		}
	}

	for (const [field, value] of [
		['GrpHdr CtrlSum', header?.CtrlSum],
		['PmtInf CtrlSum', block.CtrlSum],
	] as const) {
		if (text(value) !== undefined && toCents(text(value) ?? '') !== cents) {
			throw new SepaValidationError(field, 'the control sum does not add up');
		}
	}

	const [first] = transactions;
	return {
		descriptor,
		xml,
		bytes: Buffer.from(xml, 'utf8').toString('latin1'),
		messageId: required(text(header?.MsgId), 'MsgId'),
		paymentInfoId: required(text(block.PmtInfId), 'PmtInfId'),
		controlSum,
		endToEndId: first.endToEndId,
		creditorIban: first.creditorIban,
		creditorName: first.creditorName,
		debtorIban: normalizeIban(
			required(text(node(node(block.DbtrAcct)?.Id)?.IBAN), 'DbtrAcct'),
			'DbtrAcct',
		),
		transactions,
		instant: text(node(node(block.PmtTpInf)?.LclInstrm)?.Cd) === 'INST',
		batchBooking: booleanOf(text(block.BtchBookg)),
	};
}

function booleanOf(value: string | undefined): boolean | undefined {
	if (value === undefined) {
		return undefined;
	}

	if (value !== 'true' && value !== 'false') {
		throw new SepaValidationError('BtchBookg', 'BtchBookg must be true or false');
	}

	return value === 'true';
}

function amountOf(value: unknown): string {
	const amount = required(text(value), 'InstdAmt');
	const currency = node(value)?.['@Ccy'];

	if (currency !== 'EUR' || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || toCents(amount) <= 0) {
		throw new SepaValidationError('InstdAmt', 'the amount must be a positive amount in EUR');
	}

	return amount;
}

function toCents(amount: string): number {
	const [euros, cents = ''] = amount.trim().split('.');
	return Number(euros) * 100 + Number(cents.padEnd(2, '0'));
}

function required(value: string | undefined, field: string): string {
	if (value === undefined) {
		throw new SepaValidationError(field, `the pain.001 lacks ${field}`);
	}

	return value;
}

function node(value: unknown): XmlNode | undefined {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as XmlNode)
		: undefined;
}

function list(value: unknown): XmlNode[] {
	const values =
		value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
	return values.map(node).filter((item): item is XmlNode => !!item);
}

function text(value: unknown): string | undefined {
	const raw = typeof value === 'string' ? value : (node(value)?.['#text'] as string | undefined);
	return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}
