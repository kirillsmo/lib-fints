import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import { classifyTransferOutcome } from '../interactions/transferOutcome.js';
import { SepaValidationError } from '../pain001Builder.js';
import { encode } from '../segment.js';
import type { HIVPPSParameter } from '../segments/HIVPPS.js';
import type { HKIPSSegment } from '../segments/HKIPS.js';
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
	ORDER_MESSAGE_ID,
	sentOrders,
	TRANSFER,
	WARNINGS,
} from './creditTransferBank.js';
import { PAYEES, pain001 } from './painOrders.js';

vi.mock('../httpClient.js', async () => ({
	HttpClient: (await import('./creditTransferBank.js')).MockHttpClient,
}));

// Without a payee check and a TAN the order is segment 3; so is HKIPS in a status request

const DEBTOR_IBAN = 'DE89370400440532013000';
const accepted = (orderId = 'IP-ORDER-1') =>
	answer(OK, hirms(3, '3045::Auftrag angenommen, Status folgt.'), `HIIPZ:4:2:3+${orderId}'`);
const status = (value: number, orderId = 'IP-ORDER-1') =>
	answer(
		OK,
		hirms(3, '0020::Auftrag ausgefuehrt.'),
		`HIIPS:4:1:3+${DEBTOR_IBAN}+++${orderId}++${value}'`,
	);

describe('instant payments (HKIPZ, HKIPM)', () => {
	let config: FinTSConfig;
	let client: FinTSClient;
	let sleep: ReturnType<typeof vi.fn<(milliseconds: number) => Promise<void>>>;

	const transaction = (transId: string) =>
		config.bankingInformation.bpd?.allowedTransactions.find((t) => t.transId === transId);
	const requireVop = (...kinds: string[]) => {
		const hkvpp = transaction('HKVPP');
		if (hkvpp) {
			hkvpp.params = { ...(hkvpp.params as HIVPPSParameter), vopRequiredTransactions: kinds };
		}
	};

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		const banking = createBankingInformation();
		const bpd = banking.bpd;
		if (!bpd || !banking.upd) throw new Error('no banking information');
		bpd.allowedTransactions.push(
			{
				transId: 'HKIPZ',
				versions: [2],
				tanRequired: false,
				params: { conversionAllowed: true, allowedPurposeCodes: '', supportedSepaFormats: [] },
			},
			{
				transId: 'HKIPS',
				versions: [1],
				tanRequired: false,
				params: { minWaitSeconds: 3, supportedSepaFormats: [] },
			},
		);
		banking.upd.bankAccounts[0].allowedTransactions?.push({ transId: 'HKIPZ', numSignatures: 1 });
		config = FinTSConfig.fromBankingInformation('product', '1.0', banking, 'user', 'pin', 946);
		client = new FinTSClient(config);
		requireVop('HKCCS');
		sleep = vi.fn<(milliseconds: number) => Promise<void>>().mockResolvedValue(undefined);
		vi.spyOn(
			FinTSClient.prototype as unknown as { sleep: (milliseconds: number) => Promise<void> },
			'sleep',
		).mockImplementation(sleep);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('canInstantTransfer and canInstantBatchTransfer', () => {
		it('follow the BPD and the UPD', () => {
			expect(client.canInstantTransfer()).toBe(true);
			expect(client.canInstantTransfer(ACCOUNT)).toBe(true);
			expect(client.canInstantTransfer('9876543210')).toBe(false);
			// HKIPM only when the bank lists it
			expect(client.canInstantBatchTransfer()).toBe(false);
			config.bankingInformation.bpd?.allowedTransactions.push({
				transId: 'HKIPM',
				versions: [1],
				tanRequired: false,
				params: { maxTransfers: 500, sumRequired: true },
			} as never);
			expect(client.canInstantBatchTransfer()).toBe(true);
			expect(client.getTransferParameters('HKIPM')).toMatchObject({
				maxTransfers: 500,
				sumRequired: true,
				singleBookingAllowed: false,
			});
		});

		it('reads the parameters of HKIPZ', () => {
			expect(client.getTransferParameters('HKIPZ')).toMatchObject({
				kind: 'HKIPZ',
				versions: [2],
				vopRequired: false,
				conversionAllowed: true,
				statusQuery: true,
				formats: ['urn:iso:std:iso:20022:tech:xsd:pain.001.001.09'],
			});
		});
	});

	it('marks the payment as instant, never allows a conversion, and is sent on status 7 after 3045', async () => {
		bank.responses.push(initOk(), accepted(), status(3), status(7), endOk());

		const response = await client.instantTransfer(ACCOUNT, TRANSFER);

		expect(sentOrders()).toEqual([
			['HKIDN', 'HKVVB', 'HKTAN'],
			['HKIPZ'],
			['HKIPS'],
			['HKIPS'],
			['HKEND'],
		]);
		const order = bank.sent[1].findSegment<HKIPZSegment>('HKIPZ');
		expect(order?.conversionAllowed).toBe(false);
		expect(order?.sepaPainMessage).toContain('<LclInstrm><Cd>INST</Cd></LclInstrm>');
		expect(bank.sent[2].findSegment<HKIPSSegment>('HKIPS')).toMatchObject({
			orderId: 'IP-ORDER-1',
			supportedPainMessages: ['urn:iso:std:iso:20022:tech:xsd:pain.002.001.10'],
		});
		// HIIPSS asks for 3 seconds before each request
		expect(sleep).toHaveBeenCalledWith(3000);
		expect(response).toMatchObject({ success: true, outcomeUncertain: false });
		expect(response.answers).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 3045, segId: 'HKIPZ', aboutOrder: true }),
				expect.objectContaining({ code: 20, segId: 'HKIPS', aboutOrder: false }),
				expect.objectContaining({ code: 0, paymentStatus: 7, aboutOrder: true }),
			]),
		);
		expect(classifyTransferOutcome(response.answers)).toBe('sent');
	});

	it('ends unclear, never sent, when the bank reports no final status in 10 requests', async () => {
		bank.responses.push(
			initOk(),
			accepted(),
			...Array.from({ length: 10 }, () => status(3)),
			endOk(),
		);

		const response = await client.instantTransfer(ACCOUNT, TRANSFER);

		expect(sentOrders().filter((ids) => ids[0] === 'HKIPS')).toHaveLength(10);
		expect(sentOrders().at(-1)).toEqual(['HKEND']);
		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
		expect(response.failureReason).toMatch(/no final status.*received the transfer \(3045\)/);
		expect(classifyTransferOutcome(response.answers)).toBe('unclear');
	});

	it('ends refused on a rejecting status', async () => {
		bank.responses.push(initOk(), accepted(), status(9), endOk());

		const response = await client.instantTransfer(ACCOUNT, TRANSFER);

		expect(response).toMatchObject({ success: false, outcomeUncertain: false });
		expect(response.failureReason).toMatch(/rejected \(status 9\).*not executed/);
		expect(classifyTransferOutcome(response.answers)).toBe('refused');
	});

	it('ends unclear on 3045 without a reference to ask for the status', async () => {
		bank.responses.push(
			initOk(),
			answer(OK, hirms(3, '3045::Auftrag angenommen, Status folgt.')),
			endOk(),
		);

		const response = await client.instantTransfer(ACCOUNT, TRANSFER);

		expect(sentOrders().slice(2)).toEqual([['HKEND']]);
		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
	});

	it('surfaces 3270 as a refusal and sends no standard transfer', async () => {
		bank.responses.push(
			initOk(),
			answer(WARNINGS, hirms(3, '3270::Echtzeitueberweisung nicht moeglich.')),
			endOk(),
		);

		const response = await client.instantTransfer(ACCOUNT, TRANSFER);

		expect(sentOrders()).toEqual([['HKIDN', 'HKVVB', 'HKTAN'], ['HKIPZ'], ['HKEND']]);
		expect(response).toMatchObject({ success: false, outcomeUncertain: false });
		expect(response.failureReason).toMatch(/instant payment \(3270\).*not sent as a standard/);
		expect(response.bankAnswers.map((a) => a.code)).toContain(3270);
		expect(response.answers).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 3270, segId: 'HKIPZ', aboutOrder: true }),
			]),
		);
		expect(classifyTransferOutcome(response.answers)).toBe('refused');
	});

	it('stops for the caller on a payee mismatch before anything executes', async () => {
		requireVop('HKCCS', 'HKIPZ');
		bank.responses.push(initOk(), answer(WARNINGS, hirms(3, CHECK_RESULT), hivppSingle('RVNM')));

		const response = await client.instantTransfer(ACCOUNT, TRANSFER);

		expect(sentOrders()[1]).toEqual(['HKVPP', 'HKIPZ', 'HKTAN']);
		expect(response).toMatchObject({
			success: true,
			requiresVopConfirmation: true,
			outcomeUncertain: false,
			vop: { result: 'noMatch' },
		});
		expect(classifyTransferOutcome(response.answers)).toBe('unclear');

		bank.responses.push(endOk());
		await client.cancelTransfer(response.transferId);
		expect(sentOrders().at(-1)).toEqual(['HKEND']);
		expect(sentOrders().flat()).not.toContain('HKCCS');
	});

	it('ends unclear on 3045 to a collective instant payment: its status is not asked for', async () => {
		config.bankingInformation.bpd?.allowedTransactions.push({
			transId: 'HKIPM',
			versions: [1],
			tanRequired: false,
		} as never);
		config.bankingInformation.upd?.bankAccounts[0].allowedTransactions?.push({
			transId: 'HKIPM',
			numSignatures: 1,
		});
		bank.responses.push(
			initOk(),
			answer(OK, hirms(3, '3045::Auftrag angenommen, Status folgt.'), "HIIPZ:4:2:3+IP-ORDER-2'"),
			endOk(),
		);
		const transfers = PAYEES.slice(0, 2).map((payee) => ({
			name: payee.name,
			iban: payee.iban,
			amount: 0.01,
			purpose: 'Honorar',
			endToEndId: payee.endToEndId,
		}));

		const response = await client.instantBatchTransfer(ACCOUNT, transfers);

		expect(sentOrders()[1]).toEqual(['HKIPM']);
		// Sent with 4 fields, the sum but no single booking field (unconfirmed layout, see HKIPM)
		const hkipm = bank.sent[1].segments.find((segment) => segment.header.segId === 'HKIPM');
		expect(encode(hkipm as never)).toMatch(
			/^HKIPM:\d+:1\+[^+]+\+0,02:EUR\+urn\?:iso[^+]+\+@\d+@<\?xml[^']*<\/Document>'$/,
		);
		expect(sentOrders().flat()).not.toContain('HKIPS');
		expect(response).toMatchObject({ success: false, outcomeUncertain: true });
	});

	describe('as an Atruvia bank answered it (2026-12-07): 0010 with a reference, neither 0020 nor 3045', () => {
		// Codes and layout as received; texts, IDs and accounts replaced. In the first message
		// HKVPP is segment 3, HKIPZ 4 and HKTAN 5; in the confirmation HKVPA 3, HKIPZ 4, HKTAN 5.
		const REPORT_FORMAT = 'sepade.pain.002.001.10.xsd';
		const open = () =>
			answer(
				"HIRMG:2:2+3060::Bitte beachten Sie die Hinweise.'",
				hirms(3, '3040::Es liegen weitere Informationen vor.:staticscrollref'),
				"HIRMS:4:2:5+3905::Es wurde keine Challenge erzeugt.+3945::Freigabe ohne VOP-Bestaetigung nicht moeglich.'",
				"HIVPP:5:1:3+'",
			);
		const report =
			`<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.002.001.10"><CstmrPmtStsRpt>` +
			`<GrpHdr><MsgId>REPORT-1</MsgId><CreDtTm>2026-12-07T12:00:00</CreDtTm></GrpHdr>` +
			`<OrgnlGrpInfAndSts><OrgnlMsgId>${ORDER_MESSAGE_ID}</OrgnlMsgId><OrgnlMsgNmId>pain.001.001.09</OrgnlMsgNmId><GrpSts>RCVC</GrpSts></OrgnlGrpInfAndSts>` +
			`<OrgnlPmtInfAndSts><TxInfAndSts><TxSts>RCVC</TxSts></TxInfAndSts></OrgnlPmtInfAndSts>` +
			`</CstmrPmtStsRpt></Document>`;
		const polled = () =>
			answer(
				"HIRMG:2:2+0010::Nachricht entgegengenommen.'",
				hirms(3, '0020::Auftrag ausgefuehrt.', '0025::Keine Namensabweichung.'),
				`HIVPP:5:1:3+@6@VOPID1+++${REPORT_FORMAT}+@${report.length}@${report}'`,
			);
		/** HKVPA's own 0020, 0010 to HKIPZ with HIIPZ's reference alone, 3076 to HKTAN */
		const inExecution = (hiipz = "HIIPZ:6:1:4+IP-ORDER-7'") =>
			answer(
				"HIRMG:2:2+0010::Nachricht entgegengenommen.'",
				"HIRMS:3:2:3+0020::Ausfuehrungsbestaetigung nach Namensabgleich erhalten.'",
				"HIRMS:4:2:4+0010::Auftrag in Ausfuehrung - bitte Umsaetze pruefen.'",
				"HIRMS:5:2:5+3076::Starke Kundenauthentifizierung nicht notwendig.'",
				...(hiipz ? [hiipz] : []),
			);

		const confirm = async () => {
			requireVop('HKCCS', 'HKIPZ');
			const hkvpp = transaction('HKVPP');
			if (hkvpp) {
				hkvpp.tanRequired = true;
				hkvpp.params = {
					...(hkvpp.params as HIVPPSParameter),
					supportedReportFormats: REPORT_FORMAT,
				};
			}
			bank.responses.push(initOk(), open(), polled());
			const response = await client.instantTransfer(ACCOUNT, TRANSFER);
			expect(response).toMatchObject({ requiresVopConfirmation: true, vop: { result: 'match' } });
			return response.transferId;
		};

		it('asks HKIPS with the reference and is sent on status 7', async () => {
			const transferId = await confirm();
			bank.responses.push(inExecution(), status(3, 'IP-ORDER-7'), status(7, 'IP-ORDER-7'), endOk());

			const done = await client.confirmTransfer(transferId);

			expect(sentOrders().slice(3)).toEqual([
				['HKVPA', 'HKIPZ', 'HKTAN'],
				['HKIPS'],
				['HKIPS'],
				['HKEND'],
			]);
			expect(bank.sent[4].findSegment<HKIPSSegment>('HKIPS')?.orderId).toBe('IP-ORDER-7');
			expect(sleep).toHaveBeenCalledWith(3000);
			expect(done).toMatchObject({ success: true, outcomeUncertain: false });
			expect(done.answers).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ code: 10, segId: 'HKIPZ', aboutOrder: true }),
					expect.objectContaining({ code: 0, paymentStatus: 7, aboutOrder: true }),
				]),
			);
			expect(classifyTransferOutcome(done.answers)).toBe('sent');
		});

		it('waits the minimum HIIPSS names before each HKIPS, 35 s at this bank', async () => {
			const hkips = transaction('HKIPS');
			if (hkips) hkips.params = { minWaitSeconds: 35, supportedSepaFormats: [] };
			const transferId = await confirm();
			bank.responses.push(inExecution(), status(7, 'IP-ORDER-7'), endOk());

			await client.confirmTransfer(transferId);

			expect(sleep).toHaveBeenCalledWith(35000);
			expect(sleep.mock.calls.every(([ms]) => ms !== 30000)).toBe(true);
		});

		it('ends refused on a rejecting status, and unclear with none in 10 requests', async () => {
			let transferId = await confirm();
			bank.responses.push(inExecution(), status(6, 'IP-ORDER-7'), endOk());
			const rejected = await client.confirmTransfer(transferId);
			expect(rejected).toMatchObject({ success: false, outcomeUncertain: false });
			expect(classifyTransferOutcome(rejected.answers)).toBe('refused');

			bank.sent = [];
			transferId = await confirm();
			bank.responses.push(
				inExecution(),
				...Array.from({ length: 10 }, () => status(3, 'IP-ORDER-7')),
				endOk(),
			);
			const open10 = await client.confirmTransfer(transferId);
			expect(sentOrders().filter((ids) => ids[0] === 'HKIPS')).toHaveLength(10);
			expect(open10).toMatchObject({ success: false, outcomeUncertain: true });
			expect(classifyTransferOutcome(open10.answers)).toBe('unclear');
		});

		it('asks nothing after 0010 without a reference: unclear, as before', async () => {
			const transferId = await confirm();
			bank.responses.push(inExecution(''), endOk());
			const done = await client.confirmTransfer(transferId);
			expect(sentOrders().flat()).not.toContain('HKIPS');
			expect(classifyTransferOutcome(done.answers)).toBe('unclear');
		});
	});

	describe('sendTransferOrder', () => {
		it('takes an instant document only as HKIPZ or HKIPM, and HKIPZ only with one', async () => {
			const instant = pain001([PAYEES[0]], { debtor: DEBTOR_IBAN, instant: true });
			const standard = pain001([PAYEES[0]], { debtor: DEBTOR_IBAN });

			await expect(
				client.sendTransferOrder(ACCOUNT, { kind: 'HKCCS', painMessage: instant }),
			).rejects.toThrow(SepaValidationError);
			await expect(
				client.sendTransferOrder(ACCOUNT, { kind: 'HKIPZ', painMessage: standard }),
			).rejects.toThrow(/marked as instant/);
			expect(bank.sent).toHaveLength(0);

			bank.responses.push(initOk(), accepted(), status(7), endOk());
			const response = await client.sendTransferOrder(ACCOUNT, {
				kind: 'HKIPZ',
				painMessage: instant,
			});
			expect(response).toMatchObject({ success: true });
			expect(bank.sent[1].findSegment<HKIPZSegment>('HKIPZ')?.sepaPainMessage).toBe(instant);
		});
	});
});
