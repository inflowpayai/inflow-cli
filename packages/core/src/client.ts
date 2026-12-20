import {
  type InflowAnonymousClientOptions,
  type InflowBearerClientOptions,
  type InflowClientOptions,
  MppClient,
} from '@inflowpayai/mpp';
import { inflow as createInflowMppMethod } from '@inflowpayai/mpp-buyer';
import { createInflowClient, type InflowClient as X402BuyerClient, type SignerOptions } from '@inflowpayai/x402-buyer';
import { BuilderCodeClientExtension } from '@x402/extensions/builder-code';
import { type InflowOptions, resolveApiBaseUrl, resolveInflowSdkConfig } from './config.js';
import { X402_SCHEME_PREFERENCE } from './flows/payment-offer-order.js';
import { rememberSupport } from './flows/x402-supported.js';
import {
  augmentAuth,
  augmentMpp,
  augmentUser,
  augmentX402,
  type IAuth,
  type IMpp,
  type IUser,
  type IX402,
} from './flows/index.js';
import { AuthResource } from './resources/auth.js';
import { BalanceResource } from './resources/balance.js';
import { DepositAddressResource } from './resources/deposit-address.js';
import type {
  IAuthResource,
  IBalanceResource,
  IDepositAddressResource,
  ISubscriptionResource,
  IUserResource,
  ICliCapabilitiesResource,
  ITapResource,
} from './resources/interfaces.js';
import { CliCapabilitiesResource } from './resources/cli-capabilities.js';
import { SubscriptionResource } from './resources/subscription.js';
import { TapResource } from './resources/tap.js';
import { UserResource } from './resources/user.js';
import { createAccessTokenProvider } from './session.js';
import { sanitizeResource } from './utils/sanitize-proxy.js';
import { InflowApiClient } from './utils/api-client.js';
import {
  inspectService,
  readAepServiceDocument,
  type AepDocumentReadResult,
  type InspectServiceOptions,
  type InspectServiceResult,
  type ReadAepServiceDocumentOptions,
} from '@aep-foundation/agent';
import { OdpResource, type IOdpResource } from './odp.js';

export interface IAepResource {
  inspect(options: InspectServiceOptions): Promise<InspectServiceResult>;
  document(options: ReadAepServiceDocumentOptions): Promise<AepDocumentReadResult>;
}

class AepResource implements IAepResource {
  document(options: ReadAepServiceDocumentOptions): Promise<AepDocumentReadResult> {
    return readAepServiceDocument(options);
  }

  inspect(options: InspectServiceOptions): Promise<InspectServiceResult> {
    return inspectService(options);
  }
}

/**
 * Lazy handle for the buyer-side x402 client (`@inflowpayai/x402-buyer`). The underlying `createInflowClient` is an
 * async operation (it fetches the server's signer capability cache). Calls without an explicit Instrument share a
 * cached client.
 *
 * The {@link Inflow} class exposes the augmented {@link IX402} (this interface plus the high-level x402 operations) — not
 * this minimal one — but the minimal shape is exported for callers writing functions that only need the raw client.
 */
export interface IX402Resource {
  /** The default client is cached; explicit card selection creates a separate client. */
  client(options?: { instrumentId?: string }): Promise<X402BuyerClient>;
}

class X402Resource implements IX402Resource {
  private cached?: Promise<X402BuyerClient>;

  constructor(private readonly opts: SignerOptions) {}

  client(options?: { instrumentId?: string }): Promise<X402BuyerClient> {
    if (options?.instrumentId !== undefined) {
      return createInflowClient({
        ...this.opts,
        prefer: ['instrument'],
        instrument: { id: options.instrumentId },
      }).then((client) => {
        client.setSpendControls(false);
        client.registerExtension(new BuilderCodeClientExtension('inflow'));
        return client;
      });
    }
    if (!this.cached) {
      this.cached = createInflowClient({ ...this.opts, prefer: [...X402_SCHEME_PREFERENCE] }).then(async (client) => {
        await rememberSupport(client);
        client.setSpendControls(false);
        client.registerExtension(new BuilderCodeClientExtension('inflow'));
        return client;
      });
    }
    return this.cached;
  }
}

/** The three auth shapes `MppClient`'s constructor accepts; the resolved value `MppResource` is primed with. */
type MppClientOptions = InflowClientOptions | InflowAnonymousClientOptions | InflowBearerClientOptions;

/**
 * Lazy handle for the buyer-side MPP REST client (`MppClient` from `@inflowpayai/mpp`). `MppClient` is the role-twin of
 * x402-buyer's `InflowClient`: it carries the granular buyer primitives the flows drive (`createTransaction`,
 * `getTransaction`, `getConfig`). Unlike x402's `createInflowClient`, construction is synchronous (no capability-cache
 * fetch), but `client()` still returns a cached `Promise` to mirror {@link IX402Resource} so the augmented handle is
 * uniform.
 *
 * Approval cancellation is delegated to `@inflowpayai/mpp-buyer`'s `inflow` method (its `cancelApproval`), rather than
 * re-issuing the `POST /v1/approvals/{id}/cancel` call here — the buyer SDK owns that call.
 */
export interface IMppResource {
  /** Lazy-construct the underlying MPP REST client. Cached after first call. */
  client(): Promise<MppClient>;
  /**
   * Best-effort cancel of a backing approval via the `@inflowpayai/mpp-buyer` method. Never rejects on a server
   * outcome.
   */
  cancelApproval(approvalId: string): Promise<void>;
}

class MppResource implements IMppResource {
  private cachedClient?: Promise<MppClient>;
  private cachedMethod?: ReturnType<typeof createInflowMppMethod>;

  constructor(private readonly opts: MppClientOptions) {}

  client(): Promise<MppClient> {
    if (!this.cachedClient) {
      this.cachedClient = Promise.resolve(new MppClient(this.opts));
    }
    return this.cachedClient;
  }

  cancelApproval(approvalId: string): Promise<void> {
    if (!this.cachedMethod) {
      this.cachedMethod = createInflowMppMethod(this.opts);
    }
    return this.cachedMethod.cancelApproval(approvalId);
  }
}

/**
 * Top-level InFlow client. Exposes one augmented handle per command group:
 *
 * - `inflow.auth` ({@link IAuth}) — protocol primitives + `login` / `loginApiKey` / `logout` / `probeStatus` /
 *   `pollStatus`.
 * - `inflow.user` ({@link IUser}) — `retrieve()` (raw) and `get()` (agent-mode projected).
 * - `inflow.balances` ({@link IBalanceResource}) — `list()`.
 * - `inflow.depositAddresses` ({@link IDepositAddressResource}) — `list()`.
 * - `inflow.subscriptions` ({@link ISubscriptionResource}) — `authorize()` / `list()` / `get()` / `cancel()`.
 * - `inflow.x402` ({@link IX402}) — `client()` (raw buyer client) + `pay` / `status` / `cancel` / `inspect` / `supported`.
 * - `inflow.mpp` ({@link IMpp}) — `client()` (raw `MppClient`) + `pay` / `status` / `cancel` / `inspect` / `decode` /
 *   `supported`.
 * - `inflow.odp` ({@link IOdpResource}) — canonical directory search, Service inspection/navigation, and bounded
 *   multi-Service Offering discovery.
 *
 * Credential resolution is mode-exclusive:
 *
 * - When `apiKey`, `accessToken`, or `getAccessToken` is supplied, protected resources use that credential source.
 *   API-key and access-token callbacks resolve credentials per request.
 * - When none of the above is set but `authStorage` is provided, the data resources are auto-wired with a device-token
 *   provider built from this client's own `auth` resource and the supplied storage. This is the path the CLI uses: the
 *   user runs `auth.login` once, tokens land in storage, and subsequent `balances.list()` / `depositAddresses.list()`
 *   calls transparently refresh them.
 * - When neither credentials nor `authStorage` are present, the data resources can still be constructed but will fail at
 *   request time — there is nothing to send.
 */
export class Inflow {
  readonly auth: IAuth;
  readonly balances: IBalanceResource;
  readonly depositAddresses: IDepositAddressResource;
  readonly subscriptions: ISubscriptionResource;
  readonly user: IUser;
  readonly capabilities: ICliCapabilitiesResource;
  readonly tap: ITapResource;
  readonly x402: IX402;
  readonly mpp: IMpp;
  readonly aep: IAepResource;
  readonly odp: IOdpResource;
  /**
   * The effective API base URL this client will hit, after resolution against `options.apiBaseUrl`, `INFLOW_BASE_URL`,
   * and the environment-derived default. Exposed for callers (CLI, MCP transports, etc.) that need to display "what URL
   * is in use" without re-implementing the resolution.
   */
  readonly resolvedApiBaseUrl: string;

  private readonly apiKeyConfigured: boolean;
  private readonly platformApi: InflowApiClient;

  constructor(options: InflowOptions = {}) {
    this.apiKeyConfigured = typeof options.apiKey === 'function' || (options.apiKey?.length ?? 0) > 0;
    this.resolvedApiBaseUrl = resolveApiBaseUrl(options);

    // Auth resource is built first. Its device-flow endpoints set `skipAuth: true` on their HTTP requests so they do
    // not need (and do not consume) the bearer credentials threaded through `options`; building it from the raw
    // options is safe.
    const authConfig = resolveInflowSdkConfig(options);
    const rawAuth = sanitizeResource<IAuthResource>(new AuthResource(options, authConfig));

    // Resolve credentials for the data resources. If the caller passed any explicit credential, pass-through. If they
    // only passed `authStorage`, weave a device-token provider backed by the auth resource — that's what turns
    // "I logged in once" into "all subsequent reads just work". The synthetic getAccessToken changes the auth mode,
    // so we resolve the data config separately and share it across the four data-touching resources.
    const dataOptions = this.resolveDataOptions(options, rawAuth);
    const dataConfig = dataOptions === options ? authConfig : resolveInflowSdkConfig(dataOptions);
    this.platformApi = new InflowApiClient(dataConfig, this.resolvedApiBaseUrl);
    this.capabilities = sanitizeResource<ICliCapabilitiesResource>(
      new CliCapabilitiesResource(this.platformApi, options.capabilitiesMaxAgeMs ?? Number.POSITIVE_INFINITY),
    );
    this.tap = sanitizeResource<ITapResource>(
      new TapResource(this.platformApi, () => {
        if (dataConfig.authMode.type === 'apiKey' || dataConfig.authMode.type === 'anonymous') return false;
        if (options.accessToken !== undefined || options.getAccessToken !== undefined) return true;
        return options.authStorage?.getAuthSession() != null;
      }),
    );

    this.balances = sanitizeResource<IBalanceResource>(new BalanceResource(dataOptions, dataConfig));
    this.depositAddresses = sanitizeResource<IDepositAddressResource>(
      new DepositAddressResource(dataOptions, dataConfig),
    );
    this.subscriptions = sanitizeResource<ISubscriptionResource>(new SubscriptionResource(dataOptions, dataConfig));

    const rawUser = sanitizeResource<IUserResource>(new UserResource(dataOptions, dataConfig));
    this.user = augmentUser(rawUser);

    const x402Internal: IX402Resource = new X402Resource(
      this.resolveX402Options(options, dataOptions, dataConfig.fetch),
    );
    this.x402 = augmentX402(x402Internal, this.resolvedApiBaseUrl);

    const mppInternal: IMppResource = new MppResource(this.resolveMppOptions(options, dataOptions, dataConfig.fetch));
    this.mpp = augmentMpp(mppInternal, this.resolvedApiBaseUrl, this.subscriptions);
    this.aep = sanitizeResource<IAepResource>(new AepResource());
    this.odp = new OdpResource(dataConfig.environment, dataConfig.fetch);

    this.auth = augmentAuth(rawAuth, rawUser, options.authStorage);
  }

  /**
   * Whether an API key or provider is configured on this client. Lets callers tell which auth mode is active without
   * poking at storage (e.g. the CLI uses this to decide whether to fall back to a stored device-flow session for the
   * `assertSession` check).
   */
  hasApiKey(): boolean {
    return this.apiKeyConfigured;
  }

  platformAuthenticationHeaders(): Promise<Record<string, string>> {
    return this.platformApi.authenticationHeaders();
  }

  private resolveDataOptions(options: InflowOptions, rawAuth: IAuthResource): InflowOptions {
    if (options.apiKey !== undefined || options.accessToken !== undefined || options.getAccessToken !== undefined) {
      return options;
    }
    if (options.authStorage !== undefined) {
      return {
        ...options,
        getAccessToken: createAccessTokenProvider(rawAuth, options.authStorage),
      };
    }
    return options;
  }

  private resolveX402Options(
    options: InflowOptions,
    dataOptions: InflowOptions,
    fetchImpl: typeof globalThis.fetch,
  ): SignerOptions {
    // `SignerOptions` is a discriminated union of three shapes (InflowClientOptions / InflowAnonymousClientOptions /
    // InflowBearerClientOptions). Two interactions matter:
    //
    // 1. Building an empty literal `{}` narrows to the anonymous variant and TS then rejects assigning `apiKey` / `getAccessToken`. So
    //    we pick the variant at the return site and build the literal in one shot.
    // 2. With `exactOptionalPropertyTypes: true`, an optional field on an intermediate `let`-bound base object infers as `T | undefined`,
    //    which the target's plain `T` rejects. Conditional spreads keep each property either present-with-T or entirely absent.
    const connection = {
      ...(options.environment !== undefined ? { environment: options.environment } : {}),
      ...(options.apiBaseUrl !== undefined ? { baseUrl: options.apiBaseUrl } : {}),
      fetch: fetchImpl,
    };

    if (typeof options.apiKey === 'function' || (options.apiKey !== undefined && options.apiKey.length > 0)) {
      return { ...connection, apiKey: options.apiKey };
    }
    if (dataOptions.getAccessToken !== undefined) {
      const provider = dataOptions.getAccessToken;
      return { ...connection, getAccessToken: () => provider() };
    }
    if (dataOptions.accessToken !== undefined) {
      const token = dataOptions.accessToken;
      return { ...connection, getAccessToken: () => Promise.resolve(token) };
    }
    // Anonymous variant — no credentials and no authStorage. The buyer client will fail at call time (the server requires auth on the
    // capability cache fetch), but construction is permitted so SDK consumers who only want, say, `inflow.user` aren't forced to
    // configure x402.
    return connection;
  }

  private resolveMppOptions(
    options: InflowOptions,
    dataOptions: InflowOptions,
    fetchImpl: typeof globalThis.fetch,
  ): MppClientOptions {
    // Same mode-exclusive resolution as `resolveX402Options`: `MppClient` and the `@inflowpayai/mpp-buyer` method accept
    // the identical three-way auth union, so a single resolved value drives both. The conditional spreads keep each
    // property either present-with-T or entirely absent (required under `exactOptionalPropertyTypes`).
    const connection = {
      ...(options.environment !== undefined ? { environment: options.environment } : {}),
      ...(options.apiBaseUrl !== undefined ? { baseUrl: options.apiBaseUrl } : {}),
      fetch: fetchImpl,
    };

    if (typeof options.apiKey === 'function' || (options.apiKey !== undefined && options.apiKey.length > 0)) {
      return { ...connection, apiKey: options.apiKey };
    }
    if (dataOptions.getAccessToken !== undefined) {
      const provider = dataOptions.getAccessToken;
      return { ...connection, getAccessToken: () => provider() };
    }
    if (dataOptions.accessToken !== undefined) {
      const token = dataOptions.accessToken;
      return { ...connection, getAccessToken: () => Promise.resolve(token) };
    }
    // Anonymous variant — construction permitted; buyer calls fail server-side without credentials.
    return connection;
  }
}
