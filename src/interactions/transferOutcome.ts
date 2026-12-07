import { TanProcess } from '../codes.js';
import type { CustomerMessage, Message } from '../message.js';
import type { Segment } from '../segment.js';
import { HIIPS, type HIIPSSegment } from '../segments/HIIPS.js';
import { HIIPZ, type HIIPZSegment } from '../segments/HIIPZ.js';
import { type Answer, HIRMG, type HIRMGSegment } from '../segments/HIRMG.js';
import { HIRMS, type HIRMSSegment } from '../segments/HIRMS.js';
import { HKIPS } from '../segments/HKIPS.js';
import { HKTAN, type HKTANSegment } from '../segments/HKTAN.js';
import { HKVPA } from '../segments/HKVPA.js';
import { HKVPP } from '../segments/HKVPP.js';
import { HNHBK, type HNHBKSegment } from '../segments/HNHBK.js';

/**
 * What a bank answer to a message of a transfer is about: the payment (the order), the payee
 * check (HKVPP, and an HKTAN for it), the authorisation of its result (HKVPA), the TAN
 * for the payment (HKTAN), the status request of an instant payment (HKIPS), or the
 * message as a whole (HIRMG, and HIRMS to any other segment)
 */
type AnswerRole = 'payment' | 'check' | 'authorization' | 'tan' | 'status' | 'message';

/** What a message of a transfer does, by the segments it carries */
type MessageKind =
	/** HKCCS, with HKVPP in front of it for a payee check */
	| 'submission'
	/** HKVPA with HKCCS: the order again after the caller's decision (DK VoP E.8.1 rules 4, 5) */
	| 'continuation'
	/** HKTAN process 2: the TAN, with HKVPA after a match */
	| 'approval'
	/** HKTAN process S: whether a decoupled approval has been given, with HKVPA after a match */
	| 'statusQuery'
	/** HKVPP, with an HKTAN for it where the bank requires one: read-only */
	| 'poll'
	/** HKVPA alone, for an order the bank holds after a match */
	| 'authorization'
	/** HKIPS: the status of an instant payment the bank accepted; read-only but for its status */
	| 'instantStatus'
	| 'other';

type SentMessage = {
	msgNr: number;
	kind: MessageKind;
	segments: Map<number, { segId: string; role: AnswerRole; tanFor?: string }>;
};

/**
 * One code of the bank's answer to a message of a transfer, with the segment of ours it is
 * about. Codes and parameters only: no account, name or text of the bank.
 */
export type TransferAnswer = {
	code: number;
	params?: string[];
	/** The segment the bank answered (HIRMS); absent for the message as a whole (HIRMG) */
	segId?: string;
	/** For an answer to HKTAN: the order that HKTAN is for */
	tanFor?: string;
	/**
	 * Whether the answer is about the order itself: to the order segment, or to the HKTAN
	 * for it in a message without the order. Never an answer to HKVPA: beside the order,
	 * HKVPA gets a 0020 of its own (observed at an Atruvia bank, 2026-12-03).
	 */
	aboutOrder: boolean;
	/** The number of the message it answers */
	messageNumber: number;
};

/** The latest answer, as read against the message it answers */
type CurrentAnswer = {
	codes: number[];
	/** The touchdown point the answer gives the payee check (3040 to HKVPP), if any */
	touchdownPoint?: string;
	unreadable?: string;
	/** Whether the bank rejected the payment in a message that carried it */
	rejected: boolean;
	/** Whether the answer contradicts an execution of the payment */
	contradicts: boolean;
	/**
	 * The bank accepted the instant payment without its final status: 3045, or 0010 with
	 * HIIPZ's reference; the code that says so
	 */
	statusPending?: 3045 | 10;
	/** The status of the instant payment the answer reports (HIIPS to HKIPS), if any */
	paymentStatus?: number;
};

/**
 * The final status of an instant payment as its status requests (HKIPS) left it: executed
 * (status 7), rejected (2, 6, 8, 9), or open when the bank reported none of them
 */
export type InstantStatus = 'executed' | 'rejected' | 'open';

/**
 * The next step an interaction offers: for the Verification of Payee, or the status
 * request of an instant payment
 */
export type Continuation = 'confirmation' | 'tan' | 'poll' | 'status';

/**
 * What an interaction reads from an answer beyond the codes: a continuation; 'none' when
 * it has nothing to offer and the codes alone decide; or why the transfer has to stop,
 * `uncertain` when the bank may execute it all the same
 */
export type Proposal = Continuation | 'none' | { stop: string; uncertain?: boolean };

export type Outcome =
	| { status: 'accepted' }
	| { status: Continuation }
	| { status: 'failed'; reason: string; uncertain: boolean };

const NOT_EXECUTED = 'The transfer was not executed.';
const CHECK_ACCOUNT = 'Check the account before sending the transfer again.';

/** 0010: received ("entgegengenommen", not legally binding); 0020: executed (DK return codes B.1) */
const RECEIVED = 10;
const EXECUTED = 20;
/** 0030: received, the bank waits for its approval */
const AWAITING_APPROVAL = 30;
/** The bank processes the order under the reference it gives */
const PROCESSING = 3070;
/** 3076: no strong authentication needed; 3091: no HKVPA needed (DK VoP E.8.1 rule 2) */
const SCA_WAIVED = 3076;
const VOP_WAIVED = 3091;
/** The approval was voided (3945) or cannot be given in the app (3958) */
const APPROVAL_VOIDED = 3945;
const APPROVAL_UNSUPPORTED = 3958;
/** A decoupled approval is under way (3955) or still outstanding (3956) */
const APPROVAL_PENDING = [3955, 3956];
/** The bank is not done with the order: 3040 more to come, 3093 the check is still running */
const PENDING = [3040, 3093];
/** 3045: the bank accepted the instant payment, its final status comes later */
const ACCEPTED_STATUS_PENDING = 3045;
/** 3270: the bank cannot execute the payment as an instant payment */
const INSTANT_IMPOSSIBLE = 3270;
/** The status of an instant payment (HIIPS, "Status SEPA-Auftrag"): 7 executed */
const STATUS_EXECUTED = 7;
/** Rejected: by the first collecting agent (2), failed (6), by the payer's (8) or payee's (9) PSP */
const STATUS_REJECTED = [2, 6, 8, 9];
/** Not final: scheduled (1), in process (3), processed on the creditor side (4) */
export const INSTANT_STATUS_OPEN = [1, 3, 4];
/** 9000: the status of the order is indifferent */
const STATUS_INDIFFERENT = 9000;
/** The order was submitted twice (DK return codes B.4) */
const DUPLICATE = 9390;
/** "Auftrag existiert nicht bzw. wurde bereits ausgeführt" to HKVPA (DK VoP C.10.7.1.2) */
const ORDER_UNKNOWN_OR_EXECUTED = 9210;

/** The transfer orders this library sends: a transfer dialog carries one of them */
export const TRANSFER_KINDS = ['HKCCS', 'HKCCM', 'HKIPZ', 'HKIPM'] as const;
export type TransferKind = (typeof TRANSFER_KINDS)[number];
const isOrder = (segId?: string) => (TRANSFER_KINDS as readonly string[]).includes(segId ?? '');

const ROLES: Record<string, AnswerRole> = {
	[HKVPP.Id]: 'check',
	[HKVPA.Id]: 'authorization',
	[HKIPS.Id]: 'status',
};

/**
 * Every message of one transfer and every bank answer to it, and the one place that
 * decides what became of the transfer and whether its payment may go out again.
 *
 * The ledger keeps each outgoing message by number with what each of its segments is,
 * and reads every answer against the message it references (HNHBK), else the latest.
 * Only answers to the payment count for it: to HKCCS in a message that carries it,
 * otherwise to HKVPA and the HKTAN for HKCCS, which stand for it (FinTS PIN/TAN B.4.2.1).
 * A poll and its HKTAN are read-only, and so is a status request (HKIPS) but for the
 * status it reports.
 *
 * The decision is fixed:
 * 1. Execution of the payment (0020 to it, 3091 with 3076 in the answer to the order, or
 *    status 7 to HKIPS) means executed; if the same answer contradicts it, uncertain. A
 *    rejecting status to HKIPS (2, 6, 8, 9) means not executed.
 * 2. A duplicate (9390 about the order, in any message) means uncertain: an identical order
 *    may have been executed.
 * 3. An error ends the transfer: uncertain while anything allows that the bank executes
 *    the payment (a receipt, 3070, a hold, an open approval, an authorisation sent, the
 *    waiver pair, a duplicate, an HKVPA rejection that admits execution) or with 9000,
 *    otherwise not executed. Only a rejection of the payment itself undoes a receipt.
 * 4. A receipt alone is not an execution: without a continuation, uncertain.
 * 5. A confirmation that would send the payment again while the bank may still execute
 *    the one it has means uncertain.
 *
 * The guard: the payment (HKCCS) goes out once, and again only as the DK continuation
 * (HKVPA with HKCCS) the caller confirmed, once, while nothing the bank has can execute.
 */
export class TransferEvidence {
	private readonly sent: SentMessage[] = [];
	/** Every answer recorded, in turn */
	readonly answers: TransferAnswer[] = [];
	private current?: CurrentAnswer;
	private submissions = 0;
	private continuations = 0;
	/** Whether the decision offered a confirmation that has not been sent yet */
	private offered = false;
	/** Why the guard refused to send the payment again, once it has */
	refused?: string;

	private executed = false;
	/** The receipt of the payment, 0010 or 0030 */
	private received?: number;
	/** The reference of 3070, possibly empty */
	private processing?: string;
	/** Whether the bank holds the order for an authorisation by HKVPA alone */
	private held = false;
	/** Whether the bank waits for an approval the user may give outside the dialog */
	private approvalOpen = false;
	/** Whether a TAN or an authorisation for the payment has been sent and not refused */
	private authorized = false;
	private readonly waivers = new Set<number>();
	/** 3091 and 3076 across the answers of a check, though not in one answer */
	private waived = false;
	private duplicate = false;
	/** The bank rejected HKVPA in a way that admits the order may have executed */
	private maybeExecutedBefore = false;
	/** Why the bank cannot execute the instant payment (3270) */
	private instantRefusal?: string;
	/** The status requests (HKIPS) sent */
	private statusRequests = 0;
	/** The final status HKIPS reported, if any */
	private instantFinal?: Exclude<InstantStatus, 'open'>;
	/** The rejecting status HKIPS reported */
	private rejectedStatus?: number;

	/**
	 * Takes in a message right before it goes out. A payment the guard does not allow is
	 * refused here, so that no path, a resend of a parted answer included, sends it.
	 * @throws Error when the message would send the payment again
	 */
	send(message: CustomerMessage): void {
		const segments = message.segments;
		const has = (segId: string) => segments.some((segment) => segment.header.segId === segId);
		const hktan = segments.find((segment) => segment.header.segId === HKTAN.Id) as
			| HKTANSegment
			| undefined;
		const kind: MessageKind = has(HKIPS.Id)
			? 'instantStatus'
			: TRANSFER_KINDS.some(has)
				? has(HKVPA.Id)
					? 'continuation'
					: 'submission'
				: hktan?.tanProcess === TanProcess.Process2
					? 'approval'
					: hktan?.tanProcess === TanProcess.Status
						? 'statusQuery'
						: has(HKVPP.Id)
							? 'poll'
							: has(HKVPA.Id)
								? 'authorization'
								: 'other';

		if (kind === 'submission' || kind === 'continuation') {
			this.admit(kind);
		}

		if (kind === 'instantStatus') {
			this.statusRequests++;
		}

		this.sent.push({
			msgNr: message.findSegment<HNHBKSegment>(HNHBK.Id)?.msgNr ?? 0,
			kind,
			// Numbered by position, as CustomerMessage.encode() numbers them
			segments: new Map(
				segments.map((segment, index) => [
					index + 1,
					{
						segId: segment.header.segId,
						role: roleOf(segment),
						tanFor: segment.header.segId === HKTAN.Id ? (segment as HKTANSegment).segId : undefined,
					},
				]),
			),
		});

		if (kind === 'approval' || (kind !== 'continuation' && has(HKVPA.Id))) {
			this.authorized = true;
		}
	}

	private admit(kind: 'submission' | 'continuation'): void {
		const continuation =
			kind === 'continuation' &&
			this.continuations === 0 &&
			this.offered &&
			!this.held &&
			this.blocking() === undefined;

		if (this.submissions > 0 && !continuation) {
			this.refused =
				'The transfer would have sent its payment to the bank again, which may still execute the first one.';
			throw new Error(this.refused);
		}

		if (kind === 'continuation') {
			this.continuations++;
			this.waivers.clear();
		}

		this.submissions++;
		this.offered = false;
	}

	/**
	 * Takes in the bank's answer to a message of the transfer, before anything branches on it
	 * @param tanRequested whether the bank asked for a TAN
	 * @param unreadable why the answer could not be read, such as a TAN request without HITAN
	 * @param externalApproval whether the TAN method is approved outside the dialog (decoupled)
	 */
	record(
		message: Message,
		{
			tanRequested,
			unreadable,
			externalApproval,
		}: { tanRequested: boolean; unreadable?: string; externalApproval: boolean },
	): void {
		const reference = message.findSegment<HNHBKSegment>(HNHBK.Id)?.refMsg?.msgNr;
		const sent = this.sent.find((entry) => entry.msgNr === reference) ?? this.sent.at(-1);
		const kind = sent?.kind ?? 'other';
		const answers: (Answer & { role: AnswerRole; segId?: string; tanFor?: string })[] = [
			...message
				.findAllSegments<HIRMGSegment>(HIRMG.Id)
				.flatMap((hirmg) => hirmg.answers.map((a) => ({ ...a, role: 'message' as const }))),
			...message.findAllSegments<HIRMSSegment>(HIRMS.Id).flatMap((hirms) => {
				const segment = sent?.segments.get(hirms.header.refSegNr ?? 0);
				return hirms.answers.map((a) => ({
					...a,
					role: segment?.role ?? ('message' as const),
					segId: segment?.segId,
					tanFor: segment?.tanFor,
				}));
			}),
		];
		const codes = answers.map((answer) => answer.code);
		const carriesPayment = kind === 'submission' || kind === 'continuation';
		this.answers.push(
			...answers.map(({ code, params, role, segId, tanFor }) => ({
				code,
				params,
				segId,
				tanFor,
				aboutOrder: role === 'payment' || (!carriesPayment && role === 'tan' && isOrder(tanFor)),
				messageNumber: sent?.msgNr ?? 0,
			})),
		);
		const payment = answers.filter((answer) =>
			carriesPayment
				? answer.role === 'payment'
				: answer.role === 'authorization' || answer.role === 'tan',
		);
		const paymentHas = (code: number) => payment.some((answer) => answer.code === code);
		const errorTo = (role: AnswerRole) =>
			answers.filter((answer) => answer.role === role && answer.code >= STATUS_INDIFFERENT);
		const isError = (answer: { code: number }) =>
			answer.code >= STATUS_INDIFFERENT || answer.code === INSTANT_IMPOSSIBLE;
		// Only the answer to HKIPS reports the status; HIIPZ's status field is not read
		const paymentStatus =
			kind === 'instantStatus'
				? message
						.findAllSegments<HIIPSSegment>(HIIPS.Id)
						.find((hiips) => hiips.status !== undefined)?.status
				: undefined;

		// 3045 to the order: accepted, not executed, whatever else the answer says. So is an
		// instant payment answered 0010 with the bank's reference (HIIPZ) and neither 0020 nor
		// an error: "in Ausführung", its final status to be asked for (an Atruvia bank,
		// 2026-12-07), to HKIPZ or to the HKTAN for it
		const aboutInstant = answers.filter((answer) =>
			carriesPayment
				? answer.role === 'payment' && answer.segId === 'HKIPZ'
				: answer.role === 'tan' && answer.tanFor === 'HKIPZ',
		);
		const inExecution =
			aboutInstant.some((answer) => answer.code === RECEIVED) &&
			!aboutInstant.some((answer) => answer.code === EXECUTED || isError(answer)) &&
			!!message.findSegment<HIIPZSegment>(HIIPZ.Id)?.orderId;
		const statusPending = paymentHas(ACCEPTED_STATUS_PENDING)
			? ACCEPTED_STATUS_PENDING
			: inExecution
				? RECEIVED
				: undefined;

		if (
			!statusPending &&
			(paymentHas(EXECUTED) ||
				paymentStatus === STATUS_EXECUTED ||
				(carriesPayment && codes.includes(VOP_WAIVED) && codes.includes(SCA_WAIVED)))
		) {
			this.executed = true;
		}

		if (paymentStatus === STATUS_EXECUTED) {
			this.instantFinal = 'executed';
		} else if (paymentStatus !== undefined && STATUS_REJECTED.includes(paymentStatus)) {
			this.instantFinal = 'rejected';
			this.rejectedStatus = paymentStatus;
		}

		if (paymentHas(INSTANT_IMPOSSIBLE)) {
			this.instantRefusal =
				'The bank cannot execute the transfer as an instant payment (3270); it was not sent as a standard transfer.';
		}

		if (carriesPayment || kind === 'poll') {
			for (const code of [VOP_WAIVED, SCA_WAIVED].filter((code) => codes.includes(code))) {
				this.waivers.add(code);
			}
			this.waived ||= !this.executed && this.waivers.size === 2;
		}

		// 9390 about the order in any message, to the order, to HKVPA or to the HKTAN for it: the
		// bank's duplicate check found an identical order, which may have been executed
		if (
			answers.some(
				(answer) =>
					answer.code === DUPLICATE &&
					(answer.role === 'payment' ||
						answer.role === 'authorization' ||
						(answer.role === 'tan' && isOrder(answer.tanFor))),
			)
		) {
			this.duplicate = true;
		}

		const receipt = payment.find(
			(answer) =>
				answer.code === RECEIVED ||
				answer.code === ACCEPTED_STATUS_PENDING ||
				(answer.code === AWAITING_APPROVAL && answer.role === 'payment'),
		);
		const processing = payment.find((answer) => answer.code === PROCESSING);
		const rejected = carriesPayment && payment.some(isError);

		if (rejected && !receipt && !processing && !this.duplicate) {
			// The bank refused the order it was sent: nothing of it can execute
			this.received = undefined;
			this.processing = undefined;
			this.held = false;
			this.approvalOpen = false;
			this.authorized = false;
		}

		this.received = receipt?.code ?? this.received;
		this.processing = processing ? (processing.params?.[0] ?? '') : this.processing;

		for (const answer of errorTo('authorization')) {
			if (answer.code === ORDER_UNKNOWN_OR_EXECUTED || /ausgef|executed/i.test(answer.text)) {
				this.maybeExecutedBefore = true;
			}
			this.authorized = false;
		}

		if (
			tanRequested &&
			(externalApproval || APPROVAL_PENDING.some((code) => codes.includes(code)))
		) {
			this.approvalOpen = true;
		}

		// The final answer to the HKTAN for the order, a receipt or an execution without a
		// further TAN asked for: the approval has been given (the authorisation stays)
		if (
			(kind === 'statusQuery' || kind === 'approval') &&
			!tanRequested &&
			!APPROVAL_PENDING.some((code) => codes.includes(code)) &&
			answers.some(
				(answer) =>
					answer.role === 'tan' &&
					isOrder(answer.tanFor) &&
					(answer.code === RECEIVED || answer.code === EXECUTED),
			)
		) {
			this.approvalOpen = false;
		}

		// A failed status query says nothing about the approval; a refused TAN closes it
		if (
			codes.includes(APPROVAL_VOIDED) ||
			codes.includes(APPROVAL_UNSUPPORTED) ||
			(kind === 'approval' && errorTo('tan').length)
		) {
			this.approvalOpen = false;
			this.authorized = false;
		}

		if (codes.includes(APPROVAL_VOIDED)) {
			this.held = false;
		}

		this.current = {
			codes,
			touchdownPoint:
				answers.find((answer) => answer.code === PENDING[0] && answer.segId === HKVPP.Id)
					?.params?.[0] || undefined,
			unreadable,
			rejected,
			statusPending,
			paymentStatus,
			contradicts:
				!!unreadable ||
				tanRequested ||
				codes.some(
					(code) =>
						code >= STATUS_INDIFFERENT ||
						code === INSTANT_IMPOSSIBLE ||
						code === APPROVAL_VOIDED ||
						code === APPROVAL_UNSUPPORTED ||
						APPROVAL_PENDING.includes(code) ||
						PENDING.includes(code),
				),
		};
	}

	/**
	 * The touchdown point of the latest answer for the rest of the payee check: that of
	 * code 3040 to HKVPP, not to any other segment
	 */
	get touchdownPoint(): string | undefined {
		return this.current?.touchdownPoint;
	}

	/**
	 * Whether the latest answer accepted the instant payment without its final status: the
	 * code that says so, 3045 or 0010 with HIIPZ's reference
	 */
	get statusPending(): 3045 | 10 | undefined {
		return this.current?.statusPending;
	}

	/** The status of the instant payment the latest answer reports (HIIPS), if any */
	get paymentStatus(): number | undefined {
		return this.current?.paymentStatus;
	}

	/** The status requests (HKIPS) sent so far */
	get statusRequestCount(): number {
		return this.statusRequests;
	}

	/** What the status requests (HKIPS) say, once one has been sent */
	get instantStatus(): InstantStatus | undefined {
		return this.statusRequests > 0 ? (this.instantFinal ?? 'open') : undefined;
	}

	/** The bank holds the order for an authorisation by HKVPA alone (3076 after a match) */
	hold(): void {
		this.held = true;
	}

	/**
	 * Whether the answers so far allow that the bank executes the payment, so that a step
	 * that got no answer leaves the outcome uncertain
	 */
	mayHaveExecuted(): boolean {
		return this.executed || this.allowance(false) !== undefined;
	}

	/**
	 * Why the transfer stops after a step that got no answer, such as polling that took too
	 * long or a lost connection, and whether the bank may execute it all the same
	 */
	giveUp(reason: string, uncertain = false): { reason: string; uncertain: boolean } {
		const outcome = this.decide({ stop: reason, uncertain }, false);
		return outcome.status === 'failed' ? outcome : { reason, uncertain: true };
	}

	/**
	 * Decides what became of the transfer after the latest answer recorded, or, with
	 * `answered` false, after a step that got no answer
	 */
	decide(proposal: Proposal, answered = true): Outcome {
		const current = answered ? this.current : undefined;
		const codes = current?.codes ?? [];

		if (this.executed) {
			return current?.contradicts
				? failed(
						`The bank reported the transfer as executed, but its other answers contradict that; see bankAnswers. ${CHECK_ACCOUNT}`,
						true,
					)
				: { status: 'accepted' };
		}

		if (this.rejectedStatus !== undefined) {
			return failed(
				`The bank reports the instant payment as rejected (status ${this.rejectedStatus}). ${NOT_EXECUTED}`,
				false,
			);
		}

		if (this.duplicate) {
			return failed(
				`The bank reports the transfer as already submitted (9390): an identical order may have been executed. ${CHECK_ACCOUNT}`,
				true,
			);
		}

		const reason =
			current?.unreadable ??
			this.instantRefusal ??
			(current?.rejected
				? 'The bank rejected the order, see bankAnswers.'
				: codes.some((code) => code >= STATUS_INDIFFERENT)
					? 'The bank answered with an error, see bankAnswers.'
					: typeof proposal === 'object'
						? proposal.stop
						: undefined);
		const allowance = this.allowance(true);

		if (reason !== undefined) {
			if (codes.includes(STATUS_INDIFFERENT)) {
				return failed(
					`The bank did not say whether it executed the transfer (9000) and may have executed it. ${CHECK_ACCOUNT}`,
					true,
				);
			}

			if (allowance) {
				return failed(`${reason} The bank ${allowance} and may execute it. ${CHECK_ACCOUNT}`, true);
			}

			if (typeof proposal === 'object' && proposal.uncertain && reason === proposal.stop) {
				return failed(`${reason} ${CHECK_ACCOUNT}`, true);
			}

			return failed(`${reason} ${NOT_EXECUTED}`, false);
		}

		if (proposal === 'none') {
			return failed(
				allowance
					? `The bank ${allowance}, but did not confirm that it executed it. ${CHECK_ACCOUNT}`
					: `The bank did not confirm the outcome of the transfer and may have executed it. ${CHECK_ACCOUNT}`,
				true,
			);
		}

		if (proposal === 'confirmation') {
			const blocking = this.blocking();

			if (blocking) {
				// A confirmation would send the order again while the bank may execute it
				return failed(
					`The bank ${blocking} and did not confirm its outcome; it may execute it. ${CHECK_ACCOUNT}`,
					true,
				);
			}

			this.offered = true;
		}

		return { status: proposal as Continuation };
	}

	/**
	 * What the bank has of the payment that can still execute, a reason against sending it
	 * again, if anything
	 */
	private blocking(): string | undefined {
		if (this.executed) {
			return 'reported the transfer as executed';
		}

		if (this.continuations > 0) {
			return 'has been sent the transfer again after the payee check already';
		}

		return this.allowance(true, true);
	}

	/**
	 * What allows that the bank executes the payment, for the failure reason, if anything
	 * does
	 * @param sentAuthorization whether an authorisation sent counts, not only the answers
	 * @param exceptHeld leave out what the DK continuation is for: a receipt, and an order
	 * the bank holds for HKVPA alone, which the confirmation authorises without the order
	 */
	private allowance(sentAuthorization: boolean, exceptHeld = false): string | undefined {
		const reasons: [boolean, string][] = [
			[
				this.processing !== undefined,
				`processes the transfer under the reference ${this.processing || '(none given)'} (3070)`,
			],
			[this.duplicate, 'reported a duplicate submission of the transfer (9390)'],
			[
				this.maybeExecutedBefore,
				'answered the authorisation saying the order may have been executed already',
			],
			[this.approvalOpen, 'waits for an approval of the transfer that may still be given'],
			[this.waived, 'waived the payee check and the strong authentication (3091, 3076)'],
			// A receipt says more than an authorisation sent
			[
				!exceptHeld && this.received !== undefined,
				`received the transfer (${String(this.received).padStart(4, '0')})`,
			],
			[sentAuthorization && this.authorized, 'was sent the authorisation of the transfer'],
			[!exceptHeld && this.held, 'holds the transfer for its authorisation'],
		];
		return reasons.find(([applies]) => applies)?.[1];
	}
}

function roleOf(segment: Segment): AnswerRole {
	if (segment.header.segId === HKTAN.Id) {
		// The HKTAN for a poll authorises the poll, not the payment
		return (segment as HKTANSegment).segId === HKVPP.Id ? 'check' : 'tan';
	}

	return isOrder(segment.header.segId) ? 'payment' : (ROLES[segment.header.segId] ?? 'message');
}

function failed(reason: string, uncertain: boolean): Outcome {
	return { status: 'failed', reason, uncertain };
}
