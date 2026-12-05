import { describe, expect, it } from 'vitest';
import {
	buildCollectivePain001,
	buildPain001,
	type CreditTransfer,
	PAIN_001_001_03,
} from '../pain001Builder.js';
import { readPain001 } from '../pain001Reader.js';

const DEBTOR = { name: 'Musterverein e.V.', iban: 'DE89370400440532013000' };
const TRANSFERS: CreditTransfer[] = [
	{ name: 'Max Mustermann', iban: 'DE02120300000000202051', amount: 12.5, endToEndId: 'E2E-1' },
	{ name: 'Erika Musterfrau', iban: 'DE02500105170137075030', amount: 0.1, endToEndId: 'E2E-2' },
	{
		name: 'Jürgen Müller',
		iban: 'DE02 1203 0000 0000 2020 51',
		amount: 100,
		purpose: 'Honorar November',
		endToEndId: 'E2E-3',
	},
];

describe('buildCollectivePain001', () => {
	it('puts every transfer into one block whose counts and sums add up', () => {
		const pain = buildCollectivePain001(DEBTOR, TRANSFERS);

		expect(pain.xml.match(/<PmtInf>/g)).toHaveLength(1);
		expect(pain.xml.match(/<NbOfTxs>3<\/NbOfTxs>/g)).toHaveLength(2);
		expect(pain.xml.match(/<CtrlSum>112.60<\/CtrlSum>/g)).toHaveLength(2);
		expect(pain.xml).toContain('<ReqdExctnDt><Dt>1999-01-01</Dt></ReqdExctnDt>');
		expect(pain.xml).not.toContain('BtchBookg');
		expect(pain.controlSum).toBe('112.60');
		expect(pain.transactions.map((t) => [t.endToEndId, t.amount, t.creditorIban])).toEqual([
			['E2E-1', '12.50', 'DE02120300000000202051'],
			['E2E-2', '0.10', 'DE02500105170137075030'],
			['E2E-3', '100.00', 'DE02120300000000202051'],
		]);
	});

	it('reads back as it was built', () => {
		const pain = buildCollectivePain001(DEBTOR, TRANSFERS, PAIN_001_001_03, {
			batchBooking: false,
		});

		expect(pain.xml).toContain('<BtchBookg>false</BtchBookg>');
		expect(readPain001(pain.xml)).toEqual(pain);
	});

	it('marks an instant payment, and reads back as one', () => {
		const pain = buildCollectivePain001(DEBTOR, TRANSFERS, undefined, { instant: true });

		expect(pain.xml).toContain(
			'<PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><LclInstrm><Cd>INST</Cd></LclInstrm></PmtTpInf>',
		);
		expect(pain.instant).toBe(true);
		expect(readPain001(pain.xml).instant).toBe(true);
		expect(buildCollectivePain001(DEBTOR, TRANSFERS).xml).not.toContain('INST');
	});

	it('refuses transfers without an end-to-end reference of their own, naming the transfer', () => {
		const [first, second] = TRANSFERS;

		expect(() => buildCollectivePain001(DEBTOR, [first, { ...second, endToEndId: '' }])).toThrow(
			expect.objectContaining({ field: 'transfers[1].endToEndId' }),
		);
		expect(() =>
			buildCollectivePain001(DEBTOR, [first, { ...second, endToEndId: 'E2E-1' }]),
		).toThrow(expect.objectContaining({ field: 'endToEndId' }));
		expect(() => buildCollectivePain001(DEBTOR, [])).toThrow(
			expect.objectContaining({ field: 'transfers' }),
		);
	});

	it('names the transfer whose value cannot go into the document', () => {
		expect(() =>
			buildCollectivePain001(DEBTOR, [TRANSFERS[0], { ...TRANSFERS[1], amount: 0.001 }]),
		).toThrow(expect.objectContaining({ field: 'transfers[1].amount' }));
		expect(() =>
			buildCollectivePain001(DEBTOR, [{ ...TRANSFERS[0], iban: 'DE00' }, TRANSFERS[1]]),
		).toThrow(expect.objectContaining({ field: 'transfers[0].iban' }));
	});

	it('refuses a sum above the SEPA maximum', () => {
		const large = { ...TRANSFERS[0], amount: 600000000 };

		expect(() =>
			buildCollectivePain001(DEBTOR, [large, { ...large, endToEndId: 'E2E-2' }]),
		).toThrow(expect.objectContaining({ field: 'amount' }));
	});
});

describe('buildPain001 for an instant payment', () => {
	it('marks the single transfer as instant', () => {
		const pain = buildPain001(DEBTOR, TRANSFERS[0], undefined, undefined, { instant: true });

		expect(pain.xml).toContain('<LclInstrm><Cd>INST</Cd></LclInstrm>');
		expect(readPain001(pain.xml)).toEqual(pain);
	});
});
