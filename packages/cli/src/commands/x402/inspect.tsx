import {
  type InspectPhase,
  type InspectPipelineDeps,
  type InspectResultAccepts,
  type InspectResultNoPayment,
  type PaymentInspectionBlocked,
  NO_INFLOW_MATCH_CODE,
  reduceX402Inspect,
  runInspectPipeline,
} from '@inflowpayai/inflow-core';
import type { PaymentRequirements } from '@inflowpayai/x402';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import type React from 'react';
import { useEffect, useReducer } from 'react';
import { z } from 'zod';
import { useFlowExit } from '../../hooks/use-flow-exit.js';
import { Table, type TableColumn } from '../../utils/table.js';

export {
  type InspectPhase,
  type InspectPipelineDeps,
  type InspectResultAccepts,
  type InspectResultNoPayment,
  reduceX402Inspect,
  runInspectPipeline,
};

type InspectRow = PaymentRequirements;

function summarizeExtra(extra: Record<string, unknown> | undefined): string {
  if (extra === undefined) return '—';
  const keys = Object.keys(extra);
  if (keys.length === 0) return '—';
  return [...keys].sort((a, b) => a.localeCompare(b)).join(', ');
}

function formatTimeout(seconds: number): string {
  return `${String(seconds)}s`;
}

function formatAsset(asset: string): string {
  return asset === '' ? '—' : asset;
}

const COLUMNS: ReadonlyArray<TableColumn<InspectRow>> = [
  { header: 'Scheme', cell: (r) => (r.scheme === 'instrument' ? 'Linked card' : r.scheme) },
  { header: 'Network', cell: (r) => r.network },
  { header: 'Amount', cell: (r) => r.amount },
  { header: 'Asset', cell: (r) => formatAsset(r.asset) },
  { header: 'Pay To', cell: (r) => r.payTo },
  { header: 'Timeout', cell: (r) => formatTimeout(r.maxTimeoutSeconds) },
  { header: 'Extra', cell: (r) => summarizeExtra(r.extra) },
];

interface NoPaymentRow {
  field: string;
  value: string;
}

const amount = z.string().regex(/^[1-9]\d{0,19}$/);
const recipient = z.object({ amount, payTo: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/) });
const distributionSchema = recipient.extend({ splits: z.array(recipient).max(8) });

function distribution(offer: InspectRow, index: number) {
  if (offer.scheme !== 'exact' || typeof offer.network !== 'string' || !offer.network.startsWith('solana:'))
    return null;
  const splits: unknown = offer.extra?.['splits'];
  if (!Array.isArray(splits) || splits.length === 0) return null;
  const title = `Payment distribution · offer ${String(index + 1)} (base units)`;
  const invalid = (
    <Text key={index} color="yellow">
      {title}: invalid split details
    </Text>
  );
  const parsed = distributionSchema.safeParse({ amount: offer.amount, payTo: offer.payTo, splits });
  if (!parsed.success) return invalid;
  const { data } = parsed;
  const remainder = data.splits.reduce((balance, split) => balance - BigInt(split.amount), BigInt(data.amount));
  if (remainder <= 0n) return invalid;
  return (
    <Box key={index} marginTop={1} flexDirection="column">
      <Text bold>{title}</Text>
      <Table
        columns={[
          { header: 'Recipient', cell: (row) => row.payTo },
          { header: 'Amount', cell: (row) => row.amount },
        ]}
        rows={[
          { payTo: data.payTo, amount: String(remainder) },
          ...data.splits,
          { payTo: 'Total', amount: data.amount },
        ]}
      />
    </Box>
  );
}

const NO_PAYMENT_COLUMNS: ReadonlyArray<TableColumn<NoPaymentRow>> = [
  { header: 'Field', cell: (row) => row.field },
  { header: 'Value', cell: (row) => row.value },
];

export interface InspectViewProps {
  url: string;
  method: string;
  deps: InspectPipelineDeps;
  onComplete: (final: InspectPhase) => void;
}

export const InspectView: React.FC<InspectViewProps> = ({ url, method, deps, onComplete }) => {
  const initial: InspectPhase = { kind: 'probing' };
  const [phase, dispatch] = useReducer(reduceX402Inspect, initial);
  const { finish } = useFlowExit(onComplete);

  useEffect(() => {
    let cancelled = false;
    void runInspectPipeline(deps, (event) => {
      if (!cancelled) dispatch(event);
    });
    return () => {
      cancelled = true;
    };
  }, [deps]);

  useEffect(() => {
    if (phase.kind === 'accepts' || phase.kind === 'no-payment' || phase.kind === 'blocked' || phase.kind === 'error') {
      finish(phase);
    }
  }, [phase, finish]);

  if (phase.kind === 'probing') {
    return (
      <Box>
        <Text color="cyan">
          <Spinner type="dots" /> Probing {method} {url}...
        </Text>
      </Box>
    );
  }

  if (phase.kind === 'no-payment') {
    const { result } = phase;
    const rows: NoPaymentRow[] = [
      { field: 'Payment required', value: 'No' },
      { field: 'Status', value: String(result.status) },
    ];
    if (result.contentType !== undefined) rows.push({ field: 'Content type', value: result.contentType });
    rows.push({ field: 'Response size', value: `${String(result.bodySizeBytes)} bytes` });
    return (
      <Box flexDirection="column">
        <Table columns={NO_PAYMENT_COLUMNS} rows={rows} />
        <Box marginTop={1}>
          <Text dimColor>Use `x402 fetch` to fetch the body.</Text>
        </Box>
      </Box>
    );
  }

  if (phase.kind === 'error') {
    return (
      <Box flexDirection="column">
        <Text color="red">✗ {phase.code}</Text>
        <Text color="red">{phase.message}</Text>
      </Box>
    );
  }

  if (phase.kind === 'blocked') {
    return (
      <Box flexDirection="column">
        <Text color="yellow">AEP authentication required before x402 terms can be inspected.</Text>
        {phase.result.serviceUrl !== undefined ? <Text>{`Service: ${phase.result.serviceUrl}`}</Text> : null}
        {phase.result.serviceDid !== undefined ? <Text dimColor>{`DID: ${phase.result.serviceDid}`}</Text> : null}
        <Text dimColor>{phase.result.message}</Text>
      </Box>
    );
  }

  const { result } = phase;
  const acceptsCount = result.accepts.length;
  const extensionsLine = result.extensions !== undefined ? Object.keys(result.extensions).join(', ') : null;

  return (
    <Box flexDirection="column">
      <Text>
        <Text bold>PAYMENT-REQUIRED</Text>
        {' for '}
        <Text color="cyan">{result.resource}</Text>
        {'  ·  '}
        <Text dimColor>{`x402Version ${String(result.x402Version)}`}</Text>
        {'  ·  '}
        <Text dimColor>{`${String(acceptsCount)} accept${acceptsCount === 1 ? '' : 's'}`}</Text>
      </Text>
      {extensionsLine !== null ? <Text dimColor>{`extensions: ${extensionsLine}`}</Text> : null}
      {result.warning !== undefined ? <Text color="yellow">{result.warning}</Text> : null}
      <Box marginTop={1}>
        <Table columns={COLUMNS} rows={result.accepts} />
      </Box>
      {result.accepts.map(distribution)}
      <Box marginTop={1}>
        <Text dimColor>Use --format json to inspect extras values.</Text>
      </Box>
    </Box>
  );
};

export function acceptToFrame(entry: InspectRow): Record<string, unknown> {
  const row: Record<string, unknown> = {
    scheme: entry.scheme,
    network: entry.network,
    amount: entry.amount,
    asset: entry.asset,
    pay_to: entry.payTo,
    max_timeout_seconds: entry.maxTimeoutSeconds,
  };
  if (entry.extra !== undefined) row['extra'] = entry.extra;
  return row;
}

export function buildAcceptsFrame(result: InspectResultAccepts): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    outcome: 'accepts',
    url: result.url,
    method: result.method,
    resource: result.resource,
    x402_version: result.x402Version,
    accepts: result.accepts.map(acceptToFrame),
  };
  if (result.extensions !== undefined) frame['extensions'] = result.extensions;
  if (result.warning !== undefined) frame['warnings'] = [{ code: NO_INFLOW_MATCH_CODE, message: result.warning }];
  return frame;
}

export function buildNoPaymentFrame(result: InspectResultNoPayment): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    outcome: 'no-payment-required',
    url: result.url,
    method: result.method,
    status: result.status,
    body_size_bytes: result.bodySizeBytes,
  };
  if (result.contentType !== undefined) frame['content_type'] = result.contentType;
  return frame;
}

export function buildBlockedFrame(result: PaymentInspectionBlocked): Record<string, unknown> {
  return {
    outcome: 'aep-authentication-required',
    url: result.url,
    method: result.method,
    source: result.source,
    message: result.message,
    ...(result.serviceUrl === undefined ? {} : { service_url: result.serviceUrl }),
    ...(result.serviceDid === undefined ? {} : { service_did: result.serviceDid }),
  };
}
