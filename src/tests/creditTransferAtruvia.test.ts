import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinTSClient } from '../client.js';
import { FinTSConfig } from '../config.js';
import { classifyTransferOutcome } from '../interactions/transferOutcome.js';
import type { HKCCSSegment } from '../segments/HKCCS.js';
import type { HKVPASegment } from '../segments/HKVPA.js';
import type { HKVPPSegment } from '../segments/HKVPP.js';
import {
	ACCOUNT,
	answer,
	bank,
	createBankingInformation,
	endOk,
	hirms,
	initOk,
	ORDER_MESSAGE_ID,
	sentOrders,
	TRANSFER,
} from './creditTransferBank.js';

vi.mock('../httpClient.js', async () => ({
	HttpClient: (await import('./creditTransferBank.js')).MockHttpClient,
}));

// The answers of an Atruvia bank (a Volksbank) to a 0.01 EUR transfer between two own
// accounts, observed 2026-12-03, codes and layout as received; texts, IDs and accounts
// replaced. In the first message HKVPP is segment 3, the order 4 and HKTAN 5; in the
// confirmation HKVPA is 3, the order 4 and HKTAN 5.

const REPORT_FORMAT = 'sepade.pain.002.001.10.xsd';

/** The first answer: no result yet, a touchdown point, the approval held (3945) */
const open = (hivpp = "HIVPP:5:1:3+'") =>
	answer(
		"HIRMG:2:2+3060::Bitte beachten Sie die Hinweise.'",
		hirms(3, '3040::Es liegen weitere Informationen vor.:staticscrollref'),
		"HIRMS:4:2:5+3905::Es wurde keine Challenge erzeugt.+3945::Freigabe ohne VOP-Bestaetigung nicht moeglich.'",
		hivpp,
	);

/** The pain.002 as received: a tally naming every code beside GrpSts and TxSts */
function measuredReport(status: string): string {
	const tally = ['RCVC', 'RVMC', 'RVNM', 'RVNA']
		.map(
			(code) =>
				`<NbOfTxsPerSts><DtldNbOfTxs>${code === status ? 1 : 0}</DtldNbOfTxs><DtldSts>${code}</DtldSts></NbOfTxsPerSts>`,
		)
		.join('');
	return (
		`<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.002.001.10"><CstmrPmtStsRpt>` +
		`<GrpHdr><MsgId>REPORT-1</MsgId><CreDtTm>2026-12-03T12:00:00</CreDtTm></GrpHdr>` +
		`<OrgnlGrpInfAndSts><OrgnlMsgId>${ORDER_MESSAGE_ID}</OrgnlMsgId><OrgnlMsgNmId>pain.001.001.09</OrgnlMsgNmId><GrpSts>${status === 'RCVC' ? 'RCVC' : 'RVCM'}</GrpSts>${tally}</OrgnlGrpInfAndSts>` +
		`<OrgnlPmtInfAndSts>${tally}<TxInfAndSts><TxSts>${status}</TxSts></TxInfAndSts></OrgnlPmtInfAndSts>` +
		`</CstmrPmtStsRpt></Document>`
	);
}

/** The poll's answer: 0020 and 0025 to HKVPP, the VoP ID and the report */
const polled = (status = 'RCVC') => {
	const report = measuredReport(status);
	return answer(
		"HIRMG:2:2+0010::Nachricht entgegengenommen.'",
		hirms(3, '0020::Auftrag ausgefuehrt.', '0025::Keine Namensabweichung.'),
		`HIVPP:5:1:3+@6@VOPID1+++${REPORT_FORMAT}+@${report.length}@${report}'`,
	);
};

/** The confirmation's answer: HKVPA's own 0020, the order's code, 3076 to HKTAN */
const confirmed = (orderCode?: string) =>
	answer(
		`HIRMG:2:2+${orderCode?.startsWith('9') ? '9050::Die Nachricht enthaelt Fehler.' : '0010::Nachricht entgegengenommen.'}'`,
		"HIRMS:3:2:3+0020::Ausfuehrungsbestaetigung nach Namensabgleich erhalten.'",
		...(orderCode ? [`HIRMS:4:2:4+${orderCode}'`] : []),
		"HIRMS:5:2:5+3076::Starke Kundenauthentifizierung nicht notwendig.'",
	);

describe('a transfer as an Atruvia bank answered it (2026-12-03)', () => {
	let config: FinTSConfig;
	let client: FinTSClient;

	beforeEach(() => {
		bank.responses = [];
		bank.sent = [];
		bank.orderMessageId = '';
		const banking = createBankingInformation();
		for (const transaction of banking.bpd?.allowedTransactions ?? []) {
			// The bank lists HKVPP as needing a TAN; the poll must go without one all the same
			if (transaction.transId === 'HKVPP') {
				transaction.tanRequired = true;
				transaction.params = {
					...(transaction.params as object),
					supportedReportFormats: REPORT_FORMAT,
				};
			}
			if (transaction.transId === 'HKSPA') {
				transaction.params = {
					...(transaction.params as object),
					supportedSepaFormats: ['03', '03_GBIC_3', '09', '09_GBIC_4'].map(
						(version) => `sepade:xsd:pain.001.001.${version}.xsd`,
					),
				};
			}
		}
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

	it('offers the transfer although HISPAS lists the formats in the sepade:xsd spelling, and names the URN', async () => {
		expect(client.canTransfer(ACCOUNT)).toBe(true);
		bank.responses.push(initOk(), open(), polled());

		await client.transfer(ACCOUNT, TRANSFER);

		expect(bank.sent[1].findSegment<HKCCSSegment>('HKCCS')?.sepaDescriptor).toBe(
			'urn:iso:std:iso:20022:tech:xsd:pain.001.001.09',
		);
	});

	it('polls with HKVPP alone, reads the report past its tally, and waits for the caller', async () => {
		bank.responses.push(initOk(), open(), polled());

		const response = await client.transfer(ACCOUNT, TRANSFER);

		// The poll's 0020 is about HKVPP, not the order
		expect(response.answers).toContainEqual({
			code: 20,
			segId: 'HKVPP',
			aboutOrder: false,
			messageNumber: 3,
		});
		expect(sentOrders()).toEqual([
			['HKIDN', 'HKVVB', 'HKTAN'],
			['HKVPP', 'HKCCS', 'HKTAN'],
			['HKVPP'],
		]);
		expect(bank.sent[2].findSegment<HKVPPSegment>('HKVPP')).toMatchObject({
			supportedReports: [REPORT_FORMAT],
			touchdownPoint: 'staticscrollref',
		});
		expect(response).toMatchObject({
			success: true,
			requiresVopConfirmation: true,
			vop: { result: 'match', code: 'RCVC' },
		});
	});

	it('confirms with HKVPA and the identical order, and takes HKVPA’s own 0020 for no execution', async () => {
		bank.responses.push(initOk(), open(), polled());
		const response = await client.transfer(ACCOUNT, TRANSFER);
		bank.responses.push(
			confirmed('9210::Angabe eines Ausfuehrungsdatums nicht zugelassen.'),
			endOk(),
		);

		const done = await client.confirmTransfer(response.transferId);

		expect(sentOrders()[3]).toEqual(['HKVPA', 'HKCCS', 'HKTAN']);
		expect(bank.sent[3].findSegment<HKVPASegment>('HKVPA')?.vopId).toBe('VOPID1');
		expect(bank.sent[3].findSegment<HKCCSSegment>('HKCCS')?.sepaPainMessage).toBe(
			bank.sent[1].findSegment<HKCCSSegment>('HKCCS')?.sepaPainMessage,
		);
		expect(done).toMatchObject({ success: false, outcomeUncertain: false });
		expect(done.answers.filter((a) => a.messageNumber === 4)).toEqual([
			{ code: 9050, aboutOrder: false, messageNumber: 4 },
			{ code: 20, segId: 'HKVPA', aboutOrder: false, messageNumber: 4 },
			{ code: 9210, segId: 'HKCCS', aboutOrder: true, messageNumber: 4 },
			{ code: 3076, segId: 'HKTAN', tanFor: 'HKCCS', aboutOrder: false, messageNumber: 4 },
		]);
		expect(classifyTransferOutcome(done.answers)).toBe('refused');
	});

	it('reports the transfer executed on 0020 to the order', async () => {
		bank.responses.push(initOk(), open(), polled());
		const response = await client.transfer(ACCOUNT, TRANSFER);
		bank.responses.push(confirmed('0020::Auftrag ausgefuehrt.'), endOk());

		const done = await client.confirmTransfer(response.transferId);

		expect(done).toMatchObject({ success: true, requiresTan: false, outcomeUncertain: false });
		expect(classifyTransferOutcome(done.answers)).toBe('sent');
	});

	it('leaves the outcome open where only HKVPA got its 0020', async () => {
		bank.responses.push(initOk(), open(), polled());
		const response = await client.transfer(ACCOUNT, TRANSFER);
		bank.responses.push(confirmed(), endOk());

		const done = await client.confirmTransfer(response.transferId);

		expect(done).toMatchObject({ success: false, outcomeUncertain: true });
		expect(classifyTransferOutcome(done.answers)).toBe('unclear');
	});

	it('takes 0025 for a match where the poll’s HIVPP has no result, with the VoP ID of the first answer', async () => {
		bank.responses.push(
			initOk(),
			open("HIVPP:5:1:3+@7@FIRSTID'"),
			answer(
				"HIRMG:2:2+0010::Nachricht entgegengenommen.'",
				hirms(3, '0025::Keine Namensabweichung.'),
				"HIVPP:5:1:3+'",
			),
		);

		const response = await client.transfer(ACCOUNT, TRANSFER);

		expect(response).toMatchObject({ requiresVopConfirmation: true, vop: { result: 'match' } });
		bank.responses.push(confirmed('0020::Auftrag ausgefuehrt.'), endOk());
		await client.confirmTransfer(response.transferId);
		expect(bank.sent[3].findSegment<HKVPASegment>('HKVPA')?.vopId).toBe('FIRSTID');
	});

	it('stops where 0025 and the report disagree, and asks the caller nothing', async () => {
		bank.responses.push(initOk(), open(), polled('RVNM'), endOk());

		const response = await client.transfer(ACCOUNT, TRANSFER);

		expect(response).toMatchObject({ success: false, requiresVopConfirmation: false });
		expect(response.failureReason).toMatch(/0025/);
		expect(sentOrders().slice(3)).toEqual([['HKEND']]);
	});

	it('takes the deviation the report names when the bank says nothing of 0025', async () => {
		const report = measuredReport('RVNM');
		bank.responses.push(
			initOk(),
			open(),
			answer(
				"HIRMG:2:2+0010::Nachricht entgegengenommen.'",
				hirms(3, '0020::Auftrag ausgefuehrt.'),
				`HIVPP:5:1:3+@6@VOPID1+++${REPORT_FORMAT}+@${report.length}@${report}'`,
			),
		);

		const response = await client.transfer(ACCOUNT, TRANSFER);

		expect(response).toMatchObject({ requiresVopConfirmation: true, vop: { result: 'noMatch' } });
	});
});
