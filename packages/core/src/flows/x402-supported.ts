import type { X402BuyerSupportedResponse } from '@inflowpayai/x402';
import type { IX402Resource } from '../client.js';
import type { InflowClient } from '@inflowpayai/x402-buyer';

// Read only at construction, when the SDK has just primed its cache.
// Calling getSupported after a failed match could trigger a network refresh.
const initialSupport = new WeakMap<InflowClient, X402BuyerSupportedResponse>();

export async function rememberSupport(client: InflowClient): Promise<void> {
  initialSupport.set(client, await client.getSupported());
}

export function splitLimit(client: InflowClient, network: string): number | undefined {
  const kind = initialSupport
    .get(client)
    ?.kinds.find((k) => k.network === network && k.scheme === 'exact' && k.x402Version === 2);
  const limit = kind?.extra?.['maxSplits'];
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
}

export interface X402SupportedInput {
  x402: IX402Resource;
}

/**
 * Returns the buyer-side capability cache — the (scheme x network) tuples this client can sign. Triggers the lazy
 * construction of the underlying buyer client if it hasn't been built yet.
 */
export async function runX402Supported(input: X402SupportedInput): Promise<X402BuyerSupportedResponse> {
  const client = await input.x402.client();
  return client.getSupported();
}
