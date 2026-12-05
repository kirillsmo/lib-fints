import { describe, expect, it } from 'vitest';
import { classifyTransferOutcome, type TransferAnswer } from '../interactions/transferOutcome.js';

const about = (code: number, messageNumber = 3): TransferAnswer => ({
	code,
	segId: 'HKCCS',
	aboutOrder: true,
	messageNumber,
});
const other = (code: number, segId?: string): TransferAnswer => ({
	code,
	segId,
	aboutOrder: false,
	messageNumber: 3,
});

describe('classifyTransferOutcome', () => {
	it('calls an order sent only with 0020 to it', () => {
		expect(classifyTransferOutcome([about(20)])).toBe('sent');
		expect(classifyTransferOutcome([other(20, 'HKVPA'), other(10), other(20)])).toBe('unclear');
	});

	it('calls it refused with an error to it before any receipt', () => {
		expect(classifyTransferOutcome([other(20, 'HKVPA'), about(9210)])).toBe('refused');
		expect(classifyTransferOutcome([about(10, 2), about(9800, 3)])).toBe('unclear');
	});

	it('calls everything else unclear', () => {
		expect(classifyTransferOutcome([])).toBe('unclear');
		expect(classifyTransferOutcome([about(10), other(3956, 'HKTAN')])).toBe('unclear');
		expect(classifyTransferOutcome([about(20, 3), about(9000, 4)])).toBe('unclear');
		expect(classifyTransferOutcome([other(3091, 'HKVPP'), other(3076, 'HKTAN')])).toBe('unclear');
	});

	describe('instant payments', () => {
		const status = (paymentStatus: number): TransferAnswer => ({
			code: 0,
			segId: 'HKIPS',
			aboutOrder: true,
			messageNumber: 4,
			paymentStatus,
		});

		it('takes 3270 for an error and 3045 for a receipt', () => {
			expect(classifyTransferOutcome([about(3270)])).toBe('refused');
			expect(classifyTransferOutcome([about(3045), about(9800, 4)])).toBe('unclear');
		});

		it('after 3045 counts only the status: 7 sent, a rejection refused, anything else unclear', () => {
			expect(classifyTransferOutcome([about(20), about(3045)])).toBe('unclear');
			expect(classifyTransferOutcome([about(3045), status(3), status(7)])).toBe('sent');
			expect(classifyTransferOutcome([about(3045), status(8)])).toBe('refused');
			expect(classifyTransferOutcome([about(3045), status(5)])).toBe('unclear');
			expect(classifyTransferOutcome([about(3045), status(4)])).toBe('unclear');
		});
	});
});
