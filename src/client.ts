import { internationalAccount } from './accountDescriptor.js';
import { type AccountRef, type BankAccount, describeAccount } from './bankAccount.js';
import { UpdUsage } from './codes.js';
import { FinTSConfig } from './config.js';
import { canSendTanSegment, Dialog } from './dialog.js';
import {
	type AccountBalanceResponse,
	BalanceInteraction,
} from './interactions/balanceInteraction.js';
import { CreditCardStatementInteraction } from './interactions/creditcardStatementInteraction.js';
import { CreditCardStatementInteractionHKKKU } from './interactions/creditcardStatementInteractionHKKKU.js';
import {
	CreditTransferInteraction,
	CreditTransferOrder,
	InstantStatusInteraction,
	type InstantStatusQuery,
	isCollective,
	isInstant,
	type PreparedTransfer,
	type TransferKind,
	type TransferResponse,
	VopAuthorizationInteraction,
	type VopParameters,
	VopPollInteraction,
} from './interactions/creditTransferInteraction.js';
import type {
	ClientResponse,
	CustomerOrderInteraction,
	StatementResponse,
} from './interactions/customerInteraction.js';
import {
	ElectronicStatementInteraction,
	type ElectronicStatementOptions,
	type ElectronicStatementResponse,
} from './interactions/electronicStatementInteraction.js';
import type { InitResponse } from './interactions/initDialogInteraction.js';
import {
	PortfolioInteraction,
	type PortfolioResponse,
} from './interactions/portfolioInteraction.js';
import { StatementInteractionCAMT } from './interactions/statementInteractionCAMT.js';
import { StatementInteractionMT940 } from './interactions/statementInteractionMT940.js';
import {
	buildCollectivePain001,
	buildPain001,
	type CreditTransfer,
	listsFormat,
	type Pain001Message,
	SepaValidationError,
	selectPain001Format,
} from './pain001Builder.js';
import { readPain001 } from './pain001Reader.js';
import { DKKKU } from './segments/DKKKU.js';
import type { HICCMSParameter } from './segments/HICCMS.js';
import type { HIIPMSParameter } from './segments/HIIPMS.js';
import type { HIIPSSParameter } from './segments/HIIPSS.js';
import type { HIIPZSParameter } from './segments/HIIPZS.js';
import type { HISPASParameter } from './segments/HISPAS.js';
import type { HIVPPSParameter } from './segments/HIVPPS.js';
import { HKCAZ } from './segments/HKCAZ.js';
import { HKEKA } from './segments/HKEKA.js';
import { HKIDN } from './segments/HKIDN.js';
import { HKIPS } from './segments/HKIPS.js';
import { HKIPZ } from './segments/HKIPZ.js';
import { HKKAZ } from './segments/HKKAZ.js';
import { HKKKU } from './segments/HKKKU.js';
import { HKSAL } from './segments/HKSAL.js';
import { HKSPA } from './segments/HKSPA.js';
import { HKVPA } from './segments/HKVPA.js';
import { HKVPP } from './segments/HKVPP.js';
import { HKWPD } from './segments/HKWPD.js';
import type { TanMethod } from './tanMethod.js';

export interface SynchronizeResponse extends InitResponse {}

/**
 * A transfer order whose pain.001 the caller built. The document goes to the bank as it is.
 * @property kind the order: HKCCS, or HKCCM for several transfers approved once; HKIPZ and
 * HKIPM for the same as instant payments
 * @property painMessage the pain.001 as text: one payment information block, its debtor the
 * account, executed as soon as possible (ReqdExctnDt 1999-01-01), marked as instant
 * (LclInstrm INST) exactly for HKIPZ and HKIPM
 * @property singleBookings HKCCM: ask the bank to book each transfer on its own
 */
export type TransferOrderRequest = {
	kind: TransferKind;
	painMessage: string;
	singleBookings?: boolean;
};

/**
 * How a collective transfer (HKCCM) goes
 * @property singleBookings ask the bank to book each transfer on its own line; only where
 * the bank allows it (HICCMS)
 * @property debtorName the debtor's name, at most 70 characters; the account holder from
 * the UPD when omitted
 */
export type BatchTransferOptions = {
	singleBookings?: boolean;
	debtorName?: string;
};

/**
 * What the bank's parameters say about a transfer order, for a preview to check an order
 * against before it is sent
 * @property maxTransfers HKCCM, HKIPM: the most transfers one order may carry (HICCMS, HIIPMS)
 * @property sumRequired HKCCM, HKIPM: whether the order must carry the control sum
 * @property singleBookingAllowed HKCCM: whether single bookings may be asked for
 * @property maxCheckedTransfers the most transfers of a collective order the payee check
 * covers (HIVPPS); larger orders are refused
 * @property formats HKIPZ: the pain.001 formats the bank lists for it (HIIPZS)
 * @property conversionAllowed HKIPZ: whether the bank lets the customer allow a conversion
 * into a standard transfer; this library never allows it
 * @property statusQuery HKIPZ: whether the bank answers status requests (HKIPS)
 */
export type TransferParameters = {
	kind: TransferKind;
	versions: number[];
	tanRequired: boolean;
	vopRequired: boolean;
	maxTransfers?: number;
	sumRequired?: boolean;
	singleBookingAllowed?: boolean;
	maxCheckedTransfers?: number;
	formats?: string[];
	conversionAllowed?: boolean;
	statusQuery?: boolean;
};

/** How long the bank may take for a Verification of Payee result, counting the waits between polls */
const VOP_TIMEOUT_SECONDS = 60;
/** The wait between polls when the bank names none (python-fints uses the same) */
const VOP_DEFAULT_WAIT_SECONDS = 2;
/** The format the DK VoP specification names, for a bank whose HIVPPS lists none */
const VOP_DEFAULT_REPORT_FORMAT = 'urn:iso:std:iso:20022:tech:xsd:pain.002.001.10';
/** Status requests for an instant payment before its outcome counts as unclear */
const INSTANT_MAX_STATUS_QUERIES = 10;
/**
 * The wait before a status request when HIIPSS names none, and the most this library waits:
 * above the bank's minimum, which is 35 s at an Atruvia bank (2026-12-07); earlier it knows nothing
 */
const INSTANT_DEFAULT_WAIT_SECONDS = 2;
const INSTANT_MAX_WAIT_SECONDS = 120;

type PendingTransfer = {
	order: CreditTransferOrder;
	dialog: Dialog;
	/**
	 * The reference of the challenge the transfer waits for, if it waits for a TAN, as the
	 * bank sent it: the response handed to the caller may be changed, this is not
	 */
	tanReference?: string;
	/** The TAN method the challenge was issued for */
	tanMethodId?: number;
	/** Whether a step of the transfer has been sent and its answer is not handled yet */
	inFlight: boolean;
};

/** The orders sendTransferOrder() takes */
const TRANSFER_KINDS: readonly TransferKind[] = ['HKCCS', 'HKCCM', 'HKIPZ', 'HKIPM'];

const STEP_IN_FLIGHT =
	'the transfer is still waiting for the answer to its previous step; wait for that response';

/**
 * A client to communicate with a bank over the FinTS protocol
 */
export class FinTSClient {
	private currentDialog: Dialog | undefined;
	private currentTransfer: PendingTransfer | undefined;

	/**
	 * Creates a new FinTS client
	 * @param config - the configuration for the client, use the static factory methods FinTSConfig.forFirstTimeUse or FinTSConfig.fromBankingInformation to create a configuration
	 */
	constructor(public config: FinTSConfig) {
		if (!config) {
			throw new Error('configuration must be provided when creating a FinTSClient');
		}

		if (!(config instanceof FinTSConfig)) {
			throw new Error('configuration must be an instance of class FinTSConfig');
		}
	}

	/**
	 * Selects a TAN method by its ID
	 * @param tanMethodId - the ID of the TAN method to select, get the ID from FinTSClient.config.availableTanMethods
	 * @returns the selected TAN method
	 */
	selectTanMethod(tanMethodId: number): TanMethod {
		return this.config.selectTanMethod(tanMethodId);
	}

	/**
	 * Selects a TAN media by its name
	 * @param tanMediaName - the name of the TAN media to select corresponding to a name in TanMethod.activeTanMedia
	 */
	selectTanMedia(tanMediaName: string): void {
		this.config.selectTanMedia(tanMediaName);
	}

	/**
	 * Synchronizes information with the bank, updating config.bankingInformation
	 * @returns the synchronization response
	 */
	async synchronize(): Promise<SynchronizeResponse> {
		this.currentDialog = new Dialog(this.config, true);
		const responses = await this.currentDialog.start();
		return responses.get(HKIDN.Id) as SynchronizeResponse;
	}

	/**
	 * Continues the synchronization transaction when a TAN is required
	 * @param tanReference The TAN reference provided in the first call's response
	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns the synchronization response
	 */
	async synchronizeWithTan(tanReference: string, tan?: string): Promise<SynchronizeResponse> {
		return await this.continueCustomerInteractionWithTan([HKIDN.Id], tanReference, tan);
	}

	/**
	 * Checks if the bank supports fetching an account balance in general or for the given account number when provided
	 * @param account when the account number is provided, checks if the account supports fetching the balance
	 * @returns true if the bank (and account) supports fetching the account balance
	 */
	canGetAccountBalance(account?: AccountRef): boolean {
		return account
			? this.config.isAccountTransactionSupported(account, HKSAL.Id)
			: this.config.isTransactionSupported(HKSAL.Id);
	}

	/**
	 * Fetches the account balance for the given account number
	 * @param account - the account number to fetch the balance for, must be an account available in the config.baningInformation.UPD.accounts
	 * @returns the account balance response
	 */
	async getAccountBalance(account: AccountRef): Promise<AccountBalanceResponse> {
		const response = await this.startCustomerOrderInteraction(new BalanceInteraction(account));
		return response as AccountBalanceResponse;
	}

	/**
	 * Continues the account balance fetching when a TAN is required
	 * @param tanReference The TAN reference provided in the first call's response
	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns the account balance response
	 */
	async getAccountBalanceWithTan(
		tanReference: string,
		tan?: string,
	): Promise<AccountBalanceResponse> {
		return (await this.continueCustomerInteractionWithTan(
			[HKSAL.Id],
			tanReference,
			tan,
		)) as AccountBalanceResponse;
	}

	/**
	 * Checks if the bank supports fetching account statements in general or for the given account number when provided
	 * @param account when the account number is provided, checks if the account supports fetching of statements
	 * @returns true if the bank (and account) supports fetching account statements
	 */
	canGetAccountStatements(account?: AccountRef): boolean {
		if (account) {
			// Check if either CAMT or MT940 is supported for this account
			return (
				this.config.isAccountTransactionSupported(account, HKCAZ.Id) ||
				this.config.isAccountTransactionSupported(account, HKKAZ.Id)
			);
		} else {
			// Check if either CAMT or MT940 is supported by the bank
			return (
				this.config.isTransactionSupported(HKCAZ.Id) || this.config.isTransactionSupported(HKKAZ.Id)
			);
		}
	}

	/**
	 * Fetches the account statements for the given account number
	 * @param account - the account number to fetch the statements for, must be an account available in the config.baningInformation.UPD.accounts
	 * @param from - an optional start date of the period to fetch the statements for
	 * @param to - an optional end date of the period to fetch the statements for
	 * @param preferCamt - whether to prefer CAMT format over MT940 when both are supported (default: true)
	 * @returns an account statements response containing an array of statements
	 */
	async getAccountStatements(
		account: AccountRef,
		from?: Date,
		to?: Date,
		preferCamt: boolean = true,
	): Promise<StatementResponse> {
		// Check what formats the bank supports
		const camtSupported = this.config.isAccountTransactionSupported(account, 'HKCAZ');
		const mt940Supported = this.config.isAccountTransactionSupported(account, 'HKKAZ');

		if (!camtSupported && !mt940Supported) {
			throw Error(`Account ${describeAccount(account)} does not support account statements`);
		}

		// Choose format based on support and preference
		const useCAMT = (preferCamt && camtSupported) || (!mt940Supported && camtSupported);

		if (useCAMT) {
			return (await this.startCustomerOrderInteraction(
				new StatementInteractionCAMT(account, from, to),
			)) as StatementResponse;
		} else {
			return (await this.startCustomerOrderInteraction(
				new StatementInteractionMT940(account, from, to),
			)) as StatementResponse;
		}
	}

	/**
	 * Continues the account statements fetching when a TAN is required
	 * @param tanReference The TAN reference provided in the first call's response
	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns an account statements response containing an array of statements
	 */
	async getAccountStatementsWithTan(
		tanReference: string,
		tan?: string,
	): Promise<StatementResponse> {
		return (await this.continueCustomerInteractionWithTan(
			[HKCAZ.Id, HKKAZ.Id],
			tanReference,
			tan,
		)) as StatementResponse;
	}

	/**
	 * Checks if the bank supports fetching portfolio information in general or for the given account number when provided
	 * @param account when the account number is provided, checks if the account supports fetching of portfolio information
	 * @returns true if the bank (and account) supports fetching portfolio information
	 */
	canGetPortfolio(account?: AccountRef): boolean {
		return account
			? this.config.isAccountTransactionSupported(account, HKWPD.Id)
			: this.config.isTransactionSupported(HKWPD.Id);
	}

	/**
	 * Fetches the portfolio information for the given depot account number
	 * @param account - the depot account number to fetch the portfolio for, must be an account available in the config.bankingInformation.UPD.accounts
	 * @param currency - optional currency filter for the portfolio statement
	 * @param priceQuality - optional price quality filter ('1' for real-time, '2' for delayed)
	 * @param maxEntries - optional maximum number of entries to retrieve
	 * @returns a portfolio response containing holdings and total value
	 */
	async getPortfolio(
		account: AccountRef,
		currency?: string,
		priceQuality?: '1' | '2',
		maxEntries?: number,
	): Promise<PortfolioResponse> {
		return (await this.startCustomerOrderInteraction(
			new PortfolioInteraction(account, currency, priceQuality, maxEntries),
		)) as PortfolioResponse;
	}

	/**
	 * Continues the portfolio fetching when a TAN is required
	 * @param tanReference The TAN reference provided in the first call's response

	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns a portfolio response containing holdings and total value
	 */
	async getPortfolioWithTan(tanReference: string, tan?: string): Promise<PortfolioResponse> {
		return (await this.continueCustomerInteractionWithTan(
			[HKWPD.Id],
			tanReference,
			tan,
		)) as PortfolioResponse;
	}

	/**
	 * Checks if the bank supports fetching credit card statements in general or for the given account number
	 * @param account when the account number is provided, checks if the account supports fetching of statements
	 * @returns true if the bank (and account) supports fetching credit card statements
	 */
	canGetCreditCardStatements(account?: AccountRef): boolean {
		// HKKKU is the standardized successor of DKKKU; some banks (e.g. Postbank) only offer HKKKU
		return account
			? this.config.isAccountTransactionSupported(account, HKKKU.Id) ||
					this.config.isAccountTransactionSupported(account, DKKKU.Id)
			: this.config.isTransactionSupported(HKKKU.Id) ||
					this.config.isTransactionSupported(DKKKU.Id);
	}

	/**
	 * Fetches the credit card statements for the given account number
	 * @param account - the account number to fetch the statements for, must be a credit card account available
	 * in the config.baningInformation.UPD.accounts
	 * @param from - an optional start date of the period to fetch the statements for
	 * @param to - an optional end date of the period to fetch the statements for
	 * @returns an account statements response containing an array of statements
	 */
	async getCreditCardStatements(
		account: AccountRef,
		from?: Date,
		to?: Date,
	): Promise<StatementResponse> {
		// Prefer HKKKU where the bank offers it for this account; DKKKU has no end date
		if (this.config.isAccountTransactionSupported(account, HKKKU.Id)) {
			return (await this.startCustomerOrderInteraction(
				new CreditCardStatementInteractionHKKKU(account, from, to),
			)) as StatementResponse;
		}
		return (await this.startCustomerOrderInteraction(
			new CreditCardStatementInteraction(account, from),
		)) as StatementResponse;
	}

	/**
	 * Continues the credit card statements fetching when a TAN is required
	 * @param tanReference The TAN reference provided in the first call's response
	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns a credit card statements response containing an array of statements
	 */
	async getCreditCardStatementsWithTan(
		tanReference: string,
		tan?: string,
	): Promise<StatementResponse> {
		return (await this.continueCustomerInteractionWithTan(
			[HKKKU.Id, DKKKU.Id],
			tanReference,
			tan,
		)) as StatementResponse;
	}

	/**
	 * Checks if the bank supports fetching electronic account statements in general or for the given account number
	 * @param account when the account number is provided, checks if the account supports fetching of electronic statements
	 * @returns true if the bank (and account) supports fetching electronic account statements
	 */
	canGetElectronicStatements(account?: AccountRef): boolean {
		return account
			? this.config.isAccountTransactionSupported(account, HKEKA.Id)
			: this.config.isTransactionSupported(HKEKA.Id);
	}

	/**
	 * Fetches an electronic account statement (Elektronischer Kontoauszug) for the given account number
	 *
	 * This returns the statement document the bank files in the customer's electronic mailbox,
	 * usually a PDF, not a list of transactions. The bank hands out one statement per call and
	 * announces a waiting successor in `nextOffset`; pass that value back in `options.offset` to
	 * fetch the next one. Banks that set `receiptRequired` in their HIEKAS parameters keep
	 * offering a statement until it has been acknowledged with its receipt.
	 *
	 * @param account - the account number to fetch the statement for, must be an account available in the config.bankingInformation.upd.accounts
	 * @param options - optional format, statement number and year, entry limit and offset
	 * @returns a response containing the statement documents and the offset of a waiting successor
	 */
	async getElectronicStatements(
		account: AccountRef,
		options?: ElectronicStatementOptions,
	): Promise<ElectronicStatementResponse> {
		return (await this.startCustomerOrderInteraction(
			new ElectronicStatementInteraction(account, options),
		)) as ElectronicStatementResponse;
	}

	/**
	 * Continues the electronic account statement fetching when a TAN is required
	 * @param tanReference The TAN reference provided in the first call's response
	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns a response containing the statement documents
	 */
	async getElectronicStatementsWithTan(
		tanReference: string,
		tan?: string,
	): Promise<ElectronicStatementResponse> {
		return (await this.continueCustomerInteractionWithTan(
			[HKEKA.Id],
			tanReference,
			tan,
		)) as ElectronicStatementResponse;
	}

	/**
	 * Checks if the bank supports SEPA credit transfers in general or from the given account when provided:
	 * HKCCS in a version this library speaks, a pain.001 format it builds, where the bank requires
	 * Verification of Payee for transfers, readable VoP parameters (HIVPPS), and, where the bank requires
	 * a TAN or VoP for them, a selected TAN method of version 6 or later
	 * @param account when the account number is provided, checks if the account allows transfers and has an IBAN;
	 * an account whose UPD entry does not list HKCCS counts only with UPD usage 1, which leaves it to the bank
	 * @returns true if the bank (and account) supports SEPA credit transfers
	 */
	canTransfer(account?: AccountRef): boolean {
		return this.canTransferAs('HKCCS', account);
	}

	/**
	 * Starts a SEPA credit transfer (HKCCS), executed as soon as possible.
	 *
	 * It starts a payment, and its first call can already be final: a bank may execute the
	 * transfer without asking for a confirmation or a TAN. `confirmTransfer()` and
	 * `transferWithTan()` can authorise it while it is pending. The input is checked before
	 * anything is sent: an invalid IBAN, BIC, amount or text throws a `SepaValidationError`, and
	 * nothing is transliterated or shortened.
	 *
	 * Where the bank requires Verification of Payee, it checks the payee's name against the IBAN
	 * first, and the response carries the result in `vop`. Then:
	 * - `requiresVopConfirmation`: the bank waits for a decision. Show `vop` (with `vop.notice`,
	 *   the notice lines of `vop.paymentStatusReport?.groupReasons` and, for a close match,
	 *   `vop.suggestedName`) to the user, then call
	 *   `confirmTransfer(transferId)` to authorise the transfer anyway, or
	 *   `cancelTransfer(transferId)` to drop it. Nothing is confirmed
	 *   automatically, whatever the result.
	 * - `requiresTan`: the payee matched (or the bank requires no check) and the bank asks for
	 *   the TAN; continue with `transferWithTan()`, or drop the transfer with
	 *   `cancelTransfer(transferId)`.
	 * - `success` and neither flag: the bank accepted the transfer.
	 * - `success: false`: the transfer stopped; `bankAnswers` and `failureReason` say why. Anything
	 *   unexpected, such as an unknown result code or a missing VoP ID, ends it this way. With
	 *   `outcomeUncertain` the bank may have executed the order without confirming it (it
	 *   received the order and a later step failed or timed out, it answered 9000, or it
	 *   reported an execution its other answers contradict): check the account before
	 *   sending it again.
	 *
	 * While the bank is still checking the payee, the call asks again until the result is
	 * there; `bankAnswers` then holds the answers to every one of these messages.
	 *
	 * Only one transfer can be in progress per client. Every response carries the same
	 * `transferId` for it.
	 *
	 * @param account - the account to transfer from, must be an account available in the config.bankingInformation.upd.bankAccounts with an IBAN
	 * @param transfer - the payee, amount and purpose
	 * @returns the transfer response
	 * @throws SepaValidationError when the transfer data is invalid
	 * @throws Error when a transfer is already in progress, the account cannot transfer, or the
	 * connection fails; an error after the first message was sent leaves the outcome unknown,
	 * check the account before trying again
	 */
	async transfer(account: AccountRef, transfer: CreditTransfer): Promise<TransferResponse> {
		return this.startSingle('HKCCS', account, transfer);
	}

	/**
	 * Checks if the bank supports SEPA Instant Payments (HKIPZ) in general or from the given
	 * account: what canTransfer() checks, for HKIPZ
	 * @param account when provided, checks if the account allows instant payments and has an IBAN
	 * @returns true if the bank (and account) supports instant payments
	 */
	canInstantTransfer(account?: AccountRef): boolean {
		return this.canTransferAs('HKIPZ', account);
	}

	/**
	 * Starts a SEPA Instant Payment (HKIPZ). It runs as `transfer()` does, with the same
	 * responses and steps after them, the payee check included. The bank is never allowed to
	 * turn it into a standard transfer.
	 *
	 * Where the bank accepts it without a final status (3045, or 0010 with HIIPZ's reference
	 * and no 0020), the call asks for the status
	 * (HKIPS) until the bank reports one, at most 10 times: status 7 is `success`; a rejection
	 * is `success: false`; no final status is `success: false` with `outcomeUncertain`. Where the
	 * bank cannot execute it instantly (3270), it ends with `success: false`, nothing executed and
	 * no standard transfer sent: `bankAnswers` and `answers` carry the 3270.
	 * @param account the account to transfer from
	 * @param transfer the payee, amount and purpose
	 * @throws SepaValidationError when the transfer data is invalid
	 * @throws Error when a transfer is already in progress or the account cannot send instant payments
	 */
	async instantTransfer(account: AccountRef, transfer: CreditTransfer): Promise<TransferResponse> {
		return this.startSingle('HKIPZ', account, transfer);
	}

	private startSingle(
		kind: 'HKCCS' | 'HKIPZ',
		account: AccountRef,
		transfer: CreditTransfer,
	): Promise<TransferResponse> {
		this.checkNoTransferInProgress();

		// The payment as it is now: the caller's objects may change during the login
		const accountRef = typeof account === 'string' ? account : { ...account };
		const payment: CreditTransfer =
			transfer && typeof transfer === 'object'
				? {
						// Read one by one, so that a getter counts like a field
						name: transfer.name,
						iban: transfer.iban,
						bic: transfer.bic,
						amount: transfer.amount,
						purpose: transfer.purpose,
						endToEndId: transfer.endToEndId,
						debtorName: transfer.debtorName,
					}
				: transfer;
		return this.startTransfer(() => this.prepareTransfer(accountRef, payment, kind));
	}

	/**
	 * Sends a transfer order whose pain.001 the caller built. It runs as `transfer()` does, with
	 * the same responses and the same steps after them: the payee check (`vop`),
	 * `confirmTransfer()`, `cancelTransfer()`, `transferWithTan()`. Nothing is confirmed
	 * automatically. `classifyTransferOutcome(response.answers)` says what became of the order.
	 * @param account the account to transfer from; the document's debtor IBAN must be its IBAN
	 * @param order the kind and the document
	 * @throws SepaValidationError when the document cannot be read or does not add up
	 * @throws Error when a transfer is already in progress, or the bank or account does not
	 * allow the order
	 */
	async sendTransferOrder(
		account: AccountRef,
		order: TransferOrderRequest,
	): Promise<TransferResponse> {
		this.checkNoTransferInProgress();
		const accountRef = typeof account === 'string' ? account : { ...account };
		// Read once: the caller's object may change during the login
		const request: TransferOrderRequest = {
			kind: order?.kind,
			painMessage: order?.painMessage,
			singleBookings: order?.singleBookings,
		};
		return this.startTransfer(() => this.prepareOrder(accountRef, request));
	}

	/**
	 * Checks if the bank supports collective SEPA credit transfers (HKCCM) in general or from the
	 * given account: what canTransfer() checks, for HKCCM
	 * @param account when provided, checks if the account allows collective transfers and has an IBAN
	 * @returns true if the bank (and account) supports collective transfers
	 */
	canBatchTransfer(account?: AccountRef): boolean {
		return this.canTransferAs('HKCCM', account);
	}

	/**
	 * Starts a collective SEPA credit transfer (HKCCM): several transfers in one pain.001,
	 * executed as soon as possible and approved once. It runs as `transfer()` does, with the same
	 * responses and the same steps after them. The payee check covers every transfer:
	 * `vop.transactions` holds the result of each by its end-to-end reference, and `vop.result`
	 * is a match only when every transfer matches. A report that leaves a transfer out or
	 * contradicts itself stops the order.
	 *
	 * Checked before anything is sent: each transfer as `transfer()` checks it, an end-to-end
	 * reference of its own for each, the bank's limits (the most transfers per order, whether
	 * single bookings are allowed, the most transfers the payee check covers).
	 * @param account the account to transfer from
	 * @param transfers the transfers, each with its own `endToEndId`; their `debtorName` is not read
	 * @param options single bookings and the debtor's name
	 * @returns the transfer response
	 * @throws SepaValidationError when a transfer's data is invalid, naming it (`transfers[1].iban`)
	 * @throws Error when a transfer is already in progress, or the bank or account does not
	 * allow the order
	 */
	async batchTransfer(
		account: AccountRef,
		transfers: CreditTransfer[],
		options: BatchTransferOptions = {},
	): Promise<TransferResponse> {
		return this.startBatch('HKCCM', account, transfers, options);
	}

	/**
	 * Checks if the bank lists collective SEPA Instant Payments (HKIPM) and supports them in
	 * general or from the given account: what canBatchTransfer() checks, for HKIPM
	 * @param account when provided, checks if the account allows them and has an IBAN
	 */
	canInstantBatchTransfer(account?: AccountRef): boolean {
		return this.canTransferAs('HKIPM', account);
	}

	/**
	 * Starts a collective SEPA Instant Payment (HKIPM), as `batchTransfer()` does. Single
	 * bookings are not offered: HKIPM v1 has no field for them. An order the bank
	 * accepts without a final status (3045) ends with `outcomeUncertain`: this library asks for
	 * the status of single instant payments only. 3270 ends it as `instantTransfer()` describes.
	 */
	async instantBatchTransfer(
		account: AccountRef,
		transfers: CreditTransfer[],
		options: BatchTransferOptions = {},
	): Promise<TransferResponse> {
		return this.startBatch('HKIPM', account, transfers, options);
	}

	private startBatch(
		kind: 'HKCCM' | 'HKIPM',
		account: AccountRef,
		transfers: CreditTransfer[],
		options: BatchTransferOptions,
	): Promise<TransferResponse> {
		this.checkNoTransferInProgress();
		const accountRef = typeof account === 'string' ? account : { ...account };
		// The payments as they are now: the caller's objects may change during the login
		const payments: CreditTransfer[] = Array.isArray(transfers)
			? transfers.map((transfer) =>
					transfer && typeof transfer === 'object'
						? {
								name: transfer.name,
								iban: transfer.iban,
								bic: transfer.bic,
								amount: transfer.amount,
								purpose: transfer.purpose,
								endToEndId: transfer.endToEndId,
							}
						: transfer,
				)
			: transfers;
		const { singleBookings, debtorName } = options ?? {};
		return this.startTransfer(() =>
			this.prepareBatch(kind, accountRef, payments, { singleBookings, debtorName }),
		);
	}

	/**
	 * What the bank's parameters say about a transfer order
	 * @returns undefined when the bank does not offer the order
	 */
	getTransferParameters(kind: TransferKind): TransferParameters | undefined {
		const transaction = this.config.bankingInformation.bpd?.allowedTransactions.find(
			(t) => t.transId === kind,
		);

		if (!transaction) {
			return undefined;
		}

		const vop = this.config.getTransactionParameters<HIVPPSParameter>(HKVPP.Id);
		const vopRequired =
			this.config.isTransactionSupported(HKVPP.Id) &&
			!!vop?.vopRequiredTransactions?.includes(kind);
		const base: TransferParameters = {
			kind,
			versions: [...transaction.versions],
			tanRequired: !!transaction.tanRequired,
			vopRequired,
		};

		if (kind === 'HKIPZ') {
			const params = transaction.params as HIIPZSParameter | undefined;
			return {
				...base,
				formats: this.listedFormats(kind),
				conversionAllowed: params?.conversionAllowed,
				statusQuery: !!this.getInstantStatusQuery(),
			};
		}

		if (kind === 'HKIPM') {
			const params = transaction.params as HIIPMSParameter | undefined;
			return {
				...base,
				maxTransfers: params?.maxTransfers || undefined,
				sumRequired: params?.sumRequired,
				// HKIPM v1 has no field to ask for single bookings (unconfirmed, see HKIPM)
				singleBookingAllowed: false,
				maxCheckedTransfers: vopRequired ? vop?.maxOptInTransactions || undefined : undefined,
			};
		}

		if (!isCollective(kind)) {
			return base;
		}

		const params = transaction.params as HICCMSParameter | undefined;
		return {
			...base,
			maxTransfers: params?.maxTransfers || undefined,
			sumRequired: params?.sumRequired,
			singleBookingAllowed: params?.singleBookingAllowed,
			maxCheckedTransfers: vopRequired ? vop?.maxOptInTransactions || undefined : undefined,
		};
	}

	private canTransferAs(kind: TransferKind, account?: AccountRef): boolean {
		if (account) {
			// An unknown account is a mistake of the caller, as for the other can... methods
			this.config.getBankAccount(account);
		}

		try {
			this.checkTransferSupport(account, kind);
			return true;
		} catch {
			return false;
		}
	}

	private checkNoTransferInProgress(): void {
		if (this.currentTransfer) {
			throw new Error(
				'a transfer is already in progress; continue it or call cancelTransfer() first',
			);
		}
	}

	private async startTransfer(build: () => PreparedTransfer): Promise<TransferResponse> {
		const order = new CreditTransferOrder(build);
		const dialog = new Dialog(this.config, false);
		dialog.addCustomerInteraction(new CreditTransferInteraction(order, 'submit'));
		const pending: PendingTransfer = { order, dialog, inFlight: false };
		this.currentTransfer = pending;

		return this.driveTransfer(pending, () => dialog.start());
	}

	/**
	 * Authorises the transfer despite the Verification of Payee result, after the user has seen
	 * `vop` and decided to go ahead. Only callable when the last response had
	 * `requiresVopConfirmation`. The bank may then ask for a TAN (`requiresTan`).
	 *
	 * Authorising a transfer to a payee whose name does not match may mean the money goes to
	 * someone else, and the payer's bank is then not liable for that.
	 * @param transferId the `transferId` of the response the user decided on
	 * @returns the transfer response
	 * @throws Error when that transfer is not the one waiting for a confirmation, or, before
	 * anything is sent and with the transfer still pending, when no TAN method of version 6
	 * or later is selected
	 */
	async confirmTransfer(transferId: string): Promise<TransferResponse> {
		const transfer = this.currentTransfer;

		if (transfer?.inFlight) {
			throw new Error(STEP_IN_FLIGHT);
		}

		if (
			!transfer ||
			transfer.order.transferId !== transferId ||
			transfer.order.status !== 'awaitingConfirmation'
		) {
			throw new Error(
				'no transfer is waiting for a confirmation of its Verification of Payee result',
			);
		}

		// HKVPA, the order and HKTAN go together (DK VoP E.8.1 rule 4): nothing goes out
		// without a TAN method that can send HKTAN
		if (!transfer.order.authorizationOnly && !canSendTanSegment(this.config)) {
			throw new Error(
				'the confirmation needs a TAN method of version 6 or later; select one with selectTanMethod()',
			);
		}

		transfer.order.confirmed = true;

		return this.driveTransfer(transfer, () =>
			transfer.dialog.continueWith(
				transfer.order.authorizationOnly
					? new VopAuthorizationInteraction(transfer.order)
					: new CreditTransferInteraction(transfer.order, 'confirm'),
			),
		);
	}

	/**
	 * Continues the transfer when a TAN is required. With a decoupled TAN method, call it again
	 * while the response still has `requiresTan`, after the user has approved in their app.
	 * @param tanReference The TAN reference provided in the previous response
	 * @param tan The TAN entered by the user, can be omitted if a decoupled TAN method is used
	 * @returns the transfer response
	 * @throws Error, before anything is sent and with the transfer still pending, when the
	 * TAN method the challenge was issued for is no longer selected
	 */
	async transferWithTan(tanReference: string, tan?: string): Promise<TransferResponse> {
		const transfer = this.currentTransfer;

		if (transfer?.inFlight) {
			throw new Error(STEP_IN_FLIGHT);
		}

		if (transfer?.tanReference === undefined) {
			throw new Error('no transfer is waiting for a TAN');
		}

		if (transfer.tanReference !== tanReference) {
			throw new Error(
				'the TAN reference does not belong to the challenge of the transfer in progress',
			);
		}

		// The answer to the challenge, HKVPA included, goes out only with the HKTAN of the
		// method the challenge is for
		if (!canSendTanSegment(this.config) || this.config.tanMethodId !== transfer.tanMethodId) {
			throw new Error(
				'the TAN method of the challenge is no longer selected; select it again with selectTanMethod()',
			);
		}

		if (!this.config.selectedTanMethod?.isDecoupled && !tan) {
			throw new Error('TAN must be provided for non-decoupled TAN methods');
		}

		return this.driveTransfer(transfer, () => transfer.dialog.continue(tanReference, tan));
	}

	/**
	 * Drops the transfer in progress without executing it and ends its dialog. Call it after a
	 * response with `requiresVopConfirmation` or `requiresTan` when the user decides against the
	 * transfer. Does nothing when that transfer is no longer in progress.
	 * @param transferId the `transferId` of the transfer to drop
	 * @throws Error while a step of the transfer still waits for the bank's answer: that
	 * answer may already have executed it
	 */
	async cancelTransfer(transferId: string): Promise<void> {
		const transfer = this.currentTransfer;

		if (!transfer || transfer.order.transferId !== transferId) {
			return;
		}

		if (transfer.inFlight) {
			throw new Error(STEP_IN_FLIGHT);
		}

		this.currentTransfer = undefined;

		if (!transfer.dialog.hasEnded) {
			await transfer.dialog.end();
		}
	}

	private async startCustomerOrderInteraction(
		interaction: CustomerOrderInteraction,
	): Promise<ClientResponse> {
		this.currentDialog = new Dialog(this.config, false);
		this.currentDialog.addCustomerInteraction(interaction);
		const responses = await this.currentDialog.start();

		const response = responses.get(interaction.segId);
		if (response) {
			return response;
		} else {
			const lastResponse = [...responses.values()].at(-1);
			if (lastResponse) {
				return lastResponse;
			} else {
				throw new Error(
					`No response received for customer interaction with segment ID '${interaction.segId}'`,
				);
			}
		}
	}

	private async continueCustomerInteractionWithTan(
		segIds: string[],
		tanReference: string,
		tan?: string,
	): Promise<ClientResponse> {
		if (!this.currentDialog) {
			throw new Error('no customer dialog was started which can continue');
		}

		const responses = await this.currentDialog.continue(tanReference, tan);

		for (const segId of segIds) {
			const response = responses.get(segId);
			if (response) {
				return response;
			}
		}

		const lastResponse = [...responses.values()].at(-1);
		if (lastResponse) {
			return lastResponse;
		} else {
			throw new Error(
				`No response received for customer interaction with segment IDs '${segIds.join(', ')}'`,
			);
		}
	}

	/**
	 * What canTransfer() checks, from the banking information as it is now
	 * @throws Error naming what does not allow the transfer
	 */
	private checkTransferSupport(account?: AccountRef, kind: TransferKind = 'HKCCS') {
		const orderVersion = this.config.getMaxSupportedTransactionVersion(kind);

		if (!orderVersion) {
			throw new Error(
				`the bank does not support SEPA credit transfers (${kind}) in a version this library supports`,
			);
		}

		// With UPD usage 1 the bank decides on a transaction the account does not list
		if (
			account &&
			this.config.bankingInformation.upd?.usage !== UpdUsage.MissingUnknown &&
			!this.config.isAccountTransactionSupported(account, kind)
		) {
			throw new Error(
				`account ${describeAccount(account)} does not allow SEPA credit transfers (${kind}) according to the bank's account information (UPD)`,
			);
		}

		if (account && !this.config.getBankAccount(account).iban) {
			throw new Error(`account ${describeAccount(account)} has no IBAN to transfer from`);
		}

		const descriptor = selectPain001Format(this.listedFormats(kind));

		if (!descriptor) {
			throw new Error(
				'the bank supports none of the pain.001 formats this library builds (pain.001.001.09, pain.001.001.03)',
			);
		}

		const vopParameters = this.getVopParameters(kind);
		const tanRequired = this.config.bankingInformation.bpd?.allowedTransactions.find(
			(t) => t.transId === kind,
		)?.tanRequired;

		// The check and the order go only together with HKTAN (DK VoP specification E.8.1)
		if ((tanRequired || vopParameters) && !canSendTanSegment(this.config)) {
			throw new Error(
				'the bank requires a TAN for transfers, but no TAN method of version 6 or later is selected; select one with selectTanMethod()',
			);
		}

		return { orderVersion, descriptor, vopParameters };
	}

	/**
	 * Builds the order from the banking information as it is at the time of the call: once
	 * when the transfer is created, and again right before it is first sent, after the dialog
	 * initialisation may have brought new parameters
	 */
	private prepareTransfer(
		account: AccountRef,
		transfer: CreditTransfer,
		kind: 'HKCCS' | 'HKIPZ' = 'HKCCS',
	): PreparedTransfer {
		const { orderVersion, descriptor, vopParameters } = this.checkTransferSupport(account, kind);
		const bankAccount = this.config.getBankAccount(account);
		const pain = buildPain001(
			{
				name: transfer.debtorName ?? bankAccount.holder1,
				iban: bankAccount.iban ?? '',
				bic: bankAccount.bic,
			},
			transfer,
			descriptor,
			undefined,
			{ instant: isInstant(kind) },
		);

		return {
			kind,
			account: internationalAccount(this.config, bankAccount),
			pain,
			orderVersion,
			vopParameters,
			statusQuery: kind === 'HKIPZ' ? this.getInstantStatusQuery() : undefined,
		};
	}

	/**
	 * Prepares an order whose pain.001 the caller built, as prepareTransfer() does: once when
	 * it is created and again right before it is first sent
	 */
	private prepareOrder(account: AccountRef, request: TransferOrderRequest): PreparedTransfer {
		const { kind } = request;

		if (!TRANSFER_KINDS.includes(kind)) {
			throw new Error(`${kind} is not a transfer order this library sends`);
		}

		const { orderVersion, vopParameters } = this.checkTransferSupport(account, kind);
		const bankAccount = this.config.getBankAccount(account);
		const pain = readPain001(request.painMessage);

		if (pain.debtorIban !== bankAccount.iban?.replace(/\s+/g, '').toUpperCase()) {
			throw new SepaValidationError('DbtrAcct', "the debtor IBAN is not the account's IBAN");
		}

		const listed = this.listedFormats(kind).filter((format) => !!format);

		if (listed.length && !listed.some((format) => listsFormat(format, pain.descriptor))) {
			throw new Error(`the bank does not list the pain.001 format of the document for ${kind}`);
		}

		// No order of one kind goes as the other: no silent fallback either way
		if (pain.instant && !isInstant(kind)) {
			throw new SepaValidationError('LclInstrm', `an instant payment cannot go as ${kind}`);
		}

		if (!pain.instant && isInstant(kind)) {
			throw new SepaValidationError(
				'LclInstrm',
				`${kind} needs a document marked as instant (INST)`,
			);
		}

		if (!isCollective(kind)) {
			if (pain.transactions.length !== 1) {
				throw new Error(`${kind} carries one transfer; send several as a collective order`);
			}

			return {
				kind,
				account: internationalAccount(this.config, bankAccount),
				pain,
				orderVersion,
				vopParameters,
				statusQuery: kind === 'HKIPZ' ? this.getInstantStatusQuery() : undefined,
			};
		}

		// Single bookings asked for in the segment and batch booking in the document contradict
		if (request.singleBookings && pain.batchBooking === true) {
			throw new SepaValidationError('BtchBookg', 'single bookings contradict BtchBookg true');
		}

		return this.collectiveOrder(
			kind,
			bankAccount,
			pain,
			orderVersion,
			vopParameters,
			request.singleBookings,
		);
	}

	/** Prepares a collective transfer the library builds, as prepareTransfer() does */
	private prepareBatch(
		kind: 'HKCCM' | 'HKIPM',
		account: AccountRef,
		transfers: CreditTransfer[],
		options: BatchTransferOptions,
	): PreparedTransfer {
		const { orderVersion, descriptor, vopParameters } = this.checkTransferSupport(account, kind);
		const bankAccount = this.config.getBankAccount(account);
		const pain = buildCollectivePain001(
			{
				name: options.debtorName ?? bankAccount.holder1,
				iban: bankAccount.iban ?? '',
				bic: bankAccount.bic,
			},
			transfers,
			descriptor,
			{
				...(options.singleBookings ? { batchBooking: false } : {}),
				instant: isInstant(kind),
			},
		);

		return this.collectiveOrder(
			kind,
			bankAccount,
			pain,
			orderVersion,
			vopParameters,
			options.singleBookings,
		);
	}

	/**
	 * A collective order within the bank's limits
	 * @throws Error naming the limit the order exceeds
	 */
	private collectiveOrder(
		kind: TransferKind,
		bankAccount: BankAccount,
		pain: Pain001Message,
		orderVersion: number,
		vopParameters: VopParameters | undefined,
		singleBookings: boolean | undefined,
	): PreparedTransfer {
		const parameters = this.getTransferParameters(kind);
		const count = pain.transactions.length;

		if (parameters?.maxTransfers && count > parameters.maxTransfers) {
			throw new Error(`the bank takes at most ${parameters.maxTransfers} transfers in one ${kind}`);
		}

		if (singleBookings && !parameters?.singleBookingAllowed) {
			throw new Error(`the bank does not allow single bookings for ${kind}`);
		}

		if (vopParameters) {
			const vop = this.config.getTransactionParameters<HIVPPSParameter>(HKVPP.Id);

			// The payee check covers every transfer or the order does not go
			if (parameters?.maxCheckedTransfers && count > parameters.maxCheckedTransfers) {
				throw new Error(
					`the bank checks the payees of at most ${parameters.maxCheckedTransfers} transfers in one ${kind}`,
				);
			}

			if (count === 1 && vop?.batchWithSingleOrderAllowed === false) {
				throw new Error(`the bank does not check a ${kind} with one transfer; send it as HKCCS`);
			}
		}

		return {
			kind,
			account: internationalAccount(this.config, bankAccount),
			pain,
			orderVersion,
			sum: { value: Number(pain.controlSum), currency: 'EUR' },
			singleBookings: singleBookings || undefined,
			vopParameters,
		};
	}

	/** The pain.001 formats the bank lists for the order: HIIPZS's for HKIPZ, else HISPAS's */
	private listedFormats(kind: TransferKind): string[] {
		const instant =
			kind === 'HKIPZ'
				? this.config.getTransactionParameters<HIIPZSParameter>(HKIPZ.Id)?.supportedSepaFormats
				: undefined;
		return instant?.some((format) => !!format)
			? instant
			: (this.config.getTransactionParameters<HISPASParameter>(HKSPA.Id)?.supportedSepaFormats ??
					[]);
	}

	/**
	 * How to ask for the status of an instant payment (HKIPS)
	 * @returns undefined when the bank does not offer the request in a version this library speaks
	 */
	private getInstantStatusQuery(): InstantStatusQuery | undefined {
		const hkipsVersion = this.config.getMaxSupportedTransactionVersion(HKIPS.Id);

		if (!hkipsVersion) {
			return undefined;
		}

		const params = this.config.getTransactionParameters<HIIPSSParameter>(HKIPS.Id);
		const formats = (params?.supportedSepaFormats ?? []).filter((format) => !!format);
		const wait = Number(params?.minWaitSeconds);
		return {
			hkipsVersion,
			reportFormats: formats.length ? formats : [VOP_DEFAULT_REPORT_FORMAT],
			waitSeconds: Math.min(
				INSTANT_MAX_WAIT_SECONDS,
				Number.isFinite(wait) && wait > 0 ? wait : INSTANT_DEFAULT_WAIT_SECONDS,
			),
		};
	}

	/**
	 * What the bank's parameters say about Verification of Payee for transfers
	 * @returns undefined when the bank does not require it for the order
	 * @throws Error when the bank announces it but its parameters cannot be used
	 */
	private getVopParameters(kind: TransferKind = 'HKCCS'): VopParameters | undefined {
		if (!this.config.isTransactionSupported(HKVPP.Id)) {
			return undefined;
		}

		const params = this.config.getTransactionParameters<HIVPPSParameter>(HKVPP.Id);

		// Unreadable parameters must not be taken for "no check required"
		if (!params || !Array.isArray(params.vopRequiredTransactions)) {
			throw new Error(
				'the bank announces Verification of Payee (HKVPP), but its parameters (HIVPPS) could not be read',
			);
		}

		if (!params.vopRequiredTransactions.includes(kind)) {
			return undefined;
		}

		const hkvppVersion = this.config.getMaxSupportedTransactionVersion(HKVPP.Id);
		const hkvpaVersion = this.config.getMaxSupportedTransactionVersion(HKVPA.Id);

		if (!hkvppVersion || !hkvpaVersion) {
			throw new Error(
				'the bank requires Verification of Payee for transfers, but not in a version of HKVPP and HKVPA this library supports',
			);
		}

		const reportFormats = (params.supportedReportFormats ?? '')
			.split(/[;,\s]+/)
			.filter((format) => !!format)
			.slice(0, 99);

		return {
			reportFormats: reportFormats.length ? reportFormats : [VOP_DEFAULT_REPORT_FORMAT],
			noticeStructured: !!params.noticeStructured,
			hkvppVersion,
			hkvpaVersion,
		};
	}

	/**
	 * Runs one step of the given transfer, then asks again for a Verification of Payee
	 * result for as long as the bank is still producing it. The transfer is marked in
	 * flight before anything is sent, so that no other step overlaps this one, and only
	 * this transfer is dropped when it ends.
	 */
	private async driveTransfer(
		transfer: PendingTransfer,
		step: () => Promise<Map<string, ClientResponse>>,
	): Promise<TransferResponse> {
		transfer.inFlight = true;

		try {
			return await this.runTransferStep(transfer, step);
		} finally {
			transfer.inFlight = false;
		}
	}

	private async runTransferStep(
		transfer: PendingTransfer,
		step: () => Promise<Map<string, ClientResponse>>,
	): Promise<TransferResponse> {
		const { order, dialog } = transfer;
		const release = () => {
			if (this.currentTransfer === transfer) {
				this.currentTransfer = undefined;
			}
		};
		let response: TransferResponse | undefined;
		// Any message of the call may update it, the dialog initialisation above all
		const bankingInformation = JSON.stringify(this.config.bankingInformation);
		const withUpdate = (response: TransferResponse): TransferResponse =>
			JSON.stringify(this.config.bankingInformation) === bankingInformation
				? response
				: { ...response, bankingInformationUpdated: true };

		transfer.tanReference = undefined;

		try {
			order.lastResponse = undefined;
			await step();
			response = this.toTransferResponse(order, dialog);
			let waitedSeconds = 0;

			while (order.status === 'polling' && response.success) {
				const waitSeconds = Math.max(1, order.waitSeconds ?? VOP_DEFAULT_WAIT_SECONDS);

				if (waitedSeconds + waitSeconds > VOP_TIMEOUT_SECONDS) {
					order.status = 'failed';
					const { reason, uncertain } = order.evidence.giveUp(
						`The bank did not deliver the Verification of Payee result within ${VOP_TIMEOUT_SECONDS} seconds.`,
					);
					response = {
						...response,
						success: false,
						outcomeUncertain: uncertain,
						failureReason: reason,
					};
					break;
				}

				waitedSeconds += waitSeconds;
				await this.sleep(waitSeconds * 1000);
				order.lastResponse = undefined;
				await dialog.continueWith(new VopPollInteraction(order));
				// The caller sees what the bank said on every poll of this call
				const earlierAnswers: TransferResponse['bankAnswers'] = response.bankAnswers;
				response = this.toTransferResponse(order, dialog);
				response = { ...response, bankAnswers: [...earlierAnswers, ...response.bankAnswers] };
			}

			while (order.status === 'awaitingStatus' && response.success) {
				if (order.statusQueries >= INSTANT_MAX_STATUS_QUERIES) {
					order.status = 'failed';
					const { reason } = order.evidence.giveUp(
						`The bank reported no final status of the instant payment after ${INSTANT_MAX_STATUS_QUERIES} requests.`,
						true,
					);
					response = { ...response, success: false, outcomeUncertain: true, failureReason: reason };
					break;
				}

				await this.sleep((order.statusQuery?.waitSeconds ?? INSTANT_DEFAULT_WAIT_SECONDS) * 1000);
				order.lastResponse = undefined;
				await dialog.continueWith(new InstantStatusInteraction(order));
				const earlierAnswers: TransferResponse['bankAnswers'] = response.bankAnswers;
				response = this.toTransferResponse(order, dialog);
				response = { ...response, bankAnswers: [...earlierAnswers, ...response.bankAnswers] };
			}
		} catch (error) {
			release();

			// The bank accepted the order and only ending the dialog failed: still a success
			if (order.status === 'accepted' && order.lastResponse) {
				return withUpdate(order.lastResponse);
			}

			await this.endQuietly(dialog);
			const { refused } = order.evidence;

			// Without an answer the outcome is unknown, as any error says; once the answers so
			// far allow that the bank executes the payment, or the payment was refused here,
			// the caller gets them with the uncertainty
			if (!refused && !order.evidence.mayHaveExecuted()) {
				throw error;
			}

			order.status = 'failed';
			const { reason } = order.evidence.giveUp(
				refused ?? `The answer of the bank did not arrive (${(error as Error).message}).`,
				true,
			);
			return withUpdate({
				...(response ?? this.unanswered(order, dialog)),
				success: false,
				requiresTan: false,
				requiresVopConfirmation: false,
				outcomeUncertain: true,
				failureReason: reason,
				answers: [...order.evidence.answers],
			});
		}

		response = withUpdate(response);

		if (response.success && response.requiresTan) {
			transfer.tanReference = response.tanReference;
			transfer.tanMethodId = this.config.tanMethodId;
		}

		if (order.status === 'accepted') {
			// The dialog has already sent HKEND
			release();
		} else if (!response.success || order.status === 'failed') {
			release();
			await this.endQuietly(dialog);
		}

		return response;
	}

	/**
	 * The response of the transfer interaction, or, when the dialog stopped before the transfer
	 * was sent (a TAN or an error in the dialog initialisation or a step it queued, such as
	 * HKSPA), the response of the interaction it stopped at
	 */
	private toTransferResponse(order: CreditTransferOrder, dialog: Dialog): TransferResponse {
		if (order.lastResponse) {
			return order.lastResponse;
		}

		const segId = dialog.currentInteraction?.segId;
		const response = segId ? dialog.responses.get(segId) : undefined;

		if (!response) {
			throw new Error('No response received for the transfer');
		}

		const transferResponse: TransferResponse = {
			...response,
			requiresVopConfirmation: false,
			vop: order.vopResult,
			transferId: order.transferId,
			endToEndId: order.pain.endToEndId,
			outcomeUncertain: false,
			answers: [...order.evidence.answers],
		};

		if (response.requiresTan && response.success && response.tanReference) {
			return transferResponse;
		}

		order.status = 'failed';
		return {
			...transferResponse,
			success: false,
			requiresTan: false,
			failureReason:
				'The dialog stopped before the transfer was sent, see bankAnswers. The transfer was not executed.',
		};
	}

	/** The response of a transfer step the bank did not answer */
	private unanswered(order: CreditTransferOrder, dialog: Dialog): TransferResponse {
		return {
			dialogId: dialog.dialogId,
			success: false,
			bankingInformationUpdated: false,
			bankAnswers: [],
			requiresTan: false,
			requiresVopConfirmation: false,
			vop: order.vopResult,
			transferId: order.transferId,
			endToEndId: order.pain.endToEndId,
			outcomeUncertain: true,
			answers: [...order.evidence.answers],
		};
	}

	private async endQuietly(dialog: Dialog): Promise<void> {
		try {
			await dialog.end();
		} catch {
			// The dialog times out at the bank all the same
		}
	}

	private sleep(milliseconds: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, milliseconds));
	}
}
