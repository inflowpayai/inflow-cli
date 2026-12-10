import { z } from 'incur';
import { httpUrlArgument } from '../../utils/http-url-argument.js';

export const payArgs = z.object({
  url: httpUrlArgument.describe('The MPP-protected resource URL to pay for.'),
});

export const payOptions = z.object({
  paymentMethod: z.string().optional().describe('Only consider challenges with this payment method (e.g. "inflow").'),
  intent: z.string().optional().describe('Only consider challenges with this intent (e.g. "charge").'),
  currency: z.string().optional().describe('Only consider challenges in this currency (e.g. "USDC").'),
  rail: z
    .string()
    .optional()
    .describe('Only consider challenges on this settlement rail (e.g. "balance", "instrument").'),
  merchantName: z
    .string()
    .optional()
    .describe('CARD merchant business name. Defaults to the selected CARD challenge merchant name.'),
  merchantUrl: z
    .string()
    .optional()
    .describe('CARD merchant business website, as an absolute HTTP or HTTPS URL. Required for CARD.'),
  merchantCountry: z
    .string()
    .optional()
    .describe('CARD merchant two-letter country code (e.g. US). Required for CARD; not your billing country.'),
  method: z.string().default('GET').describe('HTTP method for the seller request.'),
  data: z
    .string()
    .optional()
    .describe(
      'Request body. JSON or raw text. Content-Type defaults to application/json when --data is set unless a --header overrides it.',
    ),
  header: z.array(z.string()).default([]).describe('Repeatable. "Name: Value" format.'),
  interval: z.coerce
    .number()
    .default(0)
    .describe(
      'Inline poll cadence in seconds while a transaction is pending. 0 returns the transaction id and a follow-up command hint without blocking.',
    ),
  maxAttempts: z.coerce
    .number()
    .default(0)
    .describe('Hard cap on poll attempts when --interval > 0. 0 means unlimited.'),
  timeout: z.coerce
    .number()
    .positive()
    .max(900)
    .default(900)
    .describe('Polling deadline in seconds. Default 900s (matches the server-side approval expiry).'),
  instrumentId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'Use this linked card (UUID) for CARD or inflow Instrument charges. When omitted, either method uses your primary card.',
    ),
  showBody: z
    .boolean()
    .default(true)
    .describe(
      'Include the seller response body in the result. Default true so AI assistants paying for content receive the deliverable. Pass --no-show-body to suppress (e.g. for binary downloads paired with --output-file).',
    ),
  outputFile: z
    .string()
    .optional()
    .describe(
      'Write the seller response body bytes to this file path (overwrites silently). When set, the result frame includes `output_saved_to: <absolute_path>` instead of `body` / `body_base64`. Natural choice for binary content (PDFs, images, downloads).',
    ),
  credentialFile: z
    .string()
    .optional()
    .describe(
      'Write the base64url `Authorization: Payment` credential to this file path (mode 0o600, overwrites silently). When set, the result frame includes `credential_saved_to: <absolute_path>` instead of `credential`.',
    ),
});

export const subscribeArgs = z.object({
  url: httpUrlArgument.describe('The MPP-protected resource URL to subscribe to.'),
});

export const subscribeOptions = z.object({
  optionId: z
    .string()
    .regex(/^[0-9a-fA-F]{1,64}$/)
    .optional()
    .describe(
      'Subscription option ID or full fingerprint from `mpp inspect` or `inspect`. Required when multiple options are available.',
    ),
  ...payOptions.omit({ intent: true, merchantName: true, merchantUrl: true, merchantCountry: true }).shape,
});

export const statusArgs = z.object({
  transactionId: z.string().describe('The transaction ID or Link spend request ID returned by `mpp pay`.'),
});

export const fetchArgs = z.object({
  transactionId: z
    .string()
    .describe('The transaction ID from `mpp pay` or pending `mpp subscribe`, or an approved Link spend request ID.'),
  resourceUrl: httpUrlArgument.describe(
    'The MPP-protected resource URL. For Link, use the original pay URL, method, body, and headers.',
  ),
});

export const fetchOptions = z.object({
  method: z.string().default('GET').describe('HTTP method for the seller request.'),
  data: z
    .string()
    .optional()
    .describe(
      'Request body. JSON or raw text. Content-Type defaults to application/json when --data is set unless a --header overrides it.',
    ),
  header: z.array(z.string()).default([]).describe('Repeatable. "Name: Value" format.'),
  interval: z.coerce
    .number()
    .default(0)
    .describe('Poll cadence in seconds while waiting for the transaction to become ready.'),
  maxAttempts: z.coerce
    .number()
    .default(0)
    .describe('Hard cap on poll attempts when --interval > 0. 0 means unlimited.'),
  timeout: z.coerce.number().positive().max(900).default(900).describe('Polling deadline in seconds. Maximum 900s.'),
  showBody: z
    .boolean()
    .default(true)
    .describe('Include the seller response body in the result. Pass --no-show-body to suppress inline body output.'),
  outputFile: z
    .string()
    .optional()
    .describe(
      'Write the seller response body bytes to this file path. When set, the result frame includes `output_saved_to` instead of `body` / `body_base64`.',
    ),
});

export const statusOptions = z.object({
  interval: z.coerce
    .number()
    .default(0)
    .describe(
      'Poll cadence in seconds. 0 returns the current snapshot; positive values yield on every change until ready or terminal.',
    ),
  maxAttempts: z.coerce.number().default(0).describe('Hard cap on poll attempts. 0 means unlimited.'),
  timeout: z.coerce.number().default(900).describe('Polling deadline in seconds.'),
  credentialFile: z
    .string()
    .optional()
    .describe(
      'Write the base64url `Authorization: Payment` credential to this file path (mode 0o600, overwrites silently). When set, the ready frame includes `credential_saved_to: <absolute_path>` instead of `credential`.',
    ),
});

export const cancelArgs = z.object({
  approvalId: z
    .string()
    .describe('The approval ID or Link spend request ID returned by `mpp pay` on the pending frame.'),
});

export const decodeArgs = z.object({
  value: z
    .string()
    .describe(
      'A raw `WWW-Authenticate: Payment` header value, or a base64url `Authorization: Payment` credential / `Payment-Receipt`. The kind is auto-detected.',
    ),
});

export const inspectArgs = z.object({
  url: httpUrlArgument.describe('The MPP-protected resource URL to probe. No payment is made.'),
});

export const inspectOptions = z.object({
  paymentMethod: z.string().optional().describe('Only show challenges with this payment method (e.g. "inflow").'),
  intent: z.string().optional().describe('Only show challenges with this intent (e.g. "charge").'),
  currency: z.string().optional().describe('Only show challenges in this currency (e.g. "USDC").'),
  rail: z.string().optional().describe('Only show challenges on this settlement rail (e.g. "balance", "instrument").'),
  method: z.string().default('GET').describe('HTTP method for the probe request.'),
  data: z
    .string()
    .optional()
    .describe(
      'Request body for the probe. JSON or raw text. Content-Type defaults to application/json when --data is set unless a --header overrides it.',
    ),
  header: z.array(z.string()).default([]).describe('Repeatable. "Name: Value" format.'),
});
