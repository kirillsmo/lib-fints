import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import { SepaValidationError } from '../pain001Builder.js';
import type { HIVPPSParameter } from '../segments/HIVPPS.js';
import type { HKIPZSegment } from '../segments/HKIPZ.js';
import {
	ACCOUNT,
	answer,
	bank,
	CHECK_RESULT,
	createBankingInformation,
	endOk,
	hirms,
	hivppSingle,
	initOk,
	OK,
	sentOrders,
	TRANSFER,
	WARNINGS,
} from './creditTransferBank.js';
import { PAYEES, pain001 } from './painOrders.js';

vi.mock('../httpClient.js', async () => ({
	HttpClient: (await import('./creditTransferBank.js')).MockHttpClient,
}));

// Without a payee check and a TAN the order is segment 3
const DEBTOR_IBAN = 'DE89370400440532013000';
const executed = () => answer(OK, hirms(3, '0020::Auftrag ausgefuehrt.'));
const accepted = () => answer(OK, hirms(3, '3045::Auftrag angenommen, Status folgt.'));

describe('instant payments (HKIPZ)', () => {
	let config: FinTSConfig;
	let client: FinTSClient;

	const requireVop = (...kinds: string[]) => {
		const hkvpp = config.bankingInformation.bpd?.allowedTransactions.find(
			(t) => t.transId === 'HKVPP',
		);
		if (hkvpp) {
			hkvpp.params = { ...(hkvpp.params as HIVPPSParameter), vopRequiredTransactions: kinds };
		}
	};

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		const banking = createBankingInformation();
		banking.bpd?.allowedTransactions.push({
			transId: 'HKIPZ',
			versions: [2],
			tanRequired: false,
			params: { conversionAllowed: true, allowedPurposeCodes: '', supportedSepaFormats: [] },
		});
		banking.upd?.bankAccounts[0].allowedTransactions?.push({ transId: 'HKIPZ', numSignatures: 1 });
		config = FinTSConfig.fromBankingInformation('product', '1.0', banking, 'user', 'pin', 946);
		client = new FinTSClient(config);
		requireVop('HKCCS');
	});

	it('follows the BPD and the UPD and reads the parameters of HKIPZ', () => {
		expect(client.canTransfer(undefined, 'HKIPZ')).toBe(true);
		expect(client.canTransfer(ACCOUNT, 'HKIPZ')).toBe(true);
		expect(client.canTransfer('9876543210', 'HKIPZ')).toBe(false);
		expect(client.getTransferParameters('HKIPZ')).toEqual({
			kind: 'HKIPZ',
			versions: [2],
			tanRequired: false,
			vopRequired: false,
			conversionAllowed: true,
			formats: ['urn:iso:std:iso:20022:tech:xsd:pain.001.001.09'],
		});
	});

	it('marks the payment as instant and never allows a conversion', async () => {
		bank.responses.push(initOk(), executed(), endOk());

		const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });

		expect(sentOrders()).toEqual([['HKIDN', 'HKVVB', 'HKTAN'], ['HKIPZ'], ['HKEND']]);
		const order = bank.sent[1].findSegment<HKIPZSegment>('HKIPZ');
		expect(order?.conversionAllowed).toBe(false);
		expect(order?.sepaPainMessage).toContain('<LclInstrm><Cd>INST</Cd></LclInstrm>');
		expect(response).toMatchObject({ success: true, outcomeUncertain: false });
		expect(response.answers).toContainEqual(
			expect.objectContaining({ code: 20, segId: 'HKIPZ', aboutOrder: true }),
		);
	});

	it('ends unclear, never sent, when the bank accepts it without a final status (3045)', async () => {
		bank.responses.push(initOk(), accepted(), endOk());

		const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });

		expect(sentOrders()).toEqual([['HKIDN', 'HKVVB', 'HKTAN'], ['HKIPZ'], ['HKEND']]);
		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
		expect(response.failureReason).toMatch(/without its final status \(3045\)/);
	});

	it('does not take 0020 beside 3045 for an execution', async () => {
		bank.responses.push(
			initOk(),
			answer(OK, hirms(3, '0020::Auftrag ausgefuehrt.', '3045::Status folgt.')),
			endOk(),
		);

		const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });

		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
	});

	it('surfaces 3270 as a refusal and sends no standard transfer', async () => {
		bank.responses.push(
			initOk(),
			answer(WARNINGS, hirms(3, '3270::Echtzeitueberweisung nicht moeglich.')),
			endOk(),
		);

		const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });

		expect(sentOrders()).toEqual([['HKIDN', 'HKVVB', 'HKTAN'], ['HKIPZ'], ['HKEND']]);
		expect(response).toMatchObject({ success: false, outcomeUncertain: false });
		expect(response.failureReason).toMatch(/instant payment \(3270\).*not sent as a standard/);
		expect(response.answers).toContainEqual(
			expect.objectContaining({ code: 3270, segId: 'HKIPZ', aboutOrder: true }),
		);
	});

	it('stops for the caller on a payee mismatch before anything executes', async () => {
		requireVop('HKCCS', 'HKIPZ');
		bank.responses.push(initOk(), answer(WARNINGS, hirms(3, CHECK_RESULT), hivppSingle('RVNM')));

		const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });

		expect(sentOrders()[1]).toEqual(['HKVPP', 'HKIPZ', 'HKTAN']);
		expect(response).toMatchObject({
			success: true,
			requiresVopConfirmation: true,
			outcomeUncertain: false,
			vop: { result: 'noMatch' },
		});

		bank.responses.push(endOk());
		await client.cancelTransfer(response.transferId);
		expect(sentOrders().at(-1)).toEqual(['HKEND']);
		expect(sentOrders().flat()).not.toContain('HKCCS');
	});

	it('refuses a collective instant payment', async () => {
		await expect(client.transfer(ACCOUNT, [TRANSFER], { instant: true })).rejects.toThrow(/HKIPM/);
		expect(bank.sent).toHaveLength(0);
	});

	it('takes an instant document only as HKIPZ, and HKIPZ only with one', async () => {
		const instant = pain001([PAYEES[0]], { debtor: DEBTOR_IBAN, instant: true });
		const standard = pain001([PAYEES[0]], { debtor: DEBTOR_IBAN });

		await expect(
			client.sendTransferOrder(ACCOUNT, { kind: 'HKCCS', painMessage: instant }),
		).rejects.toThrow(SepaValidationError);
		await expect(
			client.sendTransferOrder(ACCOUNT, { kind: 'HKIPZ', painMessage: standard }),
		).rejects.toThrow(/marked as instant/);
		expect(bank.sent).toHaveLength(0);

		bank.responses.push(initOk(), executed(), endOk());
		const response = await client.sendTransferOrder(ACCOUNT, {
			kind: 'HKIPZ',
			painMessage: instant,
		});
		expect(response).toMatchObject({ success: true });
		expect(bank.sent[1].findSegment<HKIPZSegment>('HKIPZ')?.sepaPainMessage).toBe(instant);
	});
});
