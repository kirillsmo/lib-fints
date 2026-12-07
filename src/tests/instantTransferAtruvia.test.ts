import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import type { CreditTransfer } from '../pain001Builder.js';
import type { HIVPPSParameter } from '../segments/HIVPPS.js';
import type { HKIPMSegment } from '../segments/HKIPM.js';
import type { HKIPSSegment } from '../segments/HKIPS.js';
import type { HKTANSegment } from '../segments/HKTAN.js';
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
	ORDER_MESSAGE_ID,
	PAYMENT_INFO_ID,
	sentOrders,
	TRANSFER,
	WARNINGS,
} from './creditTransferBank.js';
import { PAYEES } from './painOrders.js';

vi.mock('../httpClient.js', async () => ({
	HttpClient: (await import('./creditTransferBank.js')).MockHttpClient,
}));

// Instant payments as an Atruvia bank answered them (2026-12-07): codes and layout as
// received; texts, references and accounts replaced. In the first message HKVPP is segment
// 3, the order 4 and HKTAN 5; in the confirmation HKVPA is 3, the order 4 and HKTAN 5; in a
// status query HKTAN is 3; HKIPS is 3.

/** HIIPZ's reference: 27 characters, no status */
const REFERENCE = 'IPZ20261207123456789ABCDEFG';
const DEBTOR_IBAN = 'DE89370400440532013000';
const MATCH = '0025::Keine Namensabweichung.';
const PUSH = '3955::Bitte bestaetigen Sie den Auftrag in Ihrer App.';
const STILL_PENDING = '3956::Freigabe noch ausstehend.';
const IN_EXECUTION = '0010::Auftrag in Ausfuehrung.';

const hiipz = (refSegNr: number) => `HIIPZ:6:1:${refSegNr}+${REFERENCE}'`;
const hiips = (status?: number) => `HIIPS:4:1:3+${DEBTOR_IBAN}+++${REFERENCE}++${status ?? ''}'`;
/** The answer to HKIPS: 0020 to it, and the status if the bank gives one */
const statusAnswer = (status?: number) =>
	answer(OK, hirms(3, '0020::Auftrag ausgefuehrt.'), hiips(status));
/** The push, to the confirmation: HKVPA's own 0020, 3955 to HKTAN and the challenge */
const pushed = () => answer(OK, hirms(3, '0020::Auftrag ausgefuehrt.'), hirms(5, PUSH), hitan());
const stillPending = () => answer(WARNINGS, hirms(3, STILL_PENDING), hitan('TAN-REF-1', 'S'));

const TRANSFERS: CreditTransfer[] = PAYEES.slice(0, 2).map((payee) => ({
	name: payee.name,
	iban: payee.iban,
	amount: 0.01,
	purpose: 'Honorar November',
	endToEndId: payee.endToEndId,
}));

/** The bank's report for the collective order: every transfer matches */
function allMatch(): string {
	const xml =
		'<?xml version="1.0" encoding="UTF-8"?>' +
		'<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.002.001.10"><CstmrPmtStsRpt>' +
		'<GrpHdr><MsgId>REPORT-1</MsgId><CreDtTm>2026-12-07T10:00:01</CreDtTm></GrpHdr>' +
		`<OrgnlGrpInfAndSts><OrgnlMsgId>${ORDER_MESSAGE_ID}</OrgnlMsgId><OrgnlMsgNmId>pain.001.001.09</OrgnlMsgNmId><GrpSts>RCVC</GrpSts></OrgnlGrpInfAndSts>` +
		`<OrgnlPmtInfAndSts><OrgnlPmtInfId>${PAYMENT_INFO_ID}</OrgnlPmtInfId>` +
		TRANSFERS.map(
			(transfer) =>
				`<TxInfAndSts><OrgnlEndToEndId>${transfer.endToEndId}</OrgnlEndToEndId><TxSts>RCVC</TxSts></TxInfAndSts>`,
		).join('') +
		'</OrgnlPmtInfAndSts></CstmrPmtStsRpt></Document>';
	return `HIVPP:5:1:3+@6@VOP-01+++urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.002.001.10+@${xml.length}@${xml}'`;
}

describe('instant payments as an Atruvia bank answered them (2026-12-07)', () => {
	let config: FinTSConfig;
	let client: FinTSClient;
	let sleep: MockInstance<(milliseconds: number) => Promise<void>>;

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		const banking = createBankingInformation();
		const bpd = banking.bpd;
		if (!bpd || !banking.upd) throw new Error('no banking information');
		bpd.allowedTransactions.push(
			// HKIPZ v1 only: no conversion flag
			{ transId: 'HKIPZ', versions: [1], tanRequired: true, params: {} },
			{
				transId: 'HKIPM',
				versions: [1],
				tanRequired: true,
				params: {
					maxTransfers: 999,
					sumRequired: true,
					unnamed: '',
					supportedSepaFormats: ['urn:iso:std:iso:20022:tech:xsd:pain.001.001.09'],
				},
			},
			// HKIPS v1 without a TAN, 35 s before the bank knows anything
			{ transId: 'HKIPS', versions: [1], tanRequired: false, params: { minWaitSeconds: 35 } },
		);
		const hkvpp = bpd.allowedTransactions.find((t) => t.transId === 'HKVPP');
		if (hkvpp) {
			hkvpp.params = {
				...(hkvpp.params as HIVPPSParameter),
				maxOptInTransactions: 999,
				vopRequiredTransactions: ['HKCCS', 'HKIPZ', 'HKIPM'],
			};
		}
		banking.upd.bankAccounts[0].allowedTransactions?.push(
			{ transId: 'HKIPZ', numSignatures: 1 },
			{ transId: 'HKIPM', numSignatures: 1 },
		);
		config = FinTSConfig.fromBankingInformation('product', '1.0', banking, 'user', 'pin', 946);
		client = new FinTSClient(config);
		sleep = vi
			.spyOn(
				FinTSClient.prototype as unknown as { sleep: (milliseconds: number) => Promise<void> },
				'sleep',
			)
			.mockResolvedValue();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const setStatusWait = (minWaitSeconds?: number) => {
		const hkips = config.bankingInformation.bpd?.allowedTransactions.find(
			(t) => t.transId === 'HKIPS',
		);
		if (hkips) hkips.params = minWaitSeconds === undefined ? {} : { minWaitSeconds };
	};

	/** Up to the bank's VoP match for HKIPZ, handed to the caller, then the confirmation */
	async function confirmInstant(confirmation: ReturnType<typeof answer>) {
		bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
		const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
		expect(response).toMatchObject({ requiresVopConfirmation: true, vop: { result: 'match' } });
		bank.responses.push(confirmation);
		return client.confirmTransfer(response.transferId);
	}

	/** The small-amount path: 3076 to HKTAN, 0010 to HKIPZ with HIIPZ's reference */
	const exempted = () =>
		answer(
			OK,
			hirms(3, '0020::Auftrag ausgefuehrt.'),
			hirms(4, IN_EXECUTION),
			hirms(5, '3076::Starke Kundenauthentifizierung nicht notwendig.'),
			hiipz(4),
		);

	describe('HKIPZ with the status request (HKIPS)', () => {
		it('push, 3956 × n, 0010 with HIIPZ to HKTAN(S, HKIPZ), then HKIPS after 35 s: executed (7)', async () => {
			const pending = await confirmInstant(pushed());
			expect(pending).toMatchObject({ success: true, requiresTan: true });

			for (let poll = 0; poll < 3; poll++) {
				bank.responses.push(stillPending());
				expect(await client.transferWithTan('TAN-REF-1')).toMatchObject({ requiresTan: true });
			}

			bank.responses.push(
				answer(OK, hirms(3, IN_EXECUTION, '0900::Freigabe erfolgreich.'), hiipz(3)),
				statusAnswer(7),
				endOk(),
			);
			const done = await client.transferWithTan('TAN-REF-1');

			expect(sentOrders().slice(2)).toEqual([
				['HKVPA', 'HKIPZ', 'HKTAN'],
				['HKTAN'],
				['HKTAN'],
				['HKTAN'],
				['HKTAN'],
				['HKIPS'],
				['HKEND'],
			]);
			expect(bank.sent[6].findSegment<HKTANSegment>('HKTAN')).toMatchObject({
				tanProcess: 'S',
				segId: 'HKIPZ',
			});
			expect(bank.sent[7].findSegment<HKIPSSegment>('HKIPS')).toMatchObject({
				orderId: REFERENCE,
				account: { iban: DEBTOR_IBAN },
			});
			expect(sleep.mock.calls).toEqual([[35_000]]);
			expect(done).toMatchObject({
				success: true,
				requiresTan: false,
				outcomeUncertain: false,
				instantStatus: 'executed',
			});
			// HKIPS's own 0020 is about the status request, not the order
			expect(done.answers).toContainEqual(
				expect.objectContaining({ code: 20, segId: 'HKIPS', aboutOrder: false }),
			);
		});

		it('3076 to HKTAN and 0010 with HIIPZ to HKIPZ, then HKIPS: executed (7)', async () => {
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(exempted(), statusAnswer(7), endOk());

			const done = await client.confirmTransfer(response.transferId);

			expect(sentOrders().slice(2)).toEqual([['HKVPA', 'HKIPZ', 'HKTAN'], ['HKIPS'], ['HKEND']]);
			expect(done).toMatchObject({
				success: true,
				outcomeUncertain: false,
				instantStatus: 'executed',
			});
		});

		it('asks HKIPS after 3045 with the reference too', async () => {
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(
				answer(OK, hirms(4, '3045::Auftrag angenommen, Status folgt.'), hiipz(4)),
				statusAnswer(7),
				endOk(),
			);

			const done = await client.confirmTransfer(response.transferId);

			expect(sentOrders().slice(-2)).toEqual([['HKIPS'], ['HKEND']]);
			expect(done).toMatchObject({ success: true, instantStatus: 'executed' });
		});

		it.each([
			2, 6, 8, 9,
		])('ends refused, not uncertain, on the rejecting status %i', async (status) => {
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(exempted(), statusAnswer(status), endOk());

			const done = await client.confirmTransfer(response.transferId);

			expect(done).toMatchObject({
				success: false,
				outcomeUncertain: false,
				instantStatus: 'rejected',
			});
			expect(done.failureReason).toMatch(
				new RegExp(`rejected \\(status ${status}\\)\\. The transfer was not executed`),
			);
			expect(sentOrders().slice(-2)).toEqual([['HKIPS'], ['HKEND']]);
		});

		it('ends uncertain on status 5, which is no final status', async () => {
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(exempted(), statusAnswer(5), endOk());

			const done = await client.confirmTransfer(response.transferId);

			expect(done).toMatchObject({ success: false, outcomeUncertain: true, instantStatus: 'open' });
			expect(done.failureReason).toMatch(/status 5/);
		});

		it('stops after 10 requests without a final status: uncertain, the status open', async () => {
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(exempted());
			for (let request = 0; request < 10; request++) {
				bank.responses.push(statusAnswer(request % 2 ? 3 : undefined));
			}
			bank.responses.push(endOk());

			const done = await client.confirmTransfer(response.transferId);

			const sent = sentOrders();
			expect(sent.filter((segments) => segments.includes('HKIPS'))).toHaveLength(10);
			expect(sent.at(-1)).toEqual(['HKEND']);
			expect(sent.flat().filter((segId) => segId === 'HKIPZ')).toHaveLength(2);
			expect(sleep).toHaveBeenCalledTimes(10);
			expect(done).toMatchObject({ success: false, outcomeUncertain: true, instantStatus: 'open' });
			expect(done.failureReason).toMatch(/no final status of the instant payment after 10/);
			expect(done.failureReason).toMatch(/received the transfer \(0010\)/);
		});

		it.each([
			[undefined, 2_000],
			[5, 5_000],
			[500, 120_000],
		])('waits HIIPSS’s minimum (%s s) before each request: %i ms', async (wait, milliseconds) => {
			setStatusWait(wait);
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(exempted(), statusAnswer(3), statusAnswer(7), endOk());

			const done = await client.confirmTransfer(response.transferId);

			expect(done).toMatchObject({ success: true, instantStatus: 'executed' });
			expect(sleep.mock.calls).toEqual([[milliseconds], [milliseconds]]);
		});

		it('leaves the outcome open without HKIPS in the bank’s parameters, and sends none', async () => {
			const bpd = config.bankingInformation.bpd;
			if (bpd)
				bpd.allowedTransactions = bpd.allowedTransactions.filter((t) => t.transId !== 'HKIPS');
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), hivppSingle('RCVC')));
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			bank.responses.push(exempted(), endOk());

			const done = await client.confirmTransfer(response.transferId);

			expect(sentOrders().flat()).not.toContain('HKIPS');
			expect(done).toMatchObject({ success: false, outcomeUncertain: true });
			expect(done).not.toHaveProperty('instantStatus');
			expect(done.failureReason).toMatch(/without its final status \(0010\)/);
		});
	});

	describe('HKIPM', () => {
		it('VoP, HKVPA, push, 3956 × 6, 0010 to HKTAN(S, HKIPM): uncertain for the receipt, not an approval', async () => {
			bank.responses.push(initOk(), answer(OK, hirms(3, MATCH), allMatch()));
			const response = await client.transfer(ACCOUNT, TRANSFERS, { instant: true });
			expect(response).toMatchObject({
				requiresVopConfirmation: true,
				vop: { result: 'match' },
			});
			const order = bank.sent[1].findSegment<HKIPMSegment>('HKIPM');
			expect(order?.sum).toEqual({ value: 0.02, currency: 'EUR' });
			expect(order?.sepaPainMessage).toContain('<LclInstrm><Cd>INST</Cd></LclInstrm>');
			expect(order).not.toHaveProperty('singleBookings');

			bank.responses.push(pushed());
			const pending = await client.confirmTransfer(response.transferId);
			expect(pending).toMatchObject({ success: true, requiresTan: true });

			for (let poll = 0; poll < 6; poll++) {
				bank.responses.push(stillPending());
				expect(await client.transferWithTan('TAN-REF-1')).toMatchObject({ requiresTan: true });
			}

			bank.responses.push(answer(OK, hirms(3, IN_EXECUTION)), endOk());
			const done = await client.transferWithTan('TAN-REF-1');

			expect(bank.sent.at(-2)?.findSegment<HKTANSegment>('HKTAN')).toMatchObject({
				tanProcess: 'S',
				segId: 'HKIPM',
			});
			expect(done).toMatchObject({
				success: false,
				requiresTan: false,
				outcomeUncertain: true,
			});
			expect(done).not.toHaveProperty('instantStatus');
			expect(done.failureReason).toMatch(/received the transfer \(0010\)/);
			expect(done.failureReason).not.toMatch(/approval/);
			expect(done.answers.at(-1)).toMatchObject({
				code: 10,
				segId: 'HKTAN',
				tanFor: 'HKIPM',
				aboutOrder: true,
			});
			const sent = sentOrders();
			expect(sent.flat()).not.toContain('HKIPS');
			// The submission and the DK continuation, nothing more
			expect(sent.filter((segments) => segments.includes('HKIPM'))).toEqual([
				['HKVPP', 'HKIPM', 'HKTAN'],
				['HKVPA', 'HKIPM', 'HKTAN'],
			]);
			expect(sent.at(-1)).toEqual(['HKEND']);
		});
	});

	describe('the bank’s duplicate check (9390)', () => {
		const DUPLICATE = '9390::Auftrag bereits eingereicht.';
		const ERROR = "HIRMG:2:2+9050::Die Nachricht enthaelt Fehler.'";
		const expectDuplicate = (response: { failureReason?: string; outcomeUncertain: boolean }) => {
			expect(response).toMatchObject({ success: false, outcomeUncertain: true });
			expect(response.failureReason).toMatch(/already submitted \(9390\)/);
			expect(response.failureReason).toMatch(/identical order may have been executed/);
			expect(response.failureReason).toMatch(/Check the account before sending/);
			expect(response.failureReason).not.toMatch(/was not executed/);
		};

		it('to the first submission', async () => {
			bank.responses.push(initOk(), answer(ERROR, hirms(4, DUPLICATE)), endOk());

			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });

			expectDuplicate(response);
			expect(sentOrders().slice(1)).toEqual([['HKVPP', 'HKIPZ', 'HKTAN'], ['HKEND']]);
		});

		it('to the continuation after a confirmed mismatch (measured)', async () => {
			bank.responses.push(
				initOk(),
				answer(WARNINGS, hirms(3, '3090::Bitte pruefen.'), hivppSingle('RVNM')),
			);
			const response = await client.transfer(ACCOUNT, TRANSFER, { instant: true });
			expect(response).toMatchObject({ requiresVopConfirmation: true, vop: { result: 'noMatch' } });
			bank.responses.push(
				answer(ERROR, hirms(3, '0020::Auftrag ausgefuehrt.'), hirms(4, DUPLICATE)),
				endOk(),
			);

			const done = await client.confirmTransfer(response.transferId);

			expectDuplicate(done);
			expect(sentOrders().slice(2)).toEqual([['HKVPA', 'HKIPZ', 'HKTAN'], ['HKEND']]);
		});

		it('to the HKTAN for the order in a status query', async () => {
			await confirmInstant(pushed());
			bank.responses.push(answer(ERROR, hirms(3, DUPLICATE)), endOk());

			const done = await client.transferWithTan('TAN-REF-1');

			expectDuplicate(done);
			expect(sentOrders().slice(-2)).toEqual([['HKTAN'], ['HKEND']]);
		});
	});
});
