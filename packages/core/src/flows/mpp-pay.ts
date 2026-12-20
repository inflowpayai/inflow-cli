import {
  HEADERS,
  cardChargeRequestSchema,
  cardCredentialPayloadSchema,
  cardPaymentOptionsSchema,
  encode,
  type CardPaymentOptions,
  type InflowPaymentOptions,
  type MppChallenge,
  type MppClient,
  type MppReceipt,
  type MppTransactionResponse,
  parseChallengeHeaders,
  readHeader,
  readHeaderAll,
  SCHEME_PAYMENT,
  decodeReceipt,
  decodeCredential,
  CREDENTIAL_TRANSACTION_ID,
  subscriptionOptionFingerprints,
} from '@inflowpayai/mpp';
import type { SellerProbeOptions } from '@inflowpayai/x402-buyer/probe';
import { userFacingApiError } from './api-error.js';
import { pollAsync } from '../utils/async-poll.js';
import { approvalUrlFor } from '../x402/dashboard-url.js';
import {
  PAYMENT_REPLAY_OUTCOME_UNKNOWN_CODE,
  PAYMENT_REPLAY_OUTCOME_UNKNOWN_MESSAGE,
  PaymentReplayOutcomeUnknownError,
  replayWithCardVerification,
  type CardVerification,
  type CardVerificationEvent,
  type PaymentReplayResult,
  SellerAuthenticationError,
  sellerRequest,
  type SellerRequestTransport,
} from './payment-fetch.js';
import { decodeChallengeRequest, type DecodedChallenge, summarizeChallenge } from './mpp-decode.js';
import { buildBodyAttachment } from './x402-pay.js';
import { orderMppCharges } from './payment-offer-order.js';
import {
  buildNoFilteredMatchMessage,
  type ChallengeFilters,
  filterChallenges,
  filterPayableChallenges,
  isTempoProof,
  hasAnyChallengeFilter,
  resolveAcceptPaymentProbeOptions,
  INVALID_402_CODE,
  isSuccessStatus,
  NO_FILTERED_MATCH_CODE,
  NO_INFLOW_MATCH_CODE,
  NO_INFLOW_MATCH_MESSAGE,
  UNEXPECTED_PROBE_STATUS_CODE,
} from './mpp-shared.js';
import type { ISubscriptionResource } from '../resources/interfaces.js';

interface MppPayResultBase {
  url: string;
  method: string;
}

export interface MppPayResultNoPayment extends MppPayResultBase {
  outcome: 'no-payment-required';
  status: number;
  contentType: string | undefined;
  bodySizeBytes: number;
  body?: string;
  bodyBase64?: string;
  outputSavedTo?: string;
}

/** Compact projection of the `Payment-Receipt` header on a settled response. */
export interface MppPaySettlement {
  reference?: string;
  status?: string;
  timestamp?: string;
  amount?: string;
  currency?: string;
  externalId?: string;
  subscriptionId?: string;
}

export interface MppPayResultSuccess extends MppPayResultBase {
  outcome: 'paid';
  transactionId: string;
  challengeId: string;
  intent: string;
  /** The base64url `MppCredential` sent as the `Authorization: Payment` value. */
  credential: string;
  responseStatus: number;
  responseContentType: string | undefined;
  bodySizeBytes: number;
  settled?: MppPaySettlement;
  body?: string;
  bodyBase64?: string;
  /** Absolute path the body bytes were written to when `outputFile` was set. */
  outputSavedTo?: string;
}

/**
 * Returned when the seller's reply to the resubmitted (`Authorization: Payment`-bearing) request is NOT 2xx — most
 * often the seller declining to honour the credential. Same metadata as {@link MppPayResultSuccess} minus the
 * `credential` (surfacing a rejected credential to the caller is not useful).
 */
export interface MppPayResultRejected extends MppPayResultBase {
  outcome: 'seller-rejected';
  transactionId: string;
  challengeId: string;
  responseStatus: number;
  responseContentType: string | undefined;
  bodySizeBytes: number;
  body?: string;
  bodyBase64?: string;
  outputSavedTo?: string;
}

/** The transaction state surfaced after `POST /v1/transactions/mpp`, before any inline poll/replay. */
export interface MppPayCreated {
  transactionId: string;
  state: MppTransactionResponse['state'];
  challenge: DecodedChallenge;
  approvalId?: string;
  approvalUrl?: string;
  retryAfterSeconds?: number;
  expires?: string;
}

export type MppPayPhase =
  | { kind: 'external-charge'; challenge: MppChallenge }
  | { kind: 'resuming' }
  | { kind: 'verification'; verification: CardVerification }
  | { kind: 'probing' }
  | { kind: 'no-payment'; probe: MppPayResultNoPayment }
  | { kind: 'decoded'; challenge: DecodedChallenge }
  | { kind: 'created'; created: MppPayCreated }
  | { kind: 'replaying'; created: MppPayCreated; credential: string }
  | { kind: 'success'; result: MppPayResultSuccess }
  | { kind: 'seller-rejected'; result: MppPayResultRejected }
  | { kind: 'no-payment-final'; result: MppPayResultNoPayment }
  | { kind: 'error'; code: string; message: string };

export type MppPayEvent =
  | CardVerificationEvent
  | { type: 'external-charge'; challenge: MppChallenge }
  | { type: 'replaying'; created: MppPayCreated; credential: string }
  | { type: 'decoded'; challenge: DecodedChallenge }
  | { type: 'created'; created: MppPayCreated }
  | { type: 'replayed'; result: MppPayResultSuccess }
  | { type: 'rejected'; result: MppPayResultRejected }
  | { type: 'short-circuited'; result: MppPayResultNoPayment }
  | { type: 'errored'; code: string; message: string };

export function reduceMppPay(state: MppPayPhase, event: MppPayEvent): MppPayPhase {
  switch (event.type) {
    case 'external-charge':
      return { kind: 'external-charge', challenge: event.challenge };
    case 'verification-completed':
      return { kind: 'resuming' };
    case 'verification-required':
      return { kind: 'verification', verification: event.verification };
    case 'replaying':
      return { kind: 'replaying', created: event.created, credential: event.credential };
    case 'decoded':
      return { kind: 'decoded', challenge: event.challenge };
    case 'created':
      return { kind: 'created', created: event.created };
    case 'replayed':
      return { kind: 'success', result: event.result };
    case 'rejected':
      return { kind: 'seller-rejected', result: event.result };
    case 'short-circuited':
      return { kind: 'no-payment-final', result: event.result };
    case 'errored':
      return { kind: 'error', code: event.code, message: event.message };
    default:
      return state;
  }
}

export interface MppPayPipelineDeps {
  client: MppClient;
  subscriptions?: ISubscriptionResource;
  subscriptionId?: string;
  apiBaseUrl: string;
  url: string;
  probeOptions: SellerProbeOptions;
  instrumentId?: string;
  merchantName?: string;
  merchantUrl?: string;
  merchantCountry?: string;
  /** Caller-supplied `--payment-method` filter — matches a challenge's `method`. Empty filtered set ⇒ NO_FILTERED_MATCH. */
  paymentMethodFilter?: string;
  /** Caller-supplied `--intent` filter — matches a challenge's `intent`. */
  intentFilter?: string;
  /** Caller-supplied `--currency` filter — matches the decoded request's `currency`. */
  currencyFilter?: string;
  /** Caller-supplied `--rail` filter — matches the decoded request's settlement `rail`. */
  railFilter?: string;
  /** Stable subscription option fingerprint or unambiguous prefix selected from inspect output. */
  optionIdFilter?: string;
  showBody: boolean;
  /** When set, body bytes are written here and the result carries `outputSavedTo` instead of inline `body`. */
  outputFile?: string;
  /** Poll cadence in seconds while awaiting a `pending → ready` transition. */
  interval: number;
  /** Hard cap on poll attempts. `0` means unlimited. */
  maxAttempts: number;
  /** Deadline in seconds. `0` stops after the first non-terminal poll response; negative values disable the deadline. */
  timeout: number;
  /**
   * Optional abort signal. When fired, the inline `pending → ready` poll stops promptly (aborting the sleep between
   * ticks) so callers can tear down without waiting out the poll deadline.
   */
  signal?: AbortSignal;
  /**
   * When `false`, the pipeline returns after emitting `created` for a `pending` transaction — no inline poll, no
   * replay. Use for the two-process agent pattern: hand the approval URL to the user, then resume via `mpp status`.
   * Defaults to `true`.
   */
  awaitPayment?: boolean;
  onApprovalTimeout?: (approvalId: string) => Promise<string>;
  sellerTransport?: SellerRequestTransport;
  externalCharge?: {
    method: string;
    checkAvailability: () => Promise<{ code: string; message: string } | undefined>;
    supports: (challenge: MppChallenge) => boolean;
  };
}

/**
 * Map a thrown error (network / API) into the agent-mode `{ code, message }` envelope. An MPP API rejection surfaces
 * the server's own code + human message (endpoint / status / request id stripped); anything else falls back to a
 * generic `PAYMENT_FAILED` with the raw message.
 */
export function mapMppError(err: unknown): { code: string; message: string } {
  return userFacingApiError(err, 'PAYMENT_FAILED');
}

/** Best-effort decode of the `Payment-Receipt` header on the settled response into a compact settlement summary. */
export function buildSettlement(headers: Headers): MppPaySettlement | undefined {
  const raw = readHeader(headers, HEADERS.PAYMENT_RECEIPT);
  if (raw === undefined) return undefined;
  let receipt: MppReceipt;
  try {
    receipt = decodeReceipt(raw);
  } catch {
    return undefined;
  }
  const settlement = receipt.settlement;
  if (settlement === undefined) return undefined;
  return {
    amount: settlement.amount,
    currency: settlement.currency,
    reference: receipt.reference,
    status: receipt.status,
    timestamp: receipt.timestamp,
    ...(receipt.externalId === undefined ? {} : { externalId: receipt.externalId }),
    ...(receipt.subscriptionId === undefined ? {} : { subscriptionId: receipt.subscriptionId }),
  };
}

/** Poll `getTransaction` to a terminal state. Returns the terminal response, or `undefined` on poll exhaustion. */
async function resolveTransaction(
  client: MppClient,
  transactionId: string,
  deps: Pick<MppPayPipelineDeps, 'interval' | 'maxAttempts' | 'timeout' | 'signal'>,
): Promise<{ response: MppTransactionResponse } | { timedOut: true; latest?: MppTransactionResponse }> {
  const generator = pollAsync<MppTransactionResponse>({
    fn: () => client.getTransaction(transactionId),
    isTerminal: (response) => response.state !== 'pending',
    isEqual: (a, b) => a.state === b.state,
    // A 0 interval reaches here only on the TTY path (the agent path gates inline polling on interval > 0); fall back
    // to a 5s cadence so the poll loop doesn't spin.
    interval: deps.interval > 0 ? deps.interval : 5,
    maxAttempts: deps.maxAttempts,
    timeout: deps.timeout,
    ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
  });
  for await (const outcome of generator) {
    if (!outcome.terminal) continue;
    if (outcome.reason !== undefined) return { timedOut: true, latest: outcome.value };
    return { response: outcome.value };
  }
  return { timedOut: true };
}

/**
 * Drives the full `mpp pay` pipeline: probe → parse `WWW-Authenticate: Payment` challenge(s) → select a supported
 * challenge → `POST /v1/transactions/mpp` → (poll `GET …/{id}/mpp` to `ready`) → resubmit with `Authorization: Payment
 * <credential>` → report. Emits an event per phase transition (and exactly one terminal event) via `emit`.
 */
export async function runMppPayPipeline(deps: MppPayPipelineDeps, emit: (event: MppPayEvent) => void): Promise<void> {
  try {
    const hasMerchant =
      deps.merchantName !== undefined || deps.merchantUrl !== undefined || deps.merchantCountry !== undefined;
    const paymentMethod = deps.paymentMethodFilter ?? (hasMerchant ? 'card' : undefined);
    if (
      (hasMerchant || paymentMethod === 'card') &&
      (paymentMethod !== 'card' ||
        deps.subscriptionId !== undefined ||
        deps.railFilter !== undefined ||
        (deps.intentFilter !== undefined && deps.intentFilter !== 'charge'))
    ) {
      emit({
        type: 'errored',
        code: 'INVALID_PAYMENT_OPTIONS',
        message: 'Merchant flags require a CARD charge. CARD does not use a settlement rail or subscription.',
      });
      return;
    }
    if (
      deps.instrumentId !== undefined &&
      (deps.subscriptionId !== undefined ||
        (deps.railFilter !== undefined && deps.railFilter !== 'instrument') ||
        (paymentMethod !== undefined && paymentMethod !== 'inflow' && paymentMethod !== 'card') ||
        (deps.intentFilter !== undefined && deps.intentFilter !== 'charge'))
    ) {
      emit({
        type: 'errored',
        code: 'INVALID_PAYMENT_OPTIONS',
        message: '--instrument-id requires a CARD charge or an inflow charge on the instrument rail.',
      });
      return;
    }
    const externalCharge = deps.externalCharge;
    const unavailable = await externalCharge?.checkAvailability();
    const probeOptions = resolveAcceptPaymentProbeOptions(
      deps.probeOptions,
      { paymentMethod, intent: deps.instrumentId !== undefined ? 'charge' : deps.intentFilter },
      unavailable === undefined ? externalCharge?.method : undefined,
    );
    const probe = await sellerRequest(deps.sellerTransport, { url: deps.url, ...probeOptions });
    if (probe.status !== 402) {
      if (!isSuccessStatus(probe.status)) {
        emit({
          type: 'errored',
          code: UNEXPECTED_PROBE_STATUS_CODE,
          message: `Seller returned status ${String(probe.status)} during probe; expected 2xx (no payment) or 402 (payment required).`,
        });
        return;
      }
      const attachment = await buildBodyAttachment(probe.bytes, deps.showBody, deps.outputFile);
      emit({
        type: 'short-circuited',
        result: {
          outcome: 'no-payment-required',
          url: deps.url,
          method: probeOptions.method,
          status: probe.status,
          contentType: probe.contentType,
          ...attachment,
        },
      });
      return;
    }

    const headerValues = readHeaderAll(probe.headers, HEADERS.WWW_AUTHENTICATE);
    if (headerValues.length === 0) {
      emit({
        type: 'errored',
        code: INVALID_402_CODE,
        message: 'Seller returned 402 but did not include a WWW-Authenticate: Payment header.',
      });
      return;
    }

    let challenges: MppChallenge[];
    try {
      challenges = parseChallengeHeaders(headerValues);
    } catch (err) {
      emit({ type: 'errored', code: 'DECODE_FAILED', message: err instanceof Error ? err.message : String(err) });
      return;
    }

    const filters: ChallengeFilters = {
      ...(paymentMethod !== undefined ? { paymentMethod } : {}),
      ...(deps.intentFilter !== undefined ? { intent: deps.intentFilter } : {}),
      ...(deps.currencyFilter !== undefined ? { currency: deps.currencyFilter } : {}),
      ...(deps.railFilter !== undefined ? { rail: deps.railFilter } : {}),
      ...(deps.instrumentId !== undefined ? { intent: 'charge' } : {}),
    };
    const supportedChallenges = filterPayableChallenges(challenges);
    const externalMatch =
      externalCharge === undefined
        ? undefined
        : filterChallenges(
            challenges.filter(({ method, intent }) => method === externalCharge.method && intent === 'charge'),
            filters,
          ).find(externalCharge.supports);
    if (externalMatch !== undefined && unavailable === undefined) supportedChallenges.push(externalMatch);
    if (supportedChallenges.length === 0) {
      emit({
        type: 'errored',
        ...(externalMatch !== undefined && unavailable !== undefined
          ? unavailable
          : {
              code: NO_INFLOW_MATCH_CODE,
              message:
                challenges.length > 0 && challenges.every(isTempoProof)
                  ? 'The seller requires a Tempo wallet ownership proof. An InFlow-managed wallet cannot prove individual ownership.'
                  : NO_INFLOW_MATCH_MESSAGE,
            }),
      });
      return;
    }
    const selected = filterChallenges(supportedChallenges, filters).filter(
      (challenge) =>
        deps.instrumentId === undefined ||
        challenge.method === 'card' ||
        (challenge.method === 'inflow' && summarizeChallenge(challenge).rail === 'instrument'),
    );
    if (hasAnyChallengeFilter(filters) && selected.length === 0) {
      emit({
        type: 'errored',
        ...(externalMatch !== undefined && unavailable !== undefined
          ? unavailable
          : { code: NO_FILTERED_MATCH_CODE, message: buildNoFilteredMatchMessage(supportedChallenges, filters) }),
      });
      return;
    }

    let resolvedChallenges = orderMppCharges(selected);
    if (deps.intentFilter === 'subscription') {
      const fingerprints = subscriptionOptionFingerprints(selected);
      const seen = new Set<string>();
      const options = selected
        .map((challenge, index) => ({ challenge, option: fingerprints[index] }))
        .filter(({ option }) => {
          if (option === undefined) return true;
          if (seen.has(option.fingerprint)) return false;
          seen.add(option.fingerprint);
          return true;
        });
      resolvedChallenges = options.map(({ challenge }) => challenge);
      const optionIdFilter = deps.optionIdFilter;
      if (optionIdFilter !== undefined) {
        resolvedChallenges = options
          .filter(({ option }) => option?.fingerprint.startsWith(optionIdFilter.toLowerCase()) === true)
          .map(({ challenge }) => challenge);
        if (resolvedChallenges.length === 0) {
          emit({
            type: 'errored',
            code: 'SUBSCRIPTION_OPTION_NOT_FOUND',
            message: `No subscription option matches ${deps.optionIdFilter}. Available: ${options.map(({ option }) => option?.optionId ?? '(unavailable)').join(', ')}.`,
          });
          return;
        }
      }
      if (resolvedChallenges.length !== 1 && deps.subscriptionId === undefined) {
        emit({
          type: 'errored',
          code: 'SUBSCRIPTION_OPTION_AMBIGUOUS',
          message: `Select one subscription option with --option-id. Available: ${options.map(({ option }) => option?.optionId ?? '(unavailable)').join(', ')}.`,
        });
        return;
      }
    }

    let challenge = resolvedChallenges[0] as MppChallenge;
    if (externalMatch !== undefined && challenge === externalMatch) {
      emit({ type: 'external-charge', challenge });
      return;
    }

    let options: InflowPaymentOptions | CardPaymentOptions =
      deps.instrumentId !== undefined ? { instrumentId: deps.instrumentId } : {};
    const expectedChallenge = encode(challenge);
    if (challenge.method === 'card') {
      const request = cardChargeRequestSchema.safeParse(decodeChallengeRequest(challenge));
      if (!request.success) {
        emit({
          type: 'errored',
          code: 'INVALID_CARD_CHALLENGE',
          message:
            'CARD requires a supported USD/Visa charge of at least 50 cents with a merchant name and public encryption key.',
        });
        return;
      }
      const merchant = {
        name: deps.merchantName ?? request.data.methodDetails.merchantName,
        url: deps.merchantUrl,
        countryCode: deps.merchantCountry,
      };
      const fields = [
        ['name', '--merchant-name', merchant.name],
        ['url', '--merchant-url', merchant.url],
        ['countryCode', '--merchant-country', merchant.countryCode],
      ] as const;
      const missing = fields.filter(([, , value]) => value === undefined || value.trim() === '');
      if (missing.length > 0) {
        emit({
          type: 'errored',
          code: 'CARD_MERCHANT_REQUIRED',
          message: `CARD requires ${missing.map(([field, flag]) => `merchant.${field} (${flag})`).join(', ')}. Supply the merchant's business details, not your billing details, and run the command again. No transaction was created.`,
        });
        return;
      }
      const parsed = cardPaymentOptionsSchema.safeParse({ ...options, merchant });
      if (!parsed.success) {
        emit({
          type: 'errored',
          code: 'INVALID_PAYMENT_OPTIONS',
          message:
            'CARD requires a merchant name of at most 200 characters, an absolute HTTP or HTTPS merchant URL, a two-letter merchant country code, and an optional instrument UUID.',
        });
        return;
      }
      options = parsed.data;
    }

    let created: MppTransactionResponse;
    let paymentTransactionId: string | undefined;
    try {
      if (deps.subscriptionId !== undefined) {
        if (deps.subscriptions === undefined) throw new Error('Subscription authorization resource is unavailable.');
        let authorization: Awaited<ReturnType<ISubscriptionResource['authorize']>> | undefined;
        let authorizationError: unknown;
        for (const candidate of resolvedChallenges) {
          try {
            authorization = await deps.subscriptions.authorize(deps.subscriptionId, candidate);
            challenge = candidate;
            break;
          } catch (err) {
            authorizationError = err;
          }
        }
        if (authorization === undefined) {
          throw authorizationError instanceof Error
            ? authorizationError
            : new Error('No challenge matches this subscription.');
        }
        created = {
          state: 'ready',
          transactionId: deps.subscriptionId,
          credential: authorization.credential,
          expires: authorization.expires,
        };
        const credential = decodeCredential(authorization.credential);
        const transactionId = credential.payload[CREDENTIAL_TRANSACTION_ID];
        if (typeof transactionId !== 'string' || transactionId.length === 0) {
          throw new Error('Subscription credential did not include a transaction id.');
        }
        paymentTransactionId = transactionId;
        emit({ type: 'decoded', challenge: summarizeChallenge(challenge) });
      } else {
        emit({ type: 'decoded', challenge: summarizeChallenge(challenge) });
        created = await deps.client.createTransaction({
          challenge,
          options,
          ...(probe.tapEvidenceId === undefined ? {} : { tapEvidenceId: probe.tapEvidenceId }),
        });
        paymentTransactionId = created.transactionId;
      }
    } catch (err) {
      const mapped = mapMppError(err);
      emit({ type: 'errored', code: mapped.code, message: mapped.message });
      return;
    }

    const createdFrame: MppPayCreated = {
      transactionId: created.transactionId ?? '',
      state: created.state,
      challenge: summarizeChallenge(challenge),
      ...(created.approvalId !== undefined ? { approvalId: created.approvalId } : {}),
      ...(created.approvalId !== undefined ? { approvalUrl: approvalUrlFor(deps.apiBaseUrl, created.approvalId) } : {}),
      ...(created.retryAfterSeconds !== undefined ? { retryAfterSeconds: created.retryAfterSeconds } : {}),
      ...(created.expires !== undefined ? { expires: created.expires } : {}),
    };
    emit({ type: 'created', created: createdFrame });

    let resolved = created;
    if (created.state === 'pending') {
      if (deps.awaitPayment === false) return;
      if (createdFrame.transactionId === '') {
        emit({
          type: 'errored',
          code: 'PAYMENT_FAILED',
          message: 'Pending transaction carried no transactionId to poll.',
        });
        return;
      }
      const outcome = await resolveTransaction(deps.client, createdFrame.transactionId, deps);
      if ('timedOut' in outcome) {
        emit({
          type: 'errored',
          code: 'POLLING_TIMEOUT',
          message:
            created.approvalId !== undefined && deps.onApprovalTimeout !== undefined
              ? await deps.onApprovalTimeout(created.approvalId)
              : 'Polling timed out before the transaction reached a ready state.',
        });
        return;
      }
      resolved = outcome.response;
    }

    if (resolved.state === 'failed') {
      const detail = resolved.problem?.detail ?? resolved.problem?.title ?? 'MPP transaction failed.';
      emit({
        type: 'errored',
        code: 'PAYMENT_FAILED',
        message:
          challenge.method === 'card' && createdFrame.transactionId !== ''
            ? `Transaction ${createdFrame.transactionId}: ${detail}`
            : detail,
      });
      return;
    }
    if (resolved.state === 'expired') {
      emit({ type: 'errored', code: 'PAYMENT_EXPIRED', message: 'MPP transaction expired before it was ready.' });
      return;
    }
    if (resolved.state !== 'ready' || resolved.credential === undefined) {
      emit({
        type: 'errored',
        code: 'PAYMENT_FAILED',
        message: 'Transaction reached a ready state without a credential.',
      });
      return;
    }

    const credential = resolved.credential;
    if (challenge.method === 'card') {
      let valid = false;
      try {
        const decoded = decodeCredential(credential);
        valid =
          encode(decoded.challenge) === expectedChallenge &&
          cardCredentialPayloadSchema.safeParse(decoded.payload).success;
      } catch {
        // Decode failures must not expose the credential in an error message.
      }
      if (!valid) {
        emit({
          type: 'errored',
          code: 'INVALID_CARD_CREDENTIAL',
          message: `The CARD credential is invalid or does not match the requested challenge. No credential was sent to the seller. Contact InFlow support with transaction ${createdFrame.transactionId}; do not start another payment.`,
        });
        return;
      }
    }
    emit({ type: 'replaying', created: createdFrame, credential });
    let replay: PaymentReplayResult | undefined;
    try {
      for await (const event of replayWithCardVerification(
        {
          url: deps.url,
          method: probeOptions.method,
          headers: probeOptions.headers,
          ...(probeOptions.data !== undefined ? { data: probeOptions.data } : {}),
          paymentHeaderName: challenge.header ?? HEADERS.AUTHORIZATION,
          paymentHeaderValue: `${SCHEME_PAYMENT} ${credential}`,
          showBody: deps.showBody,
          ...(deps.outputFile !== undefined ? { outputFile: deps.outputFile } : {}),
          ...(deps.sellerTransport !== undefined ? { sellerTransport: deps.sellerTransport } : {}),
          ...(paymentTransactionId === undefined ? {} : { transactionId: paymentTransactionId }),
        },
        createdFrame.challenge.method === 'inflow' &&
          challenge.intent === 'charge' &&
          createdFrame.challenge.rail === 'instrument'
          ? {
              apiBaseUrl: deps.apiBaseUrl,
              getStatus: () =>
                deps.client.getPaymentStatus(createdFrame.transactionId, {
                  ...(deps.signal === undefined ? {} : { signal: deps.signal }),
                }),
              interval: deps.interval,
              maxAttempts: deps.maxAttempts,
              timeout: deps.timeout,
              ...(deps.signal === undefined ? {} : { signal: deps.signal }),
            }
          : undefined,
      )) {
        if (event.type === 'replay-response') replay = event.response;
        else emit(event);
      }
    } catch (err) {
      if (err instanceof SellerAuthenticationError) {
        emit({ type: 'errored', code: err.code, message: err.message });
        return;
      }
      if (err instanceof PaymentReplayOutcomeUnknownError) {
        emit({
          type: 'errored',
          code: PAYMENT_REPLAY_OUTCOME_UNKNOWN_CODE,
          message: PAYMENT_REPLAY_OUTCOME_UNKNOWN_MESSAGE,
        });
        return;
      }
      throw err;
    }
    if (replay === undefined) return;
    const {
      contentType: replayContentType,
      headers: replayHeaders,
      status: replayStatus,
      success: replaySucceeded,
      ...attachment
    } = replay;

    if (!replaySucceeded) {
      emit({
        type: 'rejected',
        result: {
          outcome: 'seller-rejected',
          url: deps.url,
          method: probeOptions.method,
          transactionId: createdFrame.transactionId,
          challengeId: challenge.id,
          responseStatus: replayStatus,
          responseContentType: replayContentType,
          ...attachment,
        },
      });
      return;
    }

    const settled = buildSettlement(replayHeaders);
    emit({
      type: 'replayed',
      result: {
        outcome: 'paid',
        url: deps.url,
        method: probeOptions.method,
        transactionId: createdFrame.transactionId,
        challengeId: challenge.id,
        intent: challenge.intent,
        credential,
        responseStatus: replayStatus,
        responseContentType: replayContentType,
        ...(settled !== undefined ? { settled } : {}),
        ...attachment,
      },
    });
  } catch (err) {
    if (err instanceof SellerAuthenticationError) {
      emit({
        type: 'errored',
        code: err.code,
        message: err.message,
      });
      return;
    }
    const mapped = mapMppError(err);
    emit({ type: 'errored', code: mapped.code, message: mapped.message });
  }
}
