import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import { classifyTransferOutcome } from '../interactions/transferOutcome.js';
import { SepaValidationError } from '../pain001Builder.js';
import type { HKCCSSegment } from '../segments/HKCCS.js';
import {
	ACCOUNT,
	answer,
	bank,
	createBankingInformation,
	endOk,
	hirms,
	hitan,
	hivppSingle,
	initOk,
	OK,
	sentOrders,
	TAN_REQUIRED,
} from './creditTransferBank.js';
import { PAYEES, pain001 } from './painOrders.js';

vi.mock('../httpClient.js', async () => ({
	HttpClient: (await import('./creditTransferBank.js')).MockHttpClient,
}));

describe('a transfer order the caller built (HKCCS)', () => {
	let client: FinTSClient;

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		client = new FinTSClient(
			FinTSConfig.fromBankingInformation(
				'product',
				'1.0',
				createBankingInformation(),
				'user',
				'pin',
				912,
			),
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('sends the document byte for byte, checks the payee and is sent on 0020 to the order', async () => {
		const painMessage = pain001();
		bank.responses.push(initOk(), answer(OK, hirms(5, TAN_REQUIRED), hivppSingle('RCVC'), hitan()));

		const response = await client.sendTransferOrder(ACCOUNT, { kind: 'HKCCS', painMessage });

		expect(sentOrders()[1]).toEqual(['HKVPP', 'HKCCS', 'HKTAN']);
		expect(bank.sent[1].findSegment<HKCCSSegment>('HKCCS')?.sepaPainMessage).toBe(painMessage);
		expect(response).toMatchObject({
			requiresTan: true,
			endToEndId: 'E2E-1',
			vop: { result: 'match' },
		});

		// The TAN message carries HKVPA (3) and HKTAN (4); only the HKTAN's 0020 is the order's
		bank.responses.push(
			answer(
				OK,
				hirms(3, '0020::Namensabgleich bestaetigt.'),
				"HIRMS:4:2:4+0020::Auftrag ausgefuehrt.'",
			),
			endOk(),
		);
		const done = await client.transferWithTan('TAN-REF-1', '123456');

		expect(sentOrders()[2]).toEqual(['HKVPA', 'HKTAN']);
		expect(done).toMatchObject({ success: true, requiresTan: false });
		expect(classifyTransferOutcome(done.answers)).toBe('sent');
		expect(classifyTransferOutcome(done.answers.filter((a) => a.segId !== 'HKTAN'))).toBe(
			'unclear',
		);
	});

	it('refuses before anything is sent what the document or the account does not allow', async () => {
		const refused = [
			[{ kind: 'HKCCS', painMessage: pain001(PAYEES.slice(0, 2)) }, /carries one transfer/],
			[{ kind: 'HKCCS', painMessage: pain001(undefined, { instant: true }) }, SepaValidationError],
			[{ kind: 'HKCCS', painMessage: pain001(undefined, { date: '2026-12-04' }) }, /1999-01-01/],
			[
				{ kind: 'HKCCS', painMessage: pain001(undefined, { debtor: PAYEES[0].iban }) },
				/debtor IBAN/,
			],
			[{ kind: 'HKXYZ', painMessage: pain001() }, /not a transfer order/],
		] as const;

		for (const [order, error] of refused) {
			await expect(
				client.sendTransferOrder(ACCOUNT, order as Parameters<FinTSClient['sendTransferOrder']>[1]),
			).rejects.toThrow(error);
		}
		await expect(
			client.sendTransferOrder('9876543210', { kind: 'HKCCS', painMessage: pain001() }),
		).rejects.toThrow(/does not allow SEPA credit transfers \(HKCCS\)/);
		expect(bank.sent).toEqual([]);
	});
});
