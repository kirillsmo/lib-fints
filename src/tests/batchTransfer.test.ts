import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import { classifyTransferOutcome } from '../interactions/transferOutcome.js';
import { type CreditTransfer, SepaValidationError } from '../pain001Builder.js';
import type { HIVPPSParameter } from '../segments/HIVPPS.js';
import type { HKCCMSegment } from '../segments/HKCCM.js';
import type { HKVPASegment } from '../segments/HKVPA.js';
import {
	ACCOUNT,
	answer,
	bank,
	createBankingInformation,
	endOk,
	hirms,
	initOk,
	ORDER_MESSAGE_ID,
	PAYMENT_INFO_ID,
	sentOrders,
	WARNINGS,
} from './creditTransferBank.js';
import { PAYEES, pain001 } from './painOrders.js';

vi.mock('../httpClient.js', async () => ({
	HttpClient: (await import('./creditTransferBank.js')).MockHttpClient,
}));

// In the first message HKVPP is segment 3, HKCCM 4 and HKTAN 5; in the confirmation HKVPA
// is 3, HKCCM 4 and HKTAN 5

const TRANSFERS: CreditTransfer[] = PAYEES.slice(0, 2).map((payee) => ({
	name: payee.name,
	iban: payee.iban,
	amount: 0.01,
	purpose: 'Honorar November',
	endToEndId: payee.endToEndId,
}));

const OK_MESSAGE = "HIRMG:2:2+0010::Nachricht entgegengenommen.'";

/** The first answer: no result yet, a touchdown point, the approval held (3945) */
const pending = () =>
	answer(
		WARNINGS,
		hirms(3, '3040::Es liegen weitere Informationen vor.:TP-1'),
		"HIRMS:4:2:5+3905::Es wurde keine Challenge erzeugt.+3945::Freigabe ohne VOP-Bestaetigung nicht moeglich.'",
		"HIVPP:5:1:3+'",
	);

type Entry = [endToEndId: string, status: string];

/** A pain.002 about the collective order, one entry per transfer, with a tally if given */
function report(entries: Entry[], group: string, tally?: Record<string, number>): string {
	const counts = tally
		? Object.entries(tally)
				.map(
					([code, count]) =>
						`<NbOfTxsPerSts><DtldNbOfTxs>${count}</DtldNbOfTxs><DtldSts>${code}</DtldSts></NbOfTxsPerSts>`,
				)
				.join('')
		: '';
	const xml =
		'<?xml version="1.0" encoding="UTF-8"?>' +
		'<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.002.001.10"><CstmrPmtStsRpt>' +
		'<GrpHdr><MsgId>REPORT-1</MsgId><CreDtTm>2026-12-04T10:00:01</CreDtTm></GrpHdr>' +
		`<OrgnlGrpInfAndSts><OrgnlMsgId>${ORDER_MESSAGE_ID}</OrgnlMsgId><OrgnlMsgNmId>pain.001.001.09</OrgnlMsgNmId><GrpSts>${group}</GrpSts>${counts}</OrgnlGrpInfAndSts>` +
		`<OrgnlPmtInfAndSts><OrgnlPmtInfId>${PAYMENT_INFO_ID}</OrgnlPmtInfId>` +
		entries
			.map(
				([id, status]) =>
					`<TxInfAndSts><OrgnlEndToEndId>${id}</OrgnlEndToEndId><TxSts>${status}</TxSts>` +
					(status === 'RVMC'
						? '<StsRsnInf><AddtlInf>Erika Mustermann</AddtlInf></StsRsnInf>'
						: '') +
					'</TxInfAndSts>',
			)
			.join('') +
		'</OrgnlPmtInfAndSts></CstmrPmtStsRpt></Document>';
	return `HIVPP:5:1:3+@6@VOP-01+++urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.002.001.10+@${xml.length}@${xml}'`;
}

const polled = (hivpp: string, ...codes: string[]) =>
	answer(OK_MESSAGE, ...(codes.length ? [hirms(3, ...codes)] : []), hivpp);

const ALL_MATCH = report(
	[
		['E2E-1', 'RCVC'],
		['E2E-2', 'RCVC'],
	],
	'RCVC',
);

/** The confirmation's answer: HKVPA's own 0020, the order's code, 3076 to HKTAN */
const confirmed = (orderCode: string) =>
	answer(
		OK_MESSAGE,
		"HIRMS:3:2:3+0020::Ausfuehrungsbestaetigung nach Namensabgleich erhalten.'",
		`HIRMS:4:2:4+${orderCode}'`,
		"HIRMS:5:2:5+3076::Starke Kundenauthentifizierung nicht notwendig.'",
	);

describe('collective transfers (HKCCM)', () => {
	let config: FinTSConfig;
	let client: FinTSClient;

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		const banking = createBankingInformation();
		const bpd = banking.bpd;
		if (!bpd || !banking.upd) throw new Error('no banking information');
		bpd.allowedTransactions.push({
			transId: 'HKCCM',
			versions: [1],
			tanRequired: true,
			params: { maxTransfers: 3, sumRequired: true, singleBookingAllowed: false },
		});
		const hkvpp = bpd.allowedTransactions.find((t) => t.transId === 'HKVPP');
		if (hkvpp) {
			hkvpp.params = {
				...(hkvpp.params as HIVPPSParameter),
				maxOptInTransactions: 3,
				vopRequiredTransactions: ['HKCCS', 'HKCCM'],
			};
		}
		banking.upd.bankAccounts[0].allowedTransactions?.push({ transId: 'HKCCM', numSignatures: 1 });
		config = FinTSConfig.fromBankingInformation('product', '1.0', banking, 'user', 'pin', 946);
		client = new FinTSClient(config);
		vi.spyOn(
			FinTSClient.prototype as unknown as { sleep: (milliseconds: number) => Promise<void> },
			'sleep',
		).mockResolvedValue();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const hkccm = () =>
		config.bankingInformation.bpd?.allowedTransactions.find((t) => t.transId === 'HKCCM');
	const vopParams = () =>
		config.bankingInformation.bpd?.allowedTransactions.find((t) => t.transId === 'HKVPP')
			?.params as HIVPPSParameter;

	describe('canBatchTransfer', () => {
		it('is true for a bank and an account that offer HKCCM', () => {
			expect(client.canBatchTransfer()).toBe(true);
			expect(client.canBatchTransfer(ACCOUNT)).toBe(true);
		});

		it('is false for an account the UPD does not allow it from, or a bank without HKCCM', () => {
			expect(client.canBatchTransfer('9876543210')).toBe(false);
			const bpd = config.bankingInformation.bpd;
			if (bpd)
				bpd.allowedTransactions = bpd.allowedTransactions.filter((t) => t.transId !== 'HKCCM');
			expect(client.canBatchTransfer()).toBe(false);
			expect(client.canTransfer(ACCOUNT)).toBe(true);
		});
	});

	it('reads the parameters of HKCCM from the BPD', () => {
		expect(client.getTransferParameters('HKCCM')).toEqual({
			kind: 'HKCCM',
			versions: [1],
			tanRequired: true,
			vopRequired: true,
			maxTransfers: 3,
			sumRequired: true,
			singleBookingAllowed: false,
			maxCheckedTransfers: 3,
		});
		expect(client.getTransferParameters('HKCCS')).toMatchObject({ vopRequired: true });
	});

	it('checks every payee, goes on in the same dialog only on confirmTransfer(), and is sent on 0020 to HKCCM', async () => {
		bank.responses.push(initOk(), pending(), polled(ALL_MATCH, '0025::Keine Namensabweichung.'));

		const response = await client.batchTransfer(ACCOUNT, TRANSFERS);

		expect(sentOrders()).toEqual([
			['HKIDN', 'HKVVB', 'HKTAN'],
			['HKVPP', 'HKCCM', 'HKTAN'],
			['HKVPP'],
		]);
		const segment = bank.sent[1].findSegment<HKCCMSegment>('HKCCM');
		expect(segment).toMatchObject({ sum: { value: 0.02, currency: 'EUR' } });
		expect(segment?.singleBookings).toBeUndefined();
		expect(segment?.sepaPainMessage.match(/<CdtTrfTxInf>/g)).toHaveLength(2);
		expect(response).toMatchObject({
			success: true,
			requiresVopConfirmation: true,
			endToEndId: 'E2E-1',
			vop: {
				result: 'match',
				transactions: [
					{ endToEndId: 'E2E-1', result: 'match', code: 'RCVC' },
					{ endToEndId: 'E2E-2', result: 'match', code: 'RCVC' },
				],
			},
		});

		bank.responses.push(confirmed('0020::Auftrag ausgefuehrt.'), endOk());
		const done = await client.confirmTransfer(response.transferId);

		expect(sentOrders()[3]).toEqual(['HKVPA', 'HKCCM', 'HKTAN']);
		expect(bank.sent[3].findSegment<HKVPASegment>('HKVPA')?.vopId).toBe('VOP-01');
		expect(bank.sent[3].findSegment<HKCCMSegment>('HKCCM')?.sepaPainMessage).toBe(
			segment?.sepaPainMessage,
		);
		expect(done).toMatchObject({ success: true, outcomeUncertain: false });
		expect(done.answers).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 20, segId: 'HKVPA', aboutOrder: false }),
				expect.objectContaining({ code: 20, segId: 'HKCCM', aboutOrder: true }),
				expect.objectContaining({ code: 3076, segId: 'HKTAN', tanFor: 'HKCCM' }),
			]),
		);
		expect(classifyTransferOutcome(done.answers)).toBe('sent');
	});

	it('takes HKVPA’s own 0020 beside a refused HKCCM for no execution', async () => {
		bank.responses.push(initOk(), pending(), polled(ALL_MATCH));
		const response = await client.batchTransfer(ACCOUNT, TRANSFERS);
		bank.responses.push(confirmed('9210::Auftrag abgelehnt.'), endOk());

		const done = await client.confirmTransfer(response.transferId);

		expect(done).toMatchObject({ success: false });
		expect(classifyTransferOutcome(done.answers)).toBe('refused');
	});

	it('names the transfer that deviates, with the bank’s name for it, and ends without HKVPA on cancelTransfer()', async () => {
		bank.responses.push(
			initOk(),
			pending(),
			polled(
				report(
					[
						['E2E-1', 'RCVC'],
						['E2E-2', 'RVMC'],
					],
					'RVCM',
					{ RCVC: 1, RVMC: 1, RVNM: 0, RVNA: 0 },
				),
			),
		);

		const response = await client.batchTransfer(ACCOUNT, TRANSFERS);

		expect(response).toMatchObject({
			requiresVopConfirmation: true,
			vop: {
				result: 'closeMatch',
				transactions: [
					{ endToEndId: 'E2E-1', result: 'match' },
					{ endToEndId: 'E2E-2', result: 'closeMatch', suggestedName: 'Erika Mustermann' },
				],
			},
		});

		bank.responses.push(endOk());
		await client.cancelTransfer(response.transferId);

		expect(sentOrders().slice(3)).toEqual([['HKEND']]);
		expect(classifyTransferOutcome(response.answers)).toBe('unclear');
	});

	it.each([
		['leaves a transfer out', report([['E2E-1', 'RCVC']], 'RCVC'), [], /every transfer/],
		[
			'names a transfer twice',
			report(
				[
					['E2E-1', 'RCVC'],
					['E2E-1', 'RCVC'],
				],
				'RCVC',
			),
			[],
			/each result/,
		],
		[
			'tallies other results than it names',
			report(
				[
					['E2E-1', 'RCVC'],
					['E2E-2', 'RVNM'],
				],
				'RVCM',
				{ RCVC: 2, RVNM: 0 },
			),
			[],
			/contradicts/,
		],
		[
			'names a match for the group beside a deviation',
			report(
				[
					['E2E-1', 'RCVC'],
					['E2E-2', 'RVNM'],
				],
				'RCVC',
			),
			[],
			/contradicts/,
		],
		[
			'names a deviation beside 0025',
			report(
				[
					['E2E-1', 'RCVC'],
					['E2E-2', 'RVNM'],
				],
				'RVCM',
			),
			['0025::Keine Namensabweichung.'],
			/0025/,
		],
	])('stops at a report that %s, without sending anything more', async (_, hivpp, codes, reason) => {
		bank.responses.push(initOk(), pending(), polled(hivpp, ...codes), endOk());

		const response = await client.batchTransfer(ACCOUNT, TRANSFERS);

		expect(response).toMatchObject({
			success: false,
			requiresVopConfirmation: false,
			outcomeUncertain: false,
		});
		expect(response.failureReason).toMatch(reason);
		expect(sentOrders().slice(3)).toEqual([['HKEND']]);
	});

	it('throws when the confirmation’s answer is lost before any receipt, and sends the order no more', async () => {
		bank.responses.push(initOk(), pending(), polled(ALL_MATCH));
		const response = await client.batchTransfer(ACCOUNT, TRANSFERS);
		bank.responses.push(new Error('connection reset'), endOk());

		// Nothing the bank said allows an execution yet: the error itself says the outcome is unknown
		await expect(client.confirmTransfer(response.transferId)).rejects.toThrow('connection reset');
		await expect(client.confirmTransfer(response.transferId)).rejects.toThrow(/no transfer/);
		expect(sentOrders().filter((segments) => segments.includes('HKCCM'))).toHaveLength(2);
	});

	it('leaves the outcome open when the answer is lost after the bank received the order', async () => {
		bank.responses.push(
			initOk(),
			answer(
				WARNINGS,
				hirms(3, '3040::Es liegen weitere Informationen vor.:TP-1'),
				"HIRMS:4:2:4+0010::Auftrag entgegengenommen.'",
				"HIRMS:5:2:5+3905::Es wurde keine Challenge erzeugt.'",
				"HIVPP:5:1:3+'",
			),
			new Error('connection reset'),
			endOk(),
		);

		const response = await client.batchTransfer(ACCOUNT, TRANSFERS);

		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
		expect(classifyTransferOutcome(response.answers)).toBe('unclear');
		expect(sentOrders().filter((segments) => segments.includes('HKCCM'))).toHaveLength(1);
	});

	it('refuses before anything is sent what the bank or the account does not allow', async () => {
		const three = [
			...TRANSFERS,
			{ ...TRANSFERS[0], endToEndId: 'E2E-3' },
			{ ...TRANSFERS[0], endToEndId: 'E2E-4' },
		];

		await expect(client.batchTransfer(ACCOUNT, three)).rejects.toThrow(/at most 3 transfers/);
		await expect(
			client.batchTransfer(ACCOUNT, TRANSFERS, { singleBookings: true }),
		).rejects.toThrow(/single bookings/);
		await expect(
			client.batchTransfer(ACCOUNT, [TRANSFERS[0], { ...TRANSFERS[1], endToEndId: 'E2E-1' }]),
		).rejects.toThrow(SepaValidationError);
		await expect(client.batchTransfer(ACCOUNT, [TRANSFERS[0]])).rejects.toThrow(/send it as HKCCS/);
		await expect(client.batchTransfer('9876543210', TRANSFERS)).rejects.toThrow(
			/does not allow SEPA credit transfers \(HKCCM\)/,
		);
		vopParams().maxOptInTransactions = 1;
		await expect(client.batchTransfer(ACCOUNT, TRANSFERS)).rejects.toThrow(
			/checks the payees of at most 1/,
		);
		expect(bank.sent).toEqual([]);
	});

	it('asks for single bookings where the bank allows them, and books nothing as one line', async () => {
		(hkccm()?.params as { singleBookingAllowed: boolean }).singleBookingAllowed = true;
		bank.responses.push(initOk(), pending(), polled(ALL_MATCH));

		await client.batchTransfer(ACCOUNT, TRANSFERS, { singleBookings: true });

		const segment = bank.sent[1].findSegment<HKCCMSegment>('HKCCM');
		expect(segment?.singleBookings).toBe(true);
		expect(segment?.sepaPainMessage).toContain('<BtchBookg>false</BtchBookg>');
	});

	it('sends a collective pain.001 the caller built, and refuses single bookings it contradicts', async () => {
		(hkccm()?.params as { singleBookingAllowed: boolean }).singleBookingAllowed = true;
		const painMessage = pain001(PAYEES.slice(0, 2), { batchBooking: true });

		await expect(
			client.sendTransferOrder(ACCOUNT, { kind: 'HKCCM', painMessage, singleBookings: true }),
		).rejects.toThrow(expect.objectContaining({ field: 'BtchBookg' }));
		expect(bank.sent).toEqual([]);

		bank.responses.push(initOk(), pending(), polled(ALL_MATCH));
		const response = await client.sendTransferOrder(ACCOUNT, { kind: 'HKCCM', painMessage });

		expect(bank.sent[1].findSegment<HKCCMSegment>('HKCCM')?.sepaPainMessage).toBe(painMessage);
		expect(response.vop?.transactions?.map((t) => t.endToEndId)).toEqual(['E2E-1', 'E2E-2']);
	});
});
