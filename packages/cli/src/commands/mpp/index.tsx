import { chmodSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { cardVerificationFrame } from '../payment-verification.js';
import {
  type AuthStorage,
  type DecodedChallenge,
  type Inflow,
  type InflowEnvironment,
  type MppFetchEvent,
  type MppFetchRejected,
  type MppFetchSuccess,
  type MppPayCreated,
  type MppPayPipelineDeps,
  type MppPayResultNoPayment,
  type MppPayResultRejected,
  type MppPayResultSuccess,
  createTapFetch,
  parseHeaderFlags,
  pollAsync,
  runMppStatus,
  sanitizeDeep,
  type SellerProbeOptions,
  type SellerRequestTransport,
} from '@inflowpayai/inflow-core';
import {
  decodeCredential,
  INTENT_SUBSCRIPTION,
  type MppChallenge,
  type MppSupportedResponse,
  type MppTransactionResponse,
} from '@inflowpayai/mpp';
import { Cli } from 'incur';
import type React from 'react';
import { useEffect, useMemo } from 'react';
import { Text, useApp } from 'ink';
import { assertSessionGuard } from '../../utils/assert-session.js';
import { authenticatedApiError } from '../../utils/api-error.js';
import { mcpTool } from '../../mcp-metadata.js';
import { buildPaymentFetchContinuation } from '../../utils/payment-fetch-command.js';
import { renderInkUntilExit } from '../../utils/render-ink-until-exit.js';
import {
  type AepApprovalDisplay,
  createAepAwareSellerTransport,
  createAepAwareInspectProbe,
  createTapAepAwareSellerTransport,
} from '../aep/runtime.js';
import {
  ApprovalCancellationRequestError,
  cancelApproval,
  cancelApprovalAfterTimeout,
} from '../approval-cancellation.js';
import { PaymentFetchView, type PaymentFetchPhase } from '../payment-fetch.js';
import { useAuthenticationApprovalDisplay } from '../payment-authentication-approval.js';
import { CancelView } from './cancel.js';
import { DecodeView, decodeMppValue } from './decode.js';
import {
  buildChallengesFrame,
  buildBlockedFrame,
  buildNoPaymentFrame as buildInspectNoPaymentFrame,
  type MppInspectPhase,
  type MppInspectPipelineDeps,
  InspectView,
  runMppInspectPipeline,
} from './inspect.js';
import { MPP_PAYMENT_NOT_ACCEPTED_CODE, type MppPayPhase, PayView } from './pay.js';
import {
  cancelArgs,
  decodeArgs,
  fetchArgs,
  fetchOptions,
  inspectArgs,
  inspectOptions,
  payArgs,
  payOptions,
  statusArgs,
  statusOptions,
  subscribeArgs,
  subscribeOptions,
} from './schema.js';
import { MppStatusView } from './status.js';
import { SupportedView } from './supported.js';
import { LinkCliError } from './link-cli.js';
import { LinkPayments, supportsLinkCharge } from './link-payment.js';

type MppStorage = AuthStorage;

type ErrorOptions = {
  code: string;
  message: string;
  retryable?: boolean;
  exitCode?: number;
};

interface PayContext {
  agent: boolean;
  formatExplicit: boolean;
  args: { url: string; subscriptionId?: string };
  options: {
    paymentMethod?: string | undefined;
    intent?: string | undefined;
    currency?: string | undefined;
    rail?: string | undefined;
    method: string;
    data?: string | undefined;
    header: string[];
    interval: number;
    maxAttempts: number;
    timeout: number;
    instrumentId?: string | undefined;
    merchantName?: string | undefined;
    merchantUrl?: string | undefined;
    merchantCountry?: string | undefined;
    showBody: boolean;
    outputFile?: string | undefined;
    credentialFile?: string | undefined;
    optionId?: string | undefined;
  };
  error: (err: ErrorOptions) => never;
}

interface StatusCommandContext {
  agent: boolean;
  formatExplicit: boolean;
  args: { transactionId: string };
  options: {
    interval: number;
    maxAttempts: number;
    timeout: number;
    credentialFile?: string | undefined;
  };
  error: (err: ErrorOptions) => never;
}

interface FetchCommandContext {
  agent: boolean;
  formatExplicit: boolean;
  args: { transactionId: string; resourceUrl: string };
  options: {
    method: string;
    data?: string | undefined;
    header: string[];
    interval: number;
    maxAttempts: number;
    timeout: number;
    showBody: boolean;
    outputFile?: string | undefined;
  };
  error: (err: ErrorOptions) => never;
}

interface CancelCommandContext {
  agent: boolean;
  formatExplicit: boolean;
  args: { approvalId: string };
  error: (err: ErrorOptions) => never;
}

interface DecodeCommandContext {
  agent: boolean;
  formatExplicit: boolean;
  args: { value: string };
  error: (err: ErrorOptions) => never;
}

interface SupportedCommandContext {
  agent: boolean;
  formatExplicit: boolean;
  error: (err: ErrorOptions) => never;
}

interface InspectCommandContext {
  agent: boolean;
  formatExplicit: boolean;
  args: { url: string };
  options: {
    paymentMethod?: string | undefined;
    intent?: string | undefined;
    currency?: string | undefined;
    rail?: string | undefined;
    method: string;
    data?: string | undefined;
    header: string[];
  };
  error: (err: ErrorOptions) => never;
}

const POST_CREATE_INSTRUCTION =
  'Present the approval_url to the user and ask them to approve in the InFlow mobile app or dashboard. Then call `mpp fetch <transaction_id> <resource_url> --interval 5 --max-attempts 60` to poll until ready and fetch the seller resource.';

const POLLING_INSTRUCTION =
  'Approval polling is happening inline. The yield stream emits each state change; the final frame includes the result once the transaction is ready and replayed.';

function invalidHeaderError(err: unknown): ErrorOptions {
  return {
    code: 'INVALID_HEADER',
    message: err instanceof Error ? err.message : String(err),
  };
}

function decorateCredentialField(
  frame: Record<string, unknown>,
  credential: string,
  credentialFile: string | undefined,
): void {
  if (credentialFile !== undefined && credentialFile.length > 0) {
    const absolute = resolvePath(credentialFile);
    writeFileSync(absolute, Buffer.from(credential, 'utf-8'), { mode: 0o600 });
    // Enforce 0o600 on overwrite — writeFileSync only sets mode on file creation.
    chmodSync(absolute, 0o600);
    frame['credential_saved_to'] = absolute;
    return;
  }
  try {
    if (decodeCredential(credential).challenge.method === 'card') {
      frame['credential'] = '<redacted>';
      return;
    }
  } catch {
    // Other payment methods can return opaque credentials.
  }
  frame['credential'] = credential;
}

function probeOptionsFrom(c: PayContext | InspectCommandContext): SellerProbeOptions {
  return {
    method: c.options.method,
    headers: parseHeaderFlags(c.options.header),
    ...(c.options.data !== undefined ? { data: c.options.data } : {}),
  };
}

function fetchProbeOptionsFrom(c: FetchCommandContext): SellerProbeOptions {
  return {
    method: c.options.method,
    headers: parseHeaderFlags(c.options.header),
    ...(c.options.data !== undefined ? { data: c.options.data } : {}),
  };
}

function createSellerTransport(
  c: PayContext | FetchCommandContext,
  inflow: Inflow,
  authStorage: AuthStorage,
  approvalDisplay?: AepApprovalDisplay,
): SellerRequestTransport {
  return createTapAepAwareSellerTransport({
    ...(approvalDisplay === undefined ? {} : { approvalDisplay }),
    authStorage,
    context: c,
    inflow,
    inspectionOperation: 'mpp.inspect',
    paymentOperation: 'mpp.payment',
    timeout: c.options.timeout,
    ...(c.options.interval > 0 ? { interval: c.options.interval } : {}),
  });
}

function linkTransport(c: PayContext | FetchCommandContext, inflow: Inflow, authStorage: AuthStorage) {
  // Link payments have no InFlow transaction to attribute to TAP.
  return createAepAwareSellerTransport({
    authStorage,
    context: c,
    inflow,
    timeout: c.options.timeout,
    maxRedirects: 0,
    fetch: (input, init) => globalThis.fetch(input, { ...init, redirect: 'manual' }),
  });
}

function LinkResultView({ result }: { result: object }) {
  const { exit } = useApp();
  useEffect(() => exit(), [exit]);
  return <Text>{JSON.stringify(result, null, 2)}</Text>;
}

async function* linkFrames(
  c: { agent: boolean; formatExplicit: boolean; error(err: ErrorOptions): never },
  frames: AsyncIterable<object>,
) {
  try {
    for await (const frame of frames) {
      const result = sanitizeDeep(frame);
      if (c.agent || c.formatExplicit) yield result;
      else await renderInkUntilExit(<LinkResultView result={result} />);
    }
  } catch (error) {
    if (error instanceof LinkCliError) {
      return c.error({
        code: error.code,
        message: error.message,
        ...(error.code === 'POLLING_TIMEOUT' ? { retryable: true } : {}),
      });
    }
    return c.error({
      code: 'LINK_PAYMENT_FAILED',
      message: 'The Link payment did not complete. Check the existing request before retrying.',
    });
  }
}

async function* continueLink(
  link: LinkPayments,
  id: string,
  options: { interval: number; maxAttempts: number; timeout: number },
  fetch?: () => Promise<object>,
) {
  for await (const tick of pollAsync({
    ...options,
    fn: () => link.status(id),
    isTerminal: (frame) => frame.state !== 'pending' || 'outcome' in frame,
    isEqual: (previous, current) => previous.state === current.state,
  })) {
    if (tick.value.state === 'ready' && fetch !== undefined) {
      yield await fetch();
      return;
    }
    yield tick.value;
    if (tick.reason !== undefined) {
      throw new LinkCliError(
        'POLLING_TIMEOUT',
        `Link approval is still pending. Resume spend request ${id}; do not start another payment.`,
      );
    }
  }
}

function allowsLinkCharge(c: PayContext): boolean {
  const options = c.options;
  return (
    c.args.subscriptionId === undefined &&
    options.instrumentId === undefined &&
    options.credentialFile === undefined &&
    options.rail === undefined &&
    options.merchantName === undefined &&
    options.merchantUrl === undefined &&
    options.merchantCountry === undefined &&
    options.optionId === undefined &&
    (options.intent === undefined || options.intent === 'charge')
  );
}

async function* runLinkPay(
  c: PayContext,
  inflow: Inflow,
  authStorage: AuthStorage,
  link: LinkPayments,
  request: SellerProbeOptions,
  selected?: { challenge: MppChallenge; cardId: string },
) {
  const { options } = c;
  const { url } = c.args;
  const transport = linkTransport(c, inflow, authStorage);
  const frames = async function* () {
    const result = await link.pay(url, request, transport, selected);
    yield {
      ...result,
      ...(result.state === 'failed' || result.state === 'expired'
        ? {}
        : {
            _next: {
              status: { tool: 'mpp_status', input: { transactionId: result.spend_request_id } },
              fetch: {
                tool: 'mpp_fetch',
                input: { transactionId: result.spend_request_id },
                requires_original_request: true,
              },
              cancel: { tool: 'mpp_cancel', input: { approvalId: result.spend_request_id } },
            },
          }),
    };
    if (options.interval > 0 && (result.state === 'ready' || (result.state === 'pending' && !('outcome' in result)))) {
      yield* continueLink(link, result.spend_request_id, options, () =>
        link.fetch(result.spend_request_id, url, request, transport, options),
      );
    }
  };
  return yield* linkFrames(c, frames());
}

interface PayViewWithAuthenticationProps {
  apiBaseUrl: string;
  authStorage: AuthStorage;
  c: PayContext;
  client: MppPayPipelineDeps['client'];
  externalCharge: MppPayPipelineDeps['externalCharge'];
  inflow: Inflow;
  onCancel: (approvalId: string) => Promise<unknown> | void;
  onComplete: (phase: MppPayPhase) => void;
  probeOptions: SellerProbeOptions;
}

const PayViewWithAuthentication: React.FC<PayViewWithAuthenticationProps> = ({
  apiBaseUrl,
  authStorage,
  c,
  client,
  externalCharge,
  inflow,
  onCancel,
  onComplete,
  probeOptions,
}) => {
  const { approvalDisplay, authenticationApproval } = useAuthenticationApprovalDisplay();
  const sellerTransport = useMemo(
    () => createSellerTransport(c, inflow, authStorage, approvalDisplay),
    [approvalDisplay, authStorage, c, inflow],
  );
  const deps = useMemo<MppPayPipelineDeps>(
    () => ({
      ...buildPayPipelineInput(c, probeOptions, inflow),
      client,
      apiBaseUrl,
      awaitPayment: true,
      sellerTransport,
      subscriptions: inflow.subscriptions,
      ...(externalCharge === undefined ? {} : { externalCharge }),
    }),
    [apiBaseUrl, c, client, externalCharge, inflow, probeOptions, sellerTransport],
  );
  return (
    <PayView
      url={c.args.url}
      method={c.options.method}
      deps={deps}
      authenticationApproval={authenticationApproval}
      onComplete={onComplete}
      onCancel={onCancel}
    />
  );
};

interface FetchViewWithAuthenticationProps {
  authStorage: AuthStorage;
  c: FetchCommandContext;
  events: (
    sellerTransport: ReturnType<typeof createSellerTransport>,
    signal: AbortSignal,
  ) => AsyncIterable<MppFetchEvent>;
  inflow: Inflow;
  onComplete: (phase: PaymentFetchPhase) => void;
  paymentHeader: string;
  protocol: 'MPP';
}

const FetchViewWithAuthentication: React.FC<FetchViewWithAuthenticationProps> = ({
  authStorage,
  c,
  events,
  inflow,
  onComplete,
  paymentHeader,
  protocol,
}) => {
  const { approvalDisplay, authenticationApproval } = useAuthenticationApprovalDisplay();
  const sellerTransport = useMemo(
    () => createSellerTransport(c, inflow, authStorage, approvalDisplay),
    [approvalDisplay, authStorage, c, inflow],
  );
  const iterable = useMemo(() => (signal: AbortSignal) => events(sellerTransport, signal), [events, sellerTransport]);
  return (
    <PaymentFetchView
      protocol={protocol}
      transactionId={c.args.transactionId}
      url={c.args.resourceUrl}
      method={c.options.method}
      paymentHeader={paymentHeader}
      events={iterable}
      authenticationApproval={authenticationApproval}
      onComplete={onComplete}
    />
  );
};

function buildPayPipelineInput(
  c: PayContext,
  probeOptions: SellerProbeOptions,
  inflow: Inflow,
): Omit<MppPayPipelineDeps, 'client' | 'apiBaseUrl'> {
  return {
    probeOptions,
    url: c.args.url,
    showBody: c.options.showBody,
    interval: c.options.interval,
    maxAttempts: c.options.maxAttempts,
    timeout: c.options.timeout,
    onApprovalTimeout: (approvalId) => cancelApprovalAfterTimeout(inflow, approvalId),
    ...(c.options.instrumentId !== undefined ? { instrumentId: c.options.instrumentId } : {}),
    ...(c.options.merchantName !== undefined ? { merchantName: c.options.merchantName } : {}),
    ...(c.options.merchantUrl !== undefined ? { merchantUrl: c.options.merchantUrl } : {}),
    ...(c.options.merchantCountry !== undefined ? { merchantCountry: c.options.merchantCountry } : {}),
    ...(c.options.paymentMethod !== undefined ? { paymentMethodFilter: c.options.paymentMethod } : {}),
    ...(c.options.intent !== undefined ? { intentFilter: c.options.intent } : {}),
    ...(c.options.currency !== undefined ? { currencyFilter: c.options.currency } : {}),
    ...(c.options.rail !== undefined ? { railFilter: c.options.rail } : {}),
    ...(c.options.optionId !== undefined ? { optionIdFilter: c.options.optionId } : {}),
    ...(c.options.outputFile !== undefined ? { outputFile: c.options.outputFile } : {}),
    ...(c.args.subscriptionId !== undefined ? { subscriptionId: c.args.subscriptionId } : {}),
  };
}

function attachBodyFields(
  frame: Record<string, unknown>,
  result: Pick<MppPayResultNoPayment, 'bodySizeBytes' | 'body' | 'bodyBase64' | 'outputSavedTo'>,
): void {
  frame['body_size_bytes'] = result.bodySizeBytes;
  if (result.body !== undefined) frame['body'] = result.body;
  if (result.bodyBase64 !== undefined) frame['body_base64'] = result.bodyBase64;
  if (result.outputSavedTo !== undefined) frame['output_saved_to'] = result.outputSavedTo;
}

function challengeFields(challenge: DecodedChallenge): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: challenge.id,
    method: challenge.method,
    intent: challenge.intent,
  };
  if (challenge.amount !== undefined) out['amount'] = challenge.amount;
  if (challenge.currency !== undefined) out['currency'] = challenge.currency;
  if (challenge.rail !== undefined) out['rail'] = challenge.rail;
  if (challenge.periodCount !== undefined) out['period_count'] = challenge.periodCount;
  if (challenge.periodUnit !== undefined) out['period_unit'] = challenge.periodUnit;
  if (challenge.subscriptionExpires !== undefined) out['subscription_expires'] = challenge.subscriptionExpires;
  if (challenge.externalId !== undefined) out['external_id'] = challenge.externalId;
  if (challenge.optionId !== undefined) out['option_id'] = challenge.optionId;
  if (challenge.optionFingerprint !== undefined) out['option_fingerprint'] = challenge.optionFingerprint;
  return out;
}

function noPaymentFrameFromResult(result: MppPayResultNoPayment): Record<string, unknown> {
  const frame: Record<string, unknown> = { outcome: 'no-payment-required', status: result.status };
  if (result.contentType !== undefined) frame['content_type'] = result.contentType;
  attachBodyFields(frame, result);
  return frame;
}

function createdFrameFromEvent(created: MppPayCreated, c: PayContext): Record<string, unknown> {
  const pending = created.state === 'pending';
  const frame: Record<string, unknown> = {
    transaction_id: created.transactionId,
    state: created.state,
    challenge: challengeFields(created.challenge),
    instruction: c.options.interval > 0 ? POLLING_INSTRUCTION : POST_CREATE_INSTRUCTION,
  };
  if (created.approvalId !== undefined) frame['approval_id'] = created.approvalId;
  if (created.approvalUrl !== undefined) frame['approval_url'] = created.approvalUrl;
  if (created.retryAfterSeconds !== undefined) frame['retry_after_seconds'] = created.retryAfterSeconds;
  if (created.expires !== undefined) frame['expires'] = created.expires;
  if (pending && c.options.interval <= 0) {
    frame['_next'] = buildPaymentFetchContinuation({
      protocol: 'mpp',
      transactionId: created.transactionId,
      resourceUrl: c.args.url,
      ...c.options,
      interval: 5,
    });
  }
  return frame;
}

function paidFrameFromResult(result: MppPayResultSuccess, credentialFile: string | undefined): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    outcome: 'paid',
    transaction_id: result.transactionId,
    challenge_id: result.challengeId,
    intent: result.intent,
    response_status: result.responseStatus,
  };
  decorateCredentialField(frame, result.credential, credentialFile);
  if (result.responseContentType !== undefined) frame['response_content_type'] = result.responseContentType;
  if (result.settled !== undefined) frame['settled'] = result.settled;
  attachBodyFields(frame, result);
  return frame;
}

function rejectedFrameFromResult(result: MppPayResultRejected): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    outcome: 'seller-rejected',
    transaction_id: result.transactionId,
    challenge_id: result.challengeId,
    response_status: result.responseStatus,
  };
  if (result.responseContentType !== undefined) frame['response_content_type'] = result.responseContentType;
  attachBodyFields(frame, result);
  return frame;
}

function fetchFrameFromResult(result: MppFetchSuccess | MppFetchRejected): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    protocol: result.protocol,
    outcome: result.outcome,
    transaction_id: result.transactionId,
    requested_url: result.url,
    method: result.method,
    response_status: result.responseStatus,
  };
  if (result.responseContentType !== undefined) frame['response_content_type'] = result.responseContentType;
  if (result.outcome === 'paid' && result.settled !== undefined) frame['settled'] = result.settled;
  attachBodyFields(frame, result);
  return frame;
}

export function toStatusFrame(response: MppTransactionResponse, credentialFile?: string): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    transaction_id: response.transactionId ?? '',
    state: response.state,
  };
  if (response.state === 'ready' && response.credential !== undefined) {
    decorateCredentialField(frame, response.credential, credentialFile);
    if (response.expires !== undefined) frame['expires'] = response.expires;
  }
  if (response.state === 'pending') {
    if (response.approvalId !== undefined) frame['approval_id'] = response.approvalId;
    if (response.retryAfterSeconds !== undefined) frame['retry_after_seconds'] = response.retryAfterSeconds;
  }
  if (response.problem !== undefined) frame['problem'] = response.problem;
  return frame;
}

export async function* runPayCommand(
  c: PayContext,
  inflow: Inflow,
  authStorage: MppStorage,
  apiBaseUrl: string,
  link?: LinkPayments,
): AsyncGenerator<unknown, unknown> {
  assertSessionGuard(c, authStorage, inflow);

  let probeOptions: SellerProbeOptions;
  try {
    probeOptions = probeOptionsFrom(c);
  } catch (err) {
    return c.error(invalidHeaderError(err));
  }
  let cardId: string | undefined;
  const externalCharge: MppPayPipelineDeps['externalCharge'] =
    link !== undefined && c.options.paymentMethod === undefined && allowsLinkCharge(c)
      ? {
          method: 'stripe',
          checkAvailability: async () => {
            try {
              cardId = await link.readyCard();
              return undefined;
            } catch (error) {
              if (error instanceof LinkCliError) return { code: error.code, message: error.message };
              throw error;
            }
          },
          supports: (challenge) => link.supportsCharge(challenge, c.args.url, probeOptions),
        }
      : undefined;
  const executeLink = (challenge: MppChallenge) => {
    if (link === undefined || cardId === undefined) throw new Error('Stripe Link is not ready.');
    return runLinkPay(c, inflow, authStorage, link, probeOptions, { challenge, cardId });
  };

  if (!c.agent && !c.formatExplicit) {
    const client = await inflow.mpp.client();
    const captured: { finalPhase: MppPayPhase | null } = { finalPhase: null };
    await renderInkUntilExit(
      <PayViewWithAuthentication
        apiBaseUrl={apiBaseUrl}
        authStorage={authStorage}
        c={c}
        client={client}
        externalCharge={externalCharge}
        inflow={inflow}
        probeOptions={probeOptions}
        onComplete={(phase) => {
          captured.finalPhase = phase;
        }}
        onCancel={(approvalId) => cancelApproval(inflow, approvalId)}
      />,
    );
    if (captured.finalPhase !== null) {
      const phase = captured.finalPhase;
      if (phase.kind === 'external-charge') return yield* executeLink(phase.challenge);
      if (phase.kind === 'seller-rejected') {
        return c.error({
          code: MPP_PAYMENT_NOT_ACCEPTED_CODE,
          message: `Seller rejected the credential with status ${String(phase.result.responseStatus)}. The transaction was ready but the seller did not honour the payment.`,
        });
      }
      if (phase.kind === 'error') {
        return c.error({ code: phase.code, message: phase.message });
      }
    }
    return;
  }

  const sellerTransport = createSellerTransport(c, inflow, authStorage);
  const run = inflow.mpp.pay({
    ...buildPayPipelineInput(c, probeOptions, inflow),
    awaitPayment: c.options.interval > 0,
    sellerTransport,
    ...(externalCharge === undefined ? {} : { externalCharge }),
  });

  for await (const event of run.events) {
    if (event.type === 'external-charge') return yield* executeLink(event.challenge);
    if (event.type === 'verification-required') {
      yield sanitizeDeep(cardVerificationFrame('mpp', event.verification, c.options));
      continue;
    }
    if (event.type === 'short-circuited') {
      yield sanitizeDeep(noPaymentFrameFromResult(event.result));
      return;
    }
    if (event.type === 'created') {
      yield sanitizeDeep(createdFrameFromEvent(event.created, c));
      continue;
    }
    if (event.type === 'replayed') {
      const frame = paidFrameFromResult(event.result, c.options.credentialFile);
      yield sanitizeDeep(frame);
      return;
    }
    if (event.type === 'rejected') {
      yield sanitizeDeep(rejectedFrameFromResult(event.result));
      return c.error({
        code: MPP_PAYMENT_NOT_ACCEPTED_CODE,
        message: `Seller rejected the credential with status ${String(event.result.responseStatus)}. The transaction was ready but the seller did not honour the payment; see the previous frame for details.`,
      });
    }
    if (event.type === 'errored') {
      return c.error({ code: event.code, message: event.message });
    }
    // 'decoded' is an intermediate phase signal; agent mode doesn't surface it.
  }
}

type SubscribeContext = Omit<PayContext, 'options'> & {
  options: Omit<PayContext['options'], 'intent'>;
};

async function* runSubscribeCommand(
  c: SubscribeContext,
  inflow: Inflow,
  authStorage: MppStorage,
  apiBaseUrl: string,
): AsyncGenerator<unknown, unknown> {
  const payContext: PayContext = {
    agent: c.agent,
    formatExplicit: c.formatExplicit,
    args: c.args,
    options: { ...c.options, intent: INTENT_SUBSCRIPTION },
    error: (err) => c.error(err),
  };
  return yield* runPayCommand(payContext, inflow, authStorage, apiBaseUrl);
}

export async function* runFetchCommand(
  c: FetchCommandContext,
  inflow: Inflow,
  authStorage: MppStorage,
): AsyncGenerator<unknown, unknown> {
  assertSessionGuard(c, authStorage, inflow);

  let probeOptions: SellerProbeOptions;
  try {
    probeOptions = fetchProbeOptionsFrom(c);
  } catch (err) {
    return c.error(invalidHeaderError(err));
  }

  if (!c.agent && !c.formatExplicit) {
    const captured: { finalPhase: PaymentFetchPhase | null } = { finalPhase: null };
    await renderInkUntilExit(
      <FetchViewWithAuthentication
        authStorage={authStorage}
        c={c}
        inflow={inflow}
        protocol="MPP"
        paymentHeader="Authorization: Payment"
        events={(sellerTransport, signal) =>
          inflow.mpp.fetch({
            transactionId: c.args.transactionId,
            url: c.args.resourceUrl,
            probeOptions,
            interval: c.options.interval > 0 ? c.options.interval : 5,
            maxAttempts: c.options.maxAttempts,
            timeout: c.options.timeout,
            showBody: c.options.showBody,
            sellerTransport,
            signal,
            ...(c.options.outputFile !== undefined ? { outputFile: c.options.outputFile } : {}),
          }).events
        }
        onComplete={(phase) => {
          captured.finalPhase = phase;
        }}
      />,
    );
    if (captured.finalPhase !== null) {
      const phase = captured.finalPhase;
      if (phase.kind === 'rejected') {
        return c.error({
          code: MPP_PAYMENT_NOT_ACCEPTED_CODE,
          message: `Seller rejected the credential with status ${String(phase.result.responseStatus)}. The seller did not honour the payment.`,
        });
      }
      if (phase.kind === 'error') {
        return c.error({
          code: phase.code,
          message: phase.message,
          ...(phase.retryable !== undefined ? { retryable: phase.retryable } : {}),
        });
      }
    }
    return;
  }

  const sellerTransport = createSellerTransport(c, inflow, authStorage);
  const run = inflow.mpp.fetch({
    transactionId: c.args.transactionId,
    url: c.args.resourceUrl,
    probeOptions,
    interval: c.options.interval,
    maxAttempts: c.options.maxAttempts,
    timeout: c.options.timeout,
    showBody: c.options.showBody,
    sellerTransport,
    ...(c.options.outputFile !== undefined ? { outputFile: c.options.outputFile } : {}),
  });

  for await (const event of run.events) {
    if (event.type === 'verification-required') {
      yield sanitizeDeep(cardVerificationFrame('mpp', event.verification, c.options));
      continue;
    }
    if (event.type === 'replayed') {
      yield sanitizeDeep(fetchFrameFromResult(event.result));
      return;
    }
    if (event.type === 'rejected') {
      yield sanitizeDeep(fetchFrameFromResult(event.result));
      return c.error({
        code: MPP_PAYMENT_NOT_ACCEPTED_CODE,
        message: `Seller rejected the credential with status ${String(event.result.responseStatus)}. The seller did not honour the payment; see the previous frame for details.`,
      });
    }
    if (event.type === 'errored') {
      return c.error({
        code: event.code,
        message: event.message,
        ...(event.retryable !== undefined ? { retryable: event.retryable } : {}),
      });
    }
  }
}

async function* runStatusCommand(
  c: StatusCommandContext,
  inflow: Inflow,
  authStorage: AuthStorage,
): AsyncGenerator<unknown, unknown> {
  assertSessionGuard(c, authStorage, inflow);

  try {
    if (!c.agent && !c.formatExplicit) {
      const client = await inflow.mpp.client();
      await renderInkUntilExit(
        <MppStatusView
          transactionId={c.args.transactionId}
          fetchOnce={() => client.getTransaction(c.args.transactionId)}
          interval={c.options.interval}
          maxAttempts={c.options.maxAttempts}
          timeout={c.options.timeout}
          onComplete={() => undefined}
        />,
      );
      return;
    }

    const client = await inflow.mpp.client();
    const fetchOnce = (): Promise<MppTransactionResponse> => client.getTransaction(c.args.transactionId);

    if (c.options.interval <= 0) {
      const snapshot = await fetchOnce();
      yield sanitizeDeep(toStatusFrame(snapshot, c.options.credentialFile));
      return;
    }

    // Reuse the shared `runMppStatus` poller so the agent path and the TTY view classify terminal states identically.
    // (Re-rolling `pollAsync` here previously diverged: it treated every non-`pending` state as terminal, whereas the
    // core flow only terminates on {ready, failed, expired} — so an unexpected state would exit 0 with no credential.)
    const run = runMppStatus({
      fetchOnce,
      interval: c.options.interval,
      maxAttempts: c.options.maxAttempts,
      timeout: c.options.timeout,
    });
    for await (const event of run.events) {
      if (event.type === 'snapshot') {
        yield sanitizeDeep(toStatusFrame(event.response, c.options.credentialFile));
        continue;
      }
      if (event.type === 'ready') {
        yield sanitizeDeep(toStatusFrame(event.response, c.options.credentialFile));
        return;
      }
      if (event.type === 'failed') {
        yield sanitizeDeep(toStatusFrame(event.response, c.options.credentialFile));
        return c.error({
          code: 'PAYMENT_FAILED',
          message: event.response.problem?.detail ?? event.response.problem?.title ?? 'MPP transaction failed.',
        });
      }
      if (event.type === 'expired') {
        yield sanitizeDeep(toStatusFrame(event.response, c.options.credentialFile));
        return c.error({ code: 'PAYMENT_EXPIRED', message: 'MPP transaction expired before it was ready.' });
      }
      if (event.type === 'timedOut') {
        if (event.response !== undefined) {
          yield sanitizeDeep(toStatusFrame(event.response, c.options.credentialFile));
        }
        return c.error({
          code: 'POLLING_TIMEOUT',
          message: 'Polling timed out before the transaction reached a ready state.',
          retryable: true,
        });
      }
      return c.error({ code: 'PAYMENT_FAILED', message: event.message });
    }
  } catch (error) {
    const mapped = authenticatedApiError(error);
    if (mapped !== undefined) return c.error(mapped);
    throw error;
  }
}

async function runCancelCommand(
  c: CancelCommandContext,
  inflow: Inflow,
  authStorage: AuthStorage,
): Promise<{ approval_id: string; cancelled: true; note: string }> {
  assertSessionGuard(c, authStorage, inflow);

  try {
    if (!c.agent && !c.formatExplicit) {
      const result = { cancelled: false };
      await renderInkUntilExit(
        <CancelView
          approvalId={c.args.approvalId}
          cancel={() => cancelApproval(inflow, c.args.approvalId)}
          onComplete={(cancelled) => {
            result.cancelled = cancelled;
          }}
        />,
      );
      if (!result.cancelled)
        return c.error({ code: 'APPROVAL_CANCEL_FAILED', message: 'Approval cancellation could not be confirmed.' });
      return { approval_id: c.args.approvalId, cancelled: true, note: 'Cancellation confirmed by InFlow.' };
    }

    await cancelApproval(inflow, c.args.approvalId);
    return { approval_id: c.args.approvalId, cancelled: true, note: 'Cancellation confirmed by InFlow.' };
  } catch (error) {
    const mapped = authenticatedApiError(error);
    if (mapped !== undefined) return c.error(mapped);
    if (error instanceof ApprovalCancellationRequestError)
      return c.error({ code: 'APPROVAL_CANCEL_FAILED', message: error.message });
    throw error;
  }
}

async function runDecodeCommand(c: DecodeCommandContext): Promise<Record<string, unknown> | undefined> {
  let result: ReturnType<typeof decodeMppValue>;
  try {
    result = decodeMppValue(c.args.value);
  } catch (err) {
    return c.error({ code: 'DECODE_FAILED', message: err instanceof Error ? err.message : String(err) });
  }

  if (!c.agent && !c.formatExplicit) {
    await renderInkUntilExit(<DecodeView result={result} />);
    return;
  }
  return sanitizeDeep(result as unknown as Record<string, unknown>);
}

async function runSupportedCommand(
  c: SupportedCommandContext,
  inflow: Inflow,
  authStorage: AuthStorage,
): Promise<MppSupportedResponse | undefined> {
  assertSessionGuard(c, authStorage, inflow);

  const load = async () => {
    const response = await inflow.mpp.supported();
    return {
      ...response,
      kinds: [
        ...response.kinds.filter(({ method }) => method !== 'stripe'),
        { method: 'stripe', intents: [{ intent: 'charge', rails: [] }], provider: 'link' },
      ],
    };
  };
  if (!c.agent && !c.formatExplicit) {
    await renderInkUntilExit(<SupportedView load={load} onComplete={() => undefined} />);
    return undefined;
  }
  try {
    const response = await load();
    return sanitizeDeep(response);
  } catch (error) {
    const mapped = authenticatedApiError(error);
    if (mapped !== undefined) return c.error(mapped);
    throw error;
  }
}

async function runInspectCommand(
  c: InspectCommandContext,
  inflow?: Inflow,
  authStorage?: AuthStorage,
): Promise<Record<string, unknown> | undefined> {
  let probeOptions: SellerProbeOptions;
  try {
    probeOptions = probeOptionsFrom(c);
  } catch (err) {
    return c.error(invalidHeaderError(err));
  }

  const deps: MppInspectPipelineDeps = {
    probeOptions,
    supportsAdditionalChallenge: (challenge) => supportsLinkCharge(challenge, c.args.url),
    ...(inflow === undefined || authStorage === undefined
      ? {}
      : {
          probe: createAepAwareInspectProbe({
            aepReadFetch: createTapFetch({
              capabilities: inflow.capabilities,
              operation: 'aep.inspect',
              tap: inflow.tap,
            }),
            authStorage,
            context: c,
            fetch: createTapFetch({
              capabilities: inflow.capabilities,
              operation: 'mpp.inspect',
              tap: inflow.tap,
            }),
            inflow,
            timeout: 30,
          }),
        }),
    url: c.args.url,
    ...(c.options.paymentMethod !== undefined ? { paymentMethodFilter: c.options.paymentMethod } : {}),
    ...(c.options.intent !== undefined ? { intentFilter: c.options.intent } : {}),
    ...(c.options.currency !== undefined ? { currencyFilter: c.options.currency } : {}),
    ...(c.options.rail !== undefined ? { railFilter: c.options.rail } : {}),
  };

  if (!c.agent && !c.formatExplicit) {
    const captured: { finalPhase: MppInspectPhase | null } = { finalPhase: null };
    await renderInkUntilExit(
      <InspectView
        url={c.args.url}
        method={c.options.method}
        deps={deps}
        onComplete={(phase) => {
          captured.finalPhase = phase;
        }}
      />,
    );
    if (captured.finalPhase !== null) {
      const phase = captured.finalPhase;
      if (phase.kind === 'error') {
        return c.error({ code: phase.code, message: phase.message });
      }
    }
    return undefined;
  }

  const captured: { finalEvent: { kind: string; payload: unknown } | null } = { finalEvent: null };
  await runMppInspectPipeline(deps, (event) => {
    if (event.type === 'errored') {
      captured.finalEvent = { kind: 'error', payload: event };
      return;
    }
    if (event.type === 'challenges') {
      captured.finalEvent = { kind: 'challenges', payload: event.result };
      return;
    }
    if (event.type === 'blocked') {
      captured.finalEvent = { kind: 'blocked', payload: event.result };
      return;
    }
    captured.finalEvent = { kind: 'no-payment', payload: event.result };
  });

  if (captured.finalEvent === null) {
    return c.error({ code: 'INSPECT_FAILED', message: 'Inspect pipeline produced no result.' });
  }
  const { kind, payload } = captured.finalEvent;
  if (kind === 'error') {
    const err = payload as { code: string; message: string };
    return c.error({ code: err.code, message: err.message });
  }
  if (kind === 'challenges') {
    return sanitizeDeep(buildChallengesFrame(payload as Parameters<typeof buildChallengesFrame>[0]));
  }
  if (kind === 'blocked') {
    return sanitizeDeep(buildBlockedFrame(payload as Parameters<typeof buildBlockedFrame>[0]));
  }
  return sanitizeDeep(buildInspectNoPaymentFrame(payload as Parameters<typeof buildInspectNoPaymentFrame>[0]));
}

export function createMppCli(
  inflow: Inflow,
  authStorage: MppStorage,
  apiBaseUrl: string,
  environment: InflowEnvironment,
  link = new LinkPayments(environment),
) {
  const cli = Cli.create('mpp', {
    description: 'Machine Payments Protocol payment commands',
  });

  cli.command('pay', {
    description: 'Pay an MPP-protected resource and return the seller response.',
    mcp: mcpTool('mpp_pay'),
    args: payArgs,
    options: payOptions,
    outputPolicy: 'agent-only' as const,
    async *run(c) {
      if (c.options.paymentMethod === 'stripe') {
        assertSessionGuard(c, authStorage, inflow);
        if (!allowsLinkCharge(c) || c.options.currency !== undefined) {
          return c.error({
            code: 'LINK_PAY_OPTIONS_INVALID',
            message:
              'Stripe Link requires a one-time charge and does not accept InFlow-specific payment filters or credential output.',
          });
        }
        let request: SellerProbeOptions;
        try {
          request = probeOptionsFrom(c);
        } catch (error) {
          return c.error(invalidHeaderError(error));
        }
        return yield* runLinkPay(c, inflow, authStorage, link, request);
      }
      return yield* runPayCommand(c, inflow, authStorage, apiBaseUrl, link);
    },
  });

  cli.command('subscribe', {
    description:
      'Subscribe to an MPP-protected resource. Review and approve the recurring terms, then settle the first period.',
    mcp: mcpTool('mpp_subscribe'),
    args: subscribeArgs,
    options: subscribeOptions,
    outputPolicy: 'agent-only' as const,
    async *run(c) {
      return yield* runSubscribeCommand(c, inflow, authStorage, apiBaseUrl);
    },
  });

  cli.command('status', {
    description: 'Check or poll an MPP transaction or Link spend request.',
    mcp: mcpTool('mpp_status'),
    args: statusArgs,
    options: statusOptions,
    outputPolicy: 'agent-only' as const,
    async *run(c) {
      if (c.args.transactionId.startsWith('lsrq_')) {
        if (c.options.credentialFile !== undefined) {
          return c.error({
            code: 'LINK_STATUS_OPTIONS_INVALID',
            message: 'Link status never exports credentials.',
          });
        }
        return yield* linkFrames(c, continueLink(link, c.args.transactionId, c.options));
      }
      return yield* runStatusCommand(c, inflow, authStorage);
    },
  });

  cli.command('fetch', {
    description: 'Fetch the seller resource using an MPP transaction or a Link spend request.',
    mcp: mcpTool('mpp_fetch'),
    args: fetchArgs,
    options: fetchOptions,
    outputPolicy: 'agent-only' as const,
    async *run(c) {
      if (c.args.transactionId.startsWith('lsrq_')) {
        assertSessionGuard(c, authStorage, inflow);
        const frames = async function* () {
          const probe = fetchProbeOptionsFrom(c);
          const transport = linkTransport(c, inflow, authStorage);
          const fetch = () => link.fetch(c.args.transactionId, c.args.resourceUrl, probe, transport, c.options);
          if (c.options.interval <= 0) yield await fetch();
          else yield* continueLink(link, c.args.transactionId, c.options, fetch);
        };
        return yield* linkFrames(c, frames());
      }
      return yield* runFetchCommand(c, inflow, authStorage);
    },
  });

  cli.command('cancel', {
    description: 'Cancel a pending MPP approval or Link spend request.',
    mcp: mcpTool('mpp_cancel'),
    args: cancelArgs,
    outputPolicy: 'agent-only' as const,
    run(c) {
      if (!c.args.approvalId.startsWith('lsrq_')) return runCancelCommand(c, inflow, authStorage);
      return linkFrames(
        c,
        (async function* () {
          yield await link.cancel(c.args.approvalId);
        })(),
      );
    },
  });

  cli.command('decode', {
    description: 'Decode a raw WWW-Authenticate: Payment header, or a base64url credential / receipt.',
    mcp: mcpTool('mpp_decode'),
    args: decodeArgs,
    outputPolicy: 'agent-only' as const,
    async run(c) {
      return runDecodeCommand(c);
    },
  });

  cli.command('supported', {
    description: 'List payment methods by intent, rail, and currency. Stripe is provided through Link.',
    mcp: mcpTool('mpp_supported'),
    outputPolicy: 'agent-only' as const,
    async run(c) {
      return runSupportedCommand(c, inflow, authStorage);
    },
  });

  cli.command('inspect', {
    description: "Show the seller's MPP challenge(s) for a URL. Sends a request; no payment.",
    mcp: mcpTool('mpp_inspect'),
    args: inspectArgs,
    options: inspectOptions,
    outputPolicy: 'agent-only' as const,
    async run(c) {
      return runInspectCommand(c, inflow, authStorage);
    },
  });

  return cli;
}

export const __testing = {
  runPayCommand,
  runSubscribeCommand,
  runFetchCommand,
  runStatusCommand,
  runCancelCommand,
  runDecodeCommand,
  runSupportedCommand,
  runInspectCommand,
  createdFrameFromEvent,
  fetchFrameFromResult,
  noPaymentFrameFromResult,
  paidFrameFromResult,
  rejectedFrameFromResult,
  toStatusFrame,
};
