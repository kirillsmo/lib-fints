import { describe, expect, it } from 'vitest';
import { PAIN_001_001_09 } from '../pain001Builder.js';
import { readPain001 } from '../pain001Reader.js';
import { DEBTOR, PAYEES, pain001 } from './painOrders.js';

describe('readPain001', () => {
	it('reads the references, the sum and every transfer', () => {
		const pain = readPain001(pain001(PAYEES.slice(0, 2)));

		expect(pain).toMatchObject({
			descriptor: PAIN_001_001_09,
			messageId: 'MSG-0001',
			paymentInfoId: 'PAYMENT-A',
			controlSum: '0.02',
			debtorIban: DEBTOR,
			endToEndId: 'E2E-1',
			instant: false,
		});
		expect(pain.transactions).toEqual([
			{
				endToEndId: 'E2E-1',
				amount: '0.01',
				creditorName: 'Max Mustermann',
				creditorIban: PAYEES[0].iban,
			},
			{
				endToEndId: 'E2E-2',
				amount: '0.01',
				creditorName: 'Erika Musterfrau',
				creditorIban: PAYEES[1].iban,
			},
		]);
		expect(Buffer.from(pain.bytes, 'latin1').toString('utf8')).toBe(pain.xml);
	});

	it('reads an instant payment', () => {
		expect(readPain001(pain001(PAYEES.slice(0, 1), { instant: true })).instant).toBe(true);
	});

	it('refuses a document that does not add up or is dated, naming the field', () => {
		const two = PAYEES.slice(0, 2);
		for (const [xml, field] of [
			[pain001(two, { count: 3 }), 'GrpHdr NbOfTxs'],
			[pain001(two, { sum: '0.03' }), 'GrpHdr CtrlSum'],
			[pain001([PAYEES[0], { ...PAYEES[1], endToEndId: 'E2E-1' }]), 'EndToEndId'],
			[pain001([{ ...PAYEES[0], iban: 'DE02120300000000202052' }]), 'CdtrAcct'],
			[pain001(two, { date: '2026-12-04' }), 'ReqdExctnDt'],
			[pain001(two).replace(PAIN_001_001_09, 'urn:other'), 'descriptor'],
			[pain001(two).replace(/<CdtTrfTxInf>.*<\/CdtTrfTxInf>/, ''), 'CdtTrfTxInf'],
			['<Document', 'painMessage'],
		]) {
			expect(() => readPain001(xml), field).toThrow(
				expect.objectContaining({ name: 'SepaValidationError', field }),
			);
		}
	});
});
