import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import { SepaValidationError } from '../pain001Builder.js';
import type { HIVPPSParameter } from '../segments/HIVPPS.js';
import type { HKIPMSegment } from '../segments/HKIPM.js';
import type { HKIPZSegment } from '../segments/HKIPZ.js';
import {
	ACCOUNT,
	answer,
	bank,
	CHECK_RESULT,
	createBankingInformation,
	endOk,
	hirms,
	hitan,
	hivppSingle,
	initOk,
	OK,
	sentOrders,
	TAN_REQUIRED,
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

describe('collective instant payments (HKIPM)', () => {
	let config: FinTSConfig;
	let client: FinTSClient;
	const URN = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09';
	const TRANSFERS = PAYEES.slice(0, 2).map((payee) => ({
		name: payee.name,
		iban: payee.iban,
		amount: 0.01,
		purpose: 'Honorar November',
		endToEndId: payee.endToEndId,
	}));

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		const banking = createBankingInformation();
		banking.bpd?.allowedTransactions.push({
			transId: 'HKIPM',
			versions: [1],
			tanRequired: false,
			// HIIPMS v1 as an Atruvia bank sends it
			params: {
				maxTransfers: 2,
				sumRequired: true,
				unnamed: '',
				supportedSepaFormats: ['sepade:xsd:pain.001.001.09.xsd', URN],
			},
		});
		banking.upd?.bankAccounts[0].allowedTransactions?.push({ transId: 'HKIPM', numSignatures: 1 });
		config = FinTSConfig.fromBankingInformation('product', '1.0', banking, 'user', 'pin', 946);
		client = new FinTSClient(config);
	});

	const bpd = () => config.bankingInformation.bpd;

	it('follows the BPD and the UPD as for HKCCM', () => {
		expect(client.canTransfer(undefined, 'HKIPM')).toBe(true);
		expect(client.canTransfer(ACCOUNT, 'HKIPM')).toBe(true);
		expect(client.canTransfer('9876543210', 'HKIPM')).toBe(false);
		const banking = bpd();
		if (banking) {
			banking.allowedTransactions = banking.allowedTransactions.filter(
				(t) => t.transId !== 'HKIPM',
			);
		}
		expect(client.canTransfer(undefined, 'HKIPM')).toBe(false);
		expect(client.getTransferParameters('HKIPM')).toBeUndefined();
	});

	it('reads HIIPMS, its formats, and the payee check limit of HIVPPS', () => {
		expect(client.getTransferParameters('HKIPM')).toEqual({
			kind: 'HKIPM',
			versions: [1],
			tanRequired: false,
			vopRequired: false,
			maxTransfers: 2,
			sumRequired: true,
			formats: ['sepade:xsd:pain.001.001.09.xsd', URN],
			maxCheckedTransfers: undefined,
		});

		const hkvpp = bpd()?.allowedTransactions.find((t) => t.transId === 'HKVPP');
		if (hkvpp) {
			hkvpp.params = {
				...(hkvpp.params as HIVPPSParameter),
				maxOptInTransactions: 50,
				vopRequiredTransactions: ['HKCCS', 'HKIPM'],
			};
		}
		expect(client.getTransferParameters('HKIPM')).toMatchObject({
			vopRequired: true,
			maxCheckedTransfers: 50,
		});
	});

	it('takes the formats of HISPAS where HIIPMS lists none', () => {
		const hkipm = bpd()?.allowedTransactions.find((t) => t.transId === 'HKIPM');
		if (hkipm) hkipm.params = { maxTransfers: 2, sumRequired: true };
		expect(client.getTransferParameters('HKIPM')?.formats).toEqual([URN]);
	});

	it('sends several instant transfers as one HKIPM: the sum, no single bookings, marked INST', async () => {
		bank.responses.push(initOk(), answer(OK, hirms(3, '0020::Auftrag ausgefuehrt.')), endOk());

		const response = await client.transfer(ACCOUNT, TRANSFERS, { instant: true });

		expect(sentOrders()).toEqual([['HKIDN', 'HKVVB', 'HKTAN'], ['HKIPM'], ['HKEND']]);
		const order = bank.sent[1].findSegment<HKIPMSegment>('HKIPM');
		expect(order?.sum).toEqual({ value: 0.02, currency: 'EUR' });
		expect(order).not.toHaveProperty('singleBookings');
		expect(order?.sepaPainMessage).toContain('<LclInstrm><Cd>INST</Cd></LclInstrm>');
		expect(order?.sepaPainMessage.match(/<CdtTrfTxInf>/g)).toHaveLength(2);
		expect(response).toMatchObject({ success: true, outcomeUncertain: false });
		expect(response).not.toHaveProperty('instantStatus');
	});

	it('checks the bank’s limits and refuses single bookings before anything is sent', async () => {
		await expect(
			client.transfer(ACCOUNT, [...TRANSFERS, { ...TRANSFERS[0], endToEndId: 'E2E-3' }], {
				instant: true,
			}),
		).rejects.toThrow(/at most 2 transfers in one HKIPM/);
		await expect(
			client.transfer(ACCOUNT, TRANSFERS, { instant: true, singleBookings: true }),
		).rejects.toThrow(/HKIPM has no single bookings/);
		expect(bank.sent).toHaveLength(0);
	});

	it('takes an INST pain.001 as HKIPM, and only that', async () => {
		const instant = pain001(PAYEES.slice(0, 2), { debtor: DEBTOR_IBAN, instant: true });
		const standard = pain001(PAYEES.slice(0, 2), { debtor: DEBTOR_IBAN });

		await expect(
			client.sendTransferOrder(ACCOUNT, { kind: 'HKIPM', painMessage: standard }),
		).rejects.toThrow(/marked as instant/);
		expect(bank.sent).toHaveLength(0);

		bank.responses.push(initOk(), answer(OK, hirms(3, '0020::Auftrag ausgefuehrt.')), endOk());
		const response = await client.sendTransferOrder(ACCOUNT, {
			kind: 'HKIPM',
			painMessage: instant,
		});

		expect(response).toMatchObject({ success: true });
		expect(bank.sent[1].findSegment<HKIPMSegment>('HKIPM')?.sepaPainMessage).toBe(instant);
	});

	it('asks no status for a receipt (0010) of HKIPM: uncertain for the receipt', async () => {
		bank.responses.push(initOk(), answer(OK, hirms(3, '0010::Auftrag in Ausfuehrung.')), endOk());

		const response = await client.transfer(ACCOUNT, TRANSFERS, { instant: true });

		expect(sentOrders()).toEqual([['HKIDN', 'HKVVB', 'HKTAN'], ['HKIPM'], ['HKEND']]);
		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
		expect(response.failureReason).toMatch(/received the transfer \(0010\)/);
	});

	it('names the receipt (0010) of a TAN answer for HKIPM, not the authorisation sent', async () => {
		const hkipm = bpd()?.allowedTransactions.find((t) => t.transId === 'HKIPM');
		if (hkipm) hkipm.tanRequired = true;
		client.selectTanMethod(912);
		bank.responses.push(initOk(), answer(OK, hirms(4, TAN_REQUIRED), hitan()));
		const response = await client.transfer(ACCOUNT, TRANSFERS, { instant: true });
		expect(response).toMatchObject({ success: true, requiresTan: true });
		bank.responses.push(answer(OK, hirms(3, '0010::Auftrag in Ausfuehrung.')), endOk());

		const done = await client.transferWithTan('TAN-REF-1', '123456');

		expect(sentOrders().slice(1)).toEqual([['HKIPM', 'HKTAN'], ['HKTAN'], ['HKEND']]);
		expect(done).toMatchObject({ success: false, outcomeUncertain: true });
		expect(done.failureReason).toMatch(/received the transfer \(0010\)/);
	});
});
