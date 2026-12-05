import { PAIN_001_001_09 } from '../pain001Builder.js';

// pain.001 documents as a caller builds them, for the transfer order tests

export const DEBTOR = 'DE89370400440532013000';
export const PAYEES = [
	{ endToEndId: 'E2E-1', name: 'Max Mustermann', iban: 'DE02120300000000202051' },
	{ endToEndId: 'E2E-2', name: 'Erika Musterfrau', iban: 'DE02500105170137075030' },
	{ endToEndId: 'E2E-3', name: 'Moritz Muster', iban: 'DE02120300000000202051' },
];

export type PainOptions = {
	debtor?: string;
	count?: number;
	sum?: string;
	instant?: boolean;
	date?: string;
	batchBooking?: boolean;
};

/** A pain.001.001.09: one block, executed as soon as possible, 0.01 EUR per transfer */
export function pain001(payees = PAYEES.slice(0, 1), options: PainOptions = {}): string {
	const sum = options.sum ?? (payees.length / 100).toFixed(2);
	const count = options.count ?? payees.length;
	return (
		'<?xml version="1.0" encoding="UTF-8"?>' +
		`<Document xmlns="${PAIN_001_001_09}"><CstmrCdtTrfInitn>` +
		`<GrpHdr><MsgId>MSG-0001</MsgId><CreDtTm>2026-12-04T10:00:00</CreDtTm><NbOfTxs>${count}</NbOfTxs><CtrlSum>${sum}</CtrlSum><InitgPty><Nm>Verein</Nm></InitgPty></GrpHdr>` +
		`<PmtInf><PmtInfId>PAYMENT-A</PmtInfId><PmtMtd>TRF</PmtMtd>` +
		(options.batchBooking === undefined ? '' : `<BtchBookg>${options.batchBooking}</BtchBookg>`) +
		`<NbOfTxs>${count}</NbOfTxs><CtrlSum>${sum}</CtrlSum>` +
		`<PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl>${options.instant ? '<LclInstrm><Cd>INST</Cd></LclInstrm>' : ''}</PmtTpInf>` +
		`<ReqdExctnDt><Dt>${options.date ?? '1999-01-01'}</Dt></ReqdExctnDt><Dbtr><Nm>Verein</Nm></Dbtr>` +
		`<DbtrAcct><Id><IBAN>${options.debtor ?? DEBTOR}</IBAN></Id></DbtrAcct><DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt><ChrgBr>SLEV</ChrgBr>` +
		payees
			.map(
				(payee) =>
					`<CdtTrfTxInf><PmtId><EndToEndId>${payee.endToEndId}</EndToEndId></PmtId><Amt><InstdAmt Ccy="EUR">0.01</InstdAmt></Amt>` +
					`<Cdtr><Nm>${payee.name}</Nm></Cdtr><CdtrAcct><Id><IBAN>${payee.iban}</IBAN></Id></CdtrAcct>` +
					'<RmtInf><Ustrd>Honorar November</Ustrd></RmtInf></CdtTrfTxInf>',
			)
			.join('') +
		'</PmtInf></CstmrCdtTrfInitn></Document>'
	);
}
