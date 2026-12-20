# @inflowpayai/inflow

## 0.18.0

### Minor Changes

- [#219](https://github.com/inflowpayai/inflow-cli/pull/219)
  [`793e3ce`](https://github.com/inflowpayai/inflow-cli/commit/793e3ce92948201004a4860d53e472c08f89ce11) Thanks
  [@nkavian](https://github.com/nkavian)! - Show Solana split distributions in human-readable x402 inspection and
  explain unsupported transfers. Skip managed Tempo ownership proofs and check Stripe Link live/test mode against the
  selected environment.

### Patch Changes

- [#218](https://github.com/inflowpayai/inflow-cli/pull/218)
  [`3a51bee`](https://github.com/inflowpayai/inflow-cli/commit/3a51bee33f2f78090683103a96cf3ff95eebc134) Thanks
  [@nkavian](https://github.com/nkavian)! - Use SDK validation for Offering searches and preserve actionable selector
  guidance in direct and federated results. Retain earlier matches and counts alongside a failed continuation and bound
  retries for transient discovery reads. Filter Directory results by resource type and advertised trust, select root
  Collections and filter discovery by trust. Save complete OpenAPI responses atomically, including HTTP error bodies,
  preserving existing files on write failure.

- [#217](https://github.com/inflowpayai/inflow-cli/pull/217)
  [`4ba744d`](https://github.com/inflowpayai/inflow-cli/commit/4ba744def7602548542a11b6aca84f579a4f4dbf) Thanks
  [@nkavian](https://github.com/nkavian)! - Show schema requirements and canonical flags in the generated Markdown
  command reference. Clarify directory and Offering discovery guidance and avoid vault preparation for manifest
  requests.

- [#212](https://github.com/inflowpayai/inflow-cli/pull/212)
  [`fc81267`](https://github.com/inflowpayai/inflow-cli/commit/fc81267008efdd1c2fdb7a513d740f612864d759) Thanks
  [@nkavian](https://github.com/nkavian)! - Report per-Service discovery issues alongside matching Offerings and
  distinguish incomplete discovery from an empty result. Preserve identifiable network failures during discovery
  sanitization.

- [#215](https://github.com/inflowpayai/inflow-cli/pull/215)
  [`585c616`](https://github.com/inflowpayai/inflow-cli/commit/585c616169b32bdb11a4dc8146be14fe70aab05d) Thanks
  [@nkavian](https://github.com/nkavian)! - Show per-Service refinement counts in `odp offerings discover` and include
  them in the `refinements` array in JSON and MCP results.

- [#214](https://github.com/inflowpayai/inflow-cli/pull/214)
  [`09623b7`](https://github.com/inflowpayai/inflow-cli/commit/09623b7592f43246d36f58084cf2b96de364f318) Thanks
  [@nkavian](https://github.com/nkavian)! - Use ODP Agent 0.6.0 and Directory 0.5.0 for catalog and directory reads.
  Expose per-Service discovery results and typed response size errors through InFlow core.

- [#216](https://github.com/inflowpayai/inflow-cli/pull/216)
  [`ff6cff7`](https://github.com/inflowpayai/inflow-cli/commit/ff6cff7bacc7b20860c99cc8f28ef33beca02ad2) Thanks
  [@nkavian](https://github.com/nkavian)! - Preserve actionable ODP read failure reasons and per-Service discovery
  issues. Check direct search filters and sorts against complete capability metadata before submitting a search.

- [#212](https://github.com/inflowpayai/inflow-cli/pull/212)
  [`fc81267`](https://github.com/inflowpayai/inflow-cli/commit/fc81267008efdd1c2fdb7a513d740f612864d759) Thanks
  [@nkavian](https://github.com/nkavian)! - Show refinement support in resolved Offering capabilities and counts in
  interactive search results. Reject counts for known non-refinable filters even when another source fails. Defer
  unknown filters to the Service when metadata is incomplete or unavailable, including scoped searches without
  Collection lookup support.

- [#220](https://github.com/inflowpayai/inflow-cli/pull/220)
  [`1008204`](https://github.com/inflowpayai/inflow-cli/commit/10082041cd50aa37fdc580bd29788c3982009ce8) Thanks
  [@nkavian](https://github.com/nkavian)! - Explain when a Solana split payment requires creating a secondary
  recipient's token account.

## 0.17.0

### Minor Changes

- [#209](https://github.com/inflowpayai/inflow-cli/pull/209)
  [`515c811`](https://github.com/inflowpayai/inflow-cli/commit/515c8114a28991c1c06f4dd3b011ac33ae1fa794) Thanks
  [@nkavian](https://github.com/nkavian)! - Add one-time Stripe Link payments to MPP. Production creates live spend
  requests and Sandbox uses Link test mode. The CLI includes usable Stripe Link offers in the default MPP payment order,
  uses the existing polling flags and payment states, and returns structured status, fetch, and cancel actions. The
  payment token goes directly to the seller, never to command output.

- [#207](https://github.com/inflowpayai/inflow-cli/pull/207)
  [`8a2e453`](https://github.com/inflowpayai/inflow-cli/commit/8a2e453a0ff5b7080eeaac00f5ea5c0fc797629b) Thanks
  [@nkavian](https://github.com/nkavian)! - Rank x402 and MPP offers by settlement rail and show seller-advertised MPP
  challenges with CLI support information, including Stripe offers that are unavailable for payment.

### Patch Changes

- [#205](https://github.com/inflowpayai/inflow-cli/pull/205)
  [`c75b677`](https://github.com/inflowpayai/inflow-cli/commit/c75b677eaf4e8fba8034a5a41a50e9271cba60e3) Thanks
  [@nkavian](https://github.com/nkavian)! - Recover macOS vault daemons after an upgrade removes their executable, and
  stop the vault daemon during Homebrew upgrades without deleting saved credentials.

- [#211](https://github.com/inflowpayai/inflow-cli/pull/211)
  [`712e46e`](https://github.com/inflowpayai/inflow-cli/commit/712e46ee2391b3fb902c67561af36e7df9681559) Thanks
  [@nkavian](https://github.com/nkavian)! - Select the first eligible Stripe Link offer and redeem only the approved
  terms. Preserve the core inspection result for unsupported MPP methods and the CLI protocol summary order while
  keeping all advertised offers in the ranked output. Run the npm-installed Link CLI through Node on Windows.

## 0.16.0

### Minor Changes

- [#196](https://github.com/inflowpayai/inflow-cli/pull/196)
  [`99b70b8`](https://github.com/inflowpayai/inflow-cli/commit/99b70b8f5326887f096acb6345f8c2cbf5e83dc5) Thanks
  [@nkavian](https://github.com/nkavian)! - Honor the MPP challenge's selected payment header for initial and resumed
  payments, preserving separate application authentication headers.

  Use the payment SDK's HTTP codecs and wire types instead of maintaining a separate direct x402 foundation dependency.

  Upgrade the MPP and x402 SDK packages to their latest minor releases.

### Patch Changes

- [#194](https://github.com/inflowpayai/inflow-cli/pull/194)
  [`31acefd`](https://github.com/inflowpayai/inflow-cli/commit/31acefdadf218fe067b489327cd3bbf53ac01b76) Thanks
  [@nkavian](https://github.com/nkavian)! - Include the failed AEP operation and HTTP status in command errors while
  retaining existing error codes and excluding raw server response text.

- [#200](https://github.com/inflowpayai/inflow-cli/pull/200)
  [`45083f9`](https://github.com/inflowpayai/inflow-cli/commit/45083f9b5d22fe842b85bd9f736c464fb614ffdf) Thanks
  [@nkavian](https://github.com/nkavian)! - Cancel pending approvals when AEP authentication or payment approval waits
  time out. Limit approval waits to 15 minutes and report unsuccessful cancellation in both interactive and agent
  output.

- [#199](https://github.com/inflowpayai/inflow-cli/pull/199)
  [`fc5ad06`](https://github.com/inflowpayai/inflow-cli/commit/fc5ad061c8547018f4b282b71cd6962c25c3de23) Thanks
  [@nkavian](https://github.com/nkavian)! - Reject unsupported MPP credential headers before creating payments,
  authorizing subscriptions, or replaying stored credentials. Preserve supported alternatives and separate AEP
  authentication when using Payment-Authorization.

- [#197](https://github.com/inflowpayai/inflow-cli/pull/197)
  [`c40447d`](https://github.com/inflowpayai/inflow-cli/commit/c40447d98992ced1d4797d6c39e6f614c061e820) Thanks
  [@nkavian](https://github.com/nkavian)! - Report CARD payment summaries in decimal dollars with uppercase USD across
  terminal, JSON, and MCP output. Match CARD offers with either USD or usd currency filters. Preserve raw challenge and
  credential values for protocol operations.

- [#204](https://github.com/inflowpayai/inflow-cli/pull/204)
  [`9b23b4b`](https://github.com/inflowpayai/inflow-cli/commit/9b23b4ba152e6113d06de1eefaeb30f6674b7ec4) Thanks
  [@nkavian](https://github.com/nkavian)! - Apply output field filters to streamed results and clarify cancellation
  documentation. Verify that payment Fetch polling timeouts preserve existing approvals for resumption.

- [#198](https://github.com/inflowpayai/inflow-cli/pull/198)
  [`e93c7c3`](https://github.com/inflowpayai/inflow-cli/commit/e93c7c3bdc0a8faab4e88c31b7ad79ffa4f47b65) Thanks
  [@nkavian](https://github.com/nkavian)! - Protect in-progress credential writes from concurrent startup recovery.
  Report missing AEP credentials separately from a locked vault.

- [#201](https://github.com/inflowpayai/inflow-cli/pull/201)
  [`d39f8eb`](https://github.com/inflowpayai/inflow-cli/commit/d39f8ebd01049e52b9d5afc84d96045d3870b36b) Thanks
  [@nkavian](https://github.com/nkavian)! - Identify InFlow as the buyer service in x402 builder attribution while
  preserving seller attribution.

## 0.15.1

### Patch Changes

- [#192](https://github.com/inflowpayai/inflow-cli/pull/192)
  [`9139a1a`](https://github.com/inflowpayai/inflow-cli/commit/9139a1a89af7057f141440789e284778ecffc5ac) Thanks
  [@nkavian](https://github.com/nkavian)! - Show a specific, secret-free error when an AEP Service issues an API-key
  value that cannot be presented safely.

  Update the AEP SDK to support complete API-key header values, including Bearer and Basic presentations, and the
  revised session credential validation rules.

- [#190](https://github.com/inflowpayai/inflow-cli/pull/190)
  [`6100547`](https://github.com/inflowpayai/inflow-cli/commit/6100547667825d21f6e70ae63a25f0a87ae34aa3) Thanks
  [@nkavian](https://github.com/nkavian)! - Resolve local OpenAPI schema references when preparing operation parameters
  and JSON request bodies. Unsupported references remain explicit preparation errors without additional network
  requests.

  Support Arch Linux in the hosted installer and report failed vault startup after RPM installation instead of reporting
  installation success.

## 0.15.0

### Minor Changes

- [#189](https://github.com/inflowpayai/inflow-cli/pull/189)
  [`c654f0a`](https://github.com/inflowpayai/inflow-cli/commit/c654f0afc473f7ef62f1a9562d3d2704f672a042) Thanks
  [@nkavian](https://github.com/nkavian)! - Add Arch Linux and Arch Linux ARM packages to the Linux installer, with
  verified release checksums and vault-preserving installation, upgrade, and removal hooks.

- [#181](https://github.com/inflowpayai/inflow-cli/pull/181)
  [`6cc2e15`](https://github.com/inflowpayai/inflow-cli/commit/6cc2e15efff871dcc23b032b0d9ee9ebe93a20dd) Thanks
  [@nkavian](https://github.com/nkavian)! - Add explicit administrator startup for the packaged Linux vault on systems
  without systemd. Keep vault unlocking under the ordinary user's identity, enforce the service sandbox, and report
  startup instructions when the service is absent. Fix a Linux broker handoff race that could lose the first request
  after authentication during concurrent startup. Close active and authenticating vault connections during service
  shutdown so connected clients do not block package upgrades or service recovery.

- [#188](https://github.com/inflowpayai/inflow-cli/pull/188)
  [`5e20f5c`](https://github.com/inflowpayai/inflow-cli/commit/5e20f5c04e2aec63adf4a850832599b2f61e4667) Thanks
  [@nkavian](https://github.com/nkavian)! - Display Service documents in AEP inspection and add `aep document` for
  anonymous reading of full text, Service-provided summaries, or web links. Agent output contains fenced, rendered text
  with presentation instructions; reading does not acknowledge documents or enroll with a Service.

  Display enrollment requirements as Required or Not Required while preserving the protocol values in structured output.

  Describe document responses through --schema and MCP outputSchema, and include reading instructions in web-only
  results.

### Patch Changes

- [#182](https://github.com/inflowpayai/inflow-cli/pull/182)
  [`513cd72`](https://github.com/inflowpayai/inflow-cli/commit/513cd7239287749e20a0683936558d800832edb0) Thanks
  [@nkavian](https://github.com/nkavian)! - Correct command input schemas so options with defaults are optional in
  `--schema`, generated command documentation, and MCP discovery. Preserve output-schema requirements and argument
  parsing.

  Describe AEP, ODP, directory, OpenAPI, combined inspection, vault, logout, and subscription management responses in
  command schemas and MCP discovery, with structured MCP results matching the existing text responses. Include existing
  AEP timeout and polling limits in input metadata. Payment and streaming or array response schemas remain outside this
  change.

- [#182](https://github.com/inflowpayai/inflow-cli/pull/182)
  [`15d824e`](https://github.com/inflowpayai/inflow-cli/commit/15d824e30b06e1eab0626a2fe1ff1df2fdcb0d37) Thanks
  [@nkavian](https://github.com/nkavian)! - Explain known ODP action document validation failures, including invalid
  OpenAPI documents and missing JSON Schema version declarations, without exposing arbitrary internal error messages.

- [#175](https://github.com/inflowpayai/inflow-cli/pull/175)
  [`43cb4b4`](https://github.com/inflowpayai/inflow-cli/commit/43cb4b4528e6f3325c3026b153538296d7a7b2fa) Thanks
  [@nkavian](https://github.com/nkavian)! - Prevent repeated subscription cancellation requests during interactive
  rendering.

  Preserve approval denial, timeout, cancellation, and server-error responses when AEP fetch or payment authentication
  requires signing approval.

  Expand regression coverage for authentication, credential storage, discovery, and payment command flows.

  Forward explicitly configured bearer access tokens to the MPP and x402 payment clients.

  Release public-document stream readers even when cancellation fails after a stream error.

  Keep platform request timeouts and cancellation active while reading response bodies.

  Preserve existing platform identity lookup during AEP fetch and payment authentication without automatically
  provisioning or enrolling an identity.

  Clear the current passphrase buffer when the replacement-passphrase prompt is cancelled.

- [#188](https://github.com/inflowpayai/inflow-cli/pull/188)
  [`5e20f5c`](https://github.com/inflowpayai/inflow-cli/commit/5e20f5c04e2aec63adf4a850832599b2f61e4667) Thanks
  [@nkavian](https://github.com/nkavian)! - Default scheme-less resource URLs to HTTPS across inspection, payment,
  fetch, and catalog commands. Report mismatched Service Document enrollment acknowledgements explicitly.

- [#188](https://github.com/inflowpayai/inflow-cli/pull/188)
  [`5e20f5c`](https://github.com/inflowpayai/inflow-cli/commit/5e20f5c04e2aec63adf4a850832599b2f61e4667) Thanks
  [@nkavian](https://github.com/nkavian)! - Show the specific AEP inspection failure instead of a generic message, and
  identify the discovery URL when AEP is not advertised.

- [#173](https://github.com/inflowpayai/inflow-cli/pull/173)
  [`203bbbb`](https://github.com/inflowpayai/inflow-cli/commit/203bbbb6f555b02cdf0e28b402fe0354a7ed2ea4) Thanks
  [@nkavian](https://github.com/nkavian)! - Allow local HTTP development endpoints to be inspected and paid without
  requesting TAP signatures.

- [#180](https://github.com/inflowpayai/inflow-cli/pull/180)
  [`59614e0`](https://github.com/inflowpayai/inflow-cli/commit/59614e0f044b23a7bc2acf94108188acf4dc3434) Thanks
  [@nkavian](https://github.com/nkavian)! - Default vault sleep locking to off on Linux without systemd. Keep the
  eight-hour idle timeout and preserve saved policies. Sleep locking remains enabled by default on systemd Linux, macOS,
  and Windows.

- [#182](https://github.com/inflowpayai/inflow-cli/pull/182)
  [`15d824e`](https://github.com/inflowpayai/inflow-cli/commit/15d824e30b06e1eab0626a2fe1ff1df2fdcb0d37) Thanks
  [@nkavian](https://github.com/nkavian)! - Support allOf, anyOf, and oneOf during OpenAPI request preparation within
  the supported validation subset, with bounded evaluation and explicit errors for unsupported alternative constraints.

- [#188](https://github.com/inflowpayai/inflow-cli/pull/188)
  [`5e20f5c`](https://github.com/inflowpayai/inflow-cli/commit/5e20f5c04e2aec63adf4a850832599b2f61e4667) Thanks
  [@nkavian](https://github.com/nkavian)! - Update the AEP and ODP SDKs to their published releases.

- [#170](https://github.com/inflowpayai/inflow-cli/pull/170)
  [`f5690d8`](https://github.com/inflowpayai/inflow-cli/commit/f5690d80a49c2b36d0532299dbbae1ec81ce4c15) Thanks
  [@nkavian](https://github.com/nkavian)! - Upgrade the AEP Agent SDK to 0.6.0 for protected-resource credential
  selection, redirect isolation, and pending-approval handling fixes.

- [#177](https://github.com/inflowpayai/inflow-cli/pull/177)
  [`207932e`](https://github.com/inflowpayai/inflow-cli/commit/207932e6a7386c83d121e9895a7a07f46608ff9f) Thanks
  [@nkavian](https://github.com/nkavian)! - Exclude unsupported Circle Gateway offers from x402 inspection and payment
  selection, retain ordinary payment options, and explain when the seller only offers unsupported payments.

  Update the InFlow x402 buyer SDK to 0.11.2.

- [#188](https://github.com/inflowpayai/inflow-cli/pull/188)
  [`5e20f5c`](https://github.com/inflowpayai/inflow-cli/commit/5e20f5c04e2aec63adf4a850832599b2f61e4667) Thanks
  [@nkavian](https://github.com/nkavian)! - Send explicitly repeated AEP enrollments through approval to the Service
  instead of returning its existing status. Preserve the existing Agent identity and let the Service decide how to apply
  the approved claims. Request human approval for required Service documents and submit only the document identifiers
  returned by InFlow after approval. Display document links while waiting for approval and expose acknowledged
  identifiers in the enrollment response schema. Report unmet Service requirements with document IDs and explicit Enroll
  guidance, without automatically enrolling or retrying Grant.

- [#179](https://github.com/inflowpayai/inflow-cli/pull/179)
  [`a818766`](https://github.com/inflowpayai/inflow-cli/commit/a81876633725b4c272b9e48877a213d050cbc354) Thanks
  [@nkavian](https://github.com/nkavian)! - Allow Linux and Windows repository builds to use per-user development vaults
  without installed system services. Select development behavior explicitly at build time and require packaged peer
  verification independently of executable location.

- [#178](https://github.com/inflowpayai/inflow-cli/pull/178)
  [`bd51c8f`](https://github.com/inflowpayai/inflow-cli/commit/bd51c8f9110257da68962e759d4cbf4c00ba8c90) Thanks
  [@nkavian](https://github.com/nkavian)! - Fix Intel macOS startup under Rosetta, align macOS packaging with the 13.5
  minimum, and include the stapled notarization ticket in release archives. Verify startup and native deployment targets
  from the distributed archive.

## 0.14.2

### Patch Changes

- [#167](https://github.com/inflowpayai/inflow-cli/pull/167)
  [`403c509`](https://github.com/inflowpayai/inflow-cli/commit/403c509bd0c6e82a55825884217436f346b837fa) Thanks
  [@nkavian](https://github.com/nkavian)! - Support Arc and Monad payment-option labels and filters in directory and ODP
  discovery.

- [#166](https://github.com/inflowpayai/inflow-cli/pull/166)
  [`30ffc05`](https://github.com/inflowpayai/inflow-cli/commit/30ffc053d2512e0a2f0aa121da1fe6ef5241a2ba) Thanks
  [@nkavian](https://github.com/nkavian)! - Disable foundation token allowlists and spending caps on CLI-owned x402
  buyer clients.

- [#167](https://github.com/inflowpayai/inflow-cli/pull/167)
  [`403c509`](https://github.com/inflowpayai/inflow-cli/commit/403c509bd0c6e82a55825884217436f346b837fa) Thanks
  [@nkavian](https://github.com/nkavian)! - Use the Offering Protocol production Directory API through
  @offering-protocol/directory 0.4.2.

## 0.14.1

### Patch Changes

- [#164](https://github.com/inflowpayai/inflow-cli/pull/164)
  [`562f515`](https://github.com/inflowpayai/inflow-cli/commit/562f515c6810521b6a4a6fcb9e6f94f9bdeba168) Thanks
  [@nkavian](https://github.com/nkavian)! - Restore combined inspection and consistent GET behavior for service URLs
  while preserving public document discovery.

## 0.14.0

### Minor Changes

- [#160](https://github.com/inflowpayai/inflow-cli/pull/160)
  [`d9170f5`](https://github.com/inflowpayai/inflow-cli/commit/d9170f5c7535e1483227ad28959c13fa1a516482) Thanks
  [@nkavian](https://github.com/nkavian)! - Support linked-card selection for MPP and x402 payments. Prefer balance and
  exact offers before x402 Instrument offers, and constrain explicit instrument selection without falling back to
  another funding method.

  Guide buyers through bank verification and resume the original MPP or x402 Instrument purchase after settlement.
  Stopping a verification wait does not cancel the submitted payment. Structured output includes the verification URL
  and original-transaction continuation details without exposing payment credentials or request headers.

  Return bank-verification continuations only when polling has stopped, preserving polling limits and output options.

- [#160](https://github.com/inflowpayai/inflow-cli/pull/160)
  [`d9170f5`](https://github.com/inflowpayai/inflow-cli/commit/d9170f5c7535e1483227ad28959c13fa1a516482) Thanks
  [@nkavian](https://github.com/nkavian)! - Support MPP CARD payments with merchant details, linked-card selection,
  approval and fetch continuation. Redact CARD credentials in normal output and document safe recovery from uncertain
  issuance or delivery.

### Patch Changes

- [#157](https://github.com/inflowpayai/inflow-cli/pull/157)
  [`5b764de`](https://github.com/inflowpayai/inflow-cli/commit/5b764def922deca65d710ef078b6ae2fd7169331) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Default standalone AEP fetch bodies to JSON before signing and
  dispatch, while preserving explicit content types and body bytes.

- [#163](https://github.com/inflowpayai/inflow-cli/pull/163)
  [`21b7b52`](https://github.com/inflowpayai/inflow-cli/commit/21b7b525d24bfcaabf1a024f36818711cf728250) Thanks
  [@nkavian](https://github.com/nkavian)! - Clear temporary credential buffers after reading from the vault.

- [#154](https://github.com/inflowpayai/inflow-cli/pull/154)
  [`2f31e52`](https://github.com/inflowpayai/inflow-cli/commit/2f31e52725a6258fb05a752ab77f0c8cd0076685) Thanks
  [@nkavian](https://github.com/nkavian)! - Recover from incompatible macOS vault daemons by identifying their listening
  process without opening a connection that the daemon can reject before identification completes.

- [#161](https://github.com/inflowpayai/inflow-cli/pull/161)
  [`af37c55`](https://github.com/inflowpayai/inflow-cli/commit/af37c5588dbe2001b5e0512c857b9109da82022b) Thanks
  [@nkavian](https://github.com/nkavian)! - Advertise application/odp+json when inspecting public service documents so
  ODP services with strict content negotiation do not reject discovery with HTTP 406. Validate ODP response media types
  without restricting OpenAPI documents or their JSON references.

- [#159](https://github.com/inflowpayai/inflow-cli/pull/159)
  [`15979f3`](https://github.com/inflowpayai/inflow-cli/commit/15979f3cdd15badcbc9f41ad75e40241d1349fd5) Thanks
  [@nkavian](https://github.com/nkavian)! - Update the InFlow MPP and x402 SDK dependencies to their latest published
  releases.

- [#156](https://github.com/inflowpayai/inflow-cli/pull/156)
  [`81a9e60`](https://github.com/inflowpayai/inflow-cli/commit/81a9e6021af332d05ba940c4e36c92b6969e6243) Thanks
  [@nkavian](https://github.com/nkavian)! - Align MPP and x402 inspection with AEP Service origin validation.

- [#163](https://github.com/inflowpayai/inflow-cli/pull/163)
  [`21b7b52`](https://github.com/inflowpayai/inflow-cli/commit/21b7b525d24bfcaabf1a024f36818711cf728250) Thanks
  [@nkavian](https://github.com/nkavian)! - Resolve saved API keys when requests are made so retained clients follow
  credential changes.

- [#163](https://github.com/inflowpayai/inflow-cli/pull/163)
  [`21b7b52`](https://github.com/inflowpayai/inflow-cli/commit/21b7b525d24bfcaabf1a024f36818711cf728250) Thanks
  [@nkavian](https://github.com/nkavian)! - Reduce repeated vault authentication overhead by reusing connections within
  CLI commands and MCP sessions, while preserving existing security checks and improving vault lifecycle reliability on
  macOS, Linux, and Windows. Keep signed macOS packaging from invalidating the development CLI's native module.

- [#158](https://github.com/inflowpayai/inflow-cli/pull/158)
  [`c61853d`](https://github.com/inflowpayai/inflow-cli/commit/c61853d90704132979b2793dd5c33b306ce56afb) Thanks
  [@nkavian](https://github.com/nkavian)! - Make AEP enrollment and grant approvals resumable through structured MCP
  tool inputs. Preserve payment Fetch limits and output options, omit request bodies and headers from continuation
  responses, and require restoring those original arguments before resuming sensitive requests.

- [#163](https://github.com/inflowpayai/inflow-cli/pull/163)
  [`21b7b52`](https://github.com/inflowpayai/inflow-cli/commit/21b7b525d24bfcaabf1a024f36818711cf728250) Thanks
  [@nkavian](https://github.com/nkavian)! - Update the InFlow MPP and x402 SDK dependencies to their latest releases.

- [#163](https://github.com/inflowpayai/inflow-cli/pull/163)
  [`21b7b52`](https://github.com/inflowpayai/inflow-cli/commit/21b7b525d24bfcaabf1a024f36818711cf728250) Thanks
  [@nkavian](https://github.com/nkavian)! - Use explicitly advertised OpenAPI URLs without probing conventional
  locations.

- [#162](https://github.com/inflowpayai/inflow-cli/pull/162)
  [`0e4c0a8`](https://github.com/inflowpayai/inflow-cli/commit/0e4c0a8123c97573bd112ab1b79b9634c53115ff) Thanks
  [@nkavian](https://github.com/nkavian)! - Reduce redundant vault preparation and credential reads while preserving
  connection verification and lock enforcement. Reject token refresh results for sessions that were logged out or
  replaced.

## 0.13.0

### Minor Changes

- [#148](https://github.com/inflowpayai/inflow-cli/pull/148)
  [`d406357`](https://github.com/inflowpayai/inflow-cli/commit/d4063571d974cc58b0fc3a20ff0476ce94a4f741) Thanks
  [@nkavian](https://github.com/nkavian)! - Filter OpenAPI operation lists by Directory Collection or provider tag, and
  include provider tags in human and structured operation output.

- [#144](https://github.com/inflowpayai/inflow-cli/pull/144)
  [`8d2fc74`](https://github.com/inflowpayai/inflow-cli/commit/8d2fc7464f8f844f0f2cb7d888515277e6bc04c5) Thanks
  [@nkavian](https://github.com/nkavian)! - Add OpenAPI operation calls with upfront payment routing and explicit MPP,
  x402, and AEP handoffs. Expose operation payment declarations in discovery and preparation. Preserve request inputs,
  redact recognized credentials, and avoid automatic payment, enrollment, redirects, or retries.

- [#143](https://github.com/inflowpayai/inflow-cli/pull/143)
  [`e34e1d2`](https://github.com/inflowpayai/inflow-cli/commit/e34e1d29497fa2da6453af2ace398e9a71113ef9) Thanks
  [@nkavian](https://github.com/nkavian)! - Add public OpenAPI request preparation to the CLI and MCP. Select advertised
  servers, encode supported parameters and JSON bodies, and preview requests without invoking operations, enrolling, or
  paying. Redact recognized authentication headers and declared API-key locations without scanning arbitrary request
  data.

- [#142](https://github.com/inflowpayai/inflow-cli/pull/142)
  [`0b90306`](https://github.com/inflowpayai/inflow-cli/commit/0b90306d715aec797bb90ddf146535a39de45379) Thanks
  [@nkavian](https://github.com/nkavian)! - Move Directory search and suggestions to top-level CLI commands and MCP
  tools, without aliases. Add source format filters and source-aware target URLs, and public OpenAPI operation listing
  and details. Deduplicate source filters and report blank search or suggestion text as invalid input.

  Route origin and recognized document inspection through public ODP/OpenAPI discovery without vault access. Preserve
  endpoint probing for other paths and explicit request options, and add document refresh support.

  Update the published ODP agent, core, and directory dependencies to 0.4.4, 0.3.8, and 0.3.0 respectively.

- [#141](https://github.com/inflowpayai/inflow-cli/pull/141)
  [`a336294`](https://github.com/inflowpayai/inflow-cli/commit/a336294ce818815748ade5a45aead257e1ad2ec6) Thanks
  [@nkavian](https://github.com/nkavian)! - Add public OpenAPI discovery, document caching, and operation interpretation
  for source-aware inspection.

### Patch Changes

- [#146](https://github.com/inflowpayai/inflow-cli/pull/146)
  [`b428d64`](https://github.com/inflowpayai/inflow-cli/commit/b428d6422673aac99765ec5107cc825cdf5728e3) Thanks
  [@nkavian](https://github.com/nkavian)! - Allow unsigned public discovery without a device-token login and distinguish
  TAP signing failures from ODP Service errors.

- [#150](https://github.com/inflowpayai/inflow-cli/pull/150)
  [`2179fbb`](https://github.com/inflowpayai/inflow-cli/commit/2179fbb5d5574317d141f888bedb743f48cbd785) Thanks
  [@nkavian](https://github.com/nkavian)! - Prepare the credential vault consistently for AEP inspection, account
  queries, payments, and MCP tools. Report locked credentials before protocol requests, retain anonymous inspection on
  fresh installations, and enable the AEP-aware ODP transport for MCP.

  When a saved API key cannot be loaded because the vault is locked or stopped at MCP startup, require unlocking and
  reconnecting MCP before credential-using operations. Public operations remain available.

- [#134](https://github.com/inflowpayai/inflow-cli/pull/134)
  [`326aecc`](https://github.com/inflowpayai/inflow-cli/commit/326aecc0034835c2e00540d78927a6d0d59dd5e8) Thanks
  [@nkavian](https://github.com/nkavian)! - Recover safely when a local vault daemon was started by another InFlow CLI
  installation.

- [#151](https://github.com/inflowpayai/inflow-cli/pull/151)
  [`2c98343`](https://github.com/inflowpayai/inflow-cli/commit/2c98343311e085c4e0d44f4b4d5e2f7d8f72257b) Thanks
  [@nkavian](https://github.com/nkavian)! - Update the ODP and InFlow payment SDKs to their latest releases, including
  Directory publisher metadata and payment client fixes.

- [#138](https://github.com/inflowpayai/inflow-cli/pull/138)
  [`72a271a`](https://github.com/inflowpayai/inflow-cli/commit/72a271ab19a5228680e3eed60f2ae25787457106) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Exclude Permit2 and upto offers from detected x402 payment options
  and payment selection because InFlow treasury payments cannot authorize them. Preserve exact EIP-3009, Solana, and
  balance offers. Explain unsupported-only offers in human inspection output and structured warnings.

- [#140](https://github.com/inflowpayai/inflow-cli/pull/140)
  [`508d8a0`](https://github.com/inflowpayai/inflow-cli/commit/508d8a0c39345c03433a56cc9f0a8b48829e0286) Thanks
  [@nkavian](https://github.com/nkavian)! - Support payment, keyword, ODP operation, and AEP filters for Directory
  suggestions. Replace the enrollment filter flag with `--with-aep` for Directory search and Offering discovery.

- [#145](https://github.com/inflowpayai/inflow-cli/pull/145)
  [`42bbf61`](https://github.com/inflowpayai/inflow-cli/commit/42bbf6164d70622382f334dfab6e04ba968f2875) Thanks
  [@nkavian](https://github.com/nkavian)! - Correct inspection help to describe outgoing requests and quote the JSON
  body in the generated POST example.

- [#140](https://github.com/inflowpayai/inflow-cli/pull/140)
  [`508d8a0`](https://github.com/inflowpayai/inflow-cli/commit/508d8a0c39345c03433a56cc9f0a8b48829e0286) Thanks
  [@nkavian](https://github.com/nkavian)! - Search indexed Services and Collections through the mixed Directory endpoint
  and return matching names from suggestions. Directory search JSON items contain a type and nested Service metadata;
  Collection results also contain their Collection ID and metadata. Display Type, Name, Description, Origin, and
  Collection ID in human output while preserving protocols and attribution in structured output. Keep cross-Service
  Offering discovery Service-only.

  Use the published ODP Agent 0.4.3 and Directory 0.2.6 packages, including a CLI error mapping for blocked inspection
  destinations.

- [#137](https://github.com/inflowpayai/inflow-cli/pull/137)
  [`74fce4c`](https://github.com/inflowpayai/inflow-cli/commit/74fce4cccb2930c91746498f107b5900f604549c) Thanks
  [@nkavian](https://github.com/nkavian)! - Distinguish uncertain MPP and x402 payment replay outcomes from failures
  that happen before replay or while saving the seller response locally.

- [#139](https://github.com/inflowpayai/inflow-cli/pull/139)
  [`a75672d`](https://github.com/inflowpayai/inflow-cli/commit/a75672d0718a61c1b1a86646c0486ef3c438677c) Thanks
  [@nkavian](https://github.com/nkavian)! - Use the AEP-aware Service transport when resolving protected ODP Offering
  search capabilities.

- [#148](https://github.com/inflowpayai/inflow-cli/pull/148)
  [`d406357`](https://github.com/inflowpayai/inflow-cli/commit/d4063571d974cc58b0fc3a20ff0476ce94a4f741) Thanks
  [@nkavian](https://github.com/nkavian)! - Preserve terminal scrollback when listing OpenAPI operations, terminate
  output with a newline, and shorten displayed summaries without changing structured output.

- [#149](https://github.com/inflowpayai/inflow-cli/pull/149)
  [`696966b`](https://github.com/inflowpayai/inflow-cli/commit/696966b8d4d6b8a0929104174a88484c12c862b8) Thanks
  [@nkavian](https://github.com/nkavian)! - Decode combined MPP payment challenges, show only advertised AEP command
  URLs, and start the vault daemon for MPP and x402 inspection. Interactive inspection prompts for vault unlock; agent
  output includes unlock instructions when stored credentials are locked.

## 0.12.2

### Patch Changes

- [#131](https://github.com/inflowpayai/inflow-cli/pull/131)
  [`a408315`](https://github.com/inflowpayai/inflow-cli/commit/a4083152fcae20427926122e08e3d171c2f9dc39) Thanks
  [@nkavian](https://github.com/nkavian)! - Start the local vault daemon for vault status and interactive authentication
  status. Report an unauthenticated agent status without starting a vault that has not been initialized.

- [#119](https://github.com/inflowpayai/inflow-cli/pull/119)
  [`6596cfa`](https://github.com/inflowpayai/inflow-cli/commit/6596cfacdc09aa8d602fd3d610f0b9e8f711418f) Thanks
  [@nkavian](https://github.com/nkavian)! - Show live progress while preparing an interactive AEP enrollment.

- [#132](https://github.com/inflowpayai/inflow-cli/pull/132)
  [`9a676dd`](https://github.com/inflowpayai/inflow-cli/commit/9a676dd4fd9ae59a0f12e67a6b3e4566758a5744) Thanks
  [@nkavian](https://github.com/nkavian)! - Update the AEP, ODP, and InFlow SDK dependencies.

- [#122](https://github.com/inflowpayai/inflow-cli/pull/122)
  [`cbe67d5`](https://github.com/inflowpayai/inflow-cli/commit/cbe67d53204fd8fbf4600cf3dd4f04c2a4d09f55) Thanks
  [@nkavian](https://github.com/nkavian)! - Display ODP-advertised MCP endpoints during Service inspection.

- [#129](https://github.com/inflowpayai/inflow-cli/pull/129)
  [`37b7786`](https://github.com/inflowpayai/inflow-cli/commit/37b778646c5f5d83401dec355c0724964b1288bf) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Preserve stable error codes in subscription MCP tool failures.

- [#123](https://github.com/inflowpayai/inflow-cli/pull/123)
  [`fb43b07`](https://github.com/inflowpayai/inflow-cli/commit/fb43b07d85cfaf60abc8676a1ebc94c5076fb82d) Thanks
  [@nkavian](https://github.com/nkavian)! - Update Offering Discovery Protocol support for payment origin declarations
  and preserve Service identifiers in directory results.

- [#127](https://github.com/inflowpayai/inflow-cli/pull/127)
  [`c5c30e0`](https://github.com/inflowpayai/inflow-cli/commit/c5c30e0e40e38ef5a97bba3808b8b85416feabae) Thanks
  [@nkavian](https://github.com/nkavian)! - Add capability-aware Trusted Agent Protocol request signing and
  redirect-safe transport support.

- [#132](https://github.com/inflowpayai/inflow-cli/pull/132)
  [`9a676dd`](https://github.com/inflowpayai/inflow-cli/commit/9a676dd4fd9ae59a0f12e67a6b3e4566758a5744) Thanks
  [@nkavian](https://github.com/nkavian)! - Prompt interactive users to unlock the vault before authentication status,
  combined inspection, and payment cancellation commands.

## 0.12.1

### Patch Changes

- [#117](https://github.com/inflowpayai/inflow-cli/pull/117)
  [`697155d`](https://github.com/inflowpayai/inflow-cli/commit/697155dbd27cbca033f3cd5a4df7d19091c950d4) Thanks
  [@nkavian](https://github.com/nkavian)! - Display advertised Service website, documentation, support, and status links
  during ODP inspection.

- [#118](https://github.com/inflowpayai/inflow-cli/pull/118)
  [`636ecde`](https://github.com/inflowpayai/inflow-cli/commit/636ecded235218e37d7bf1d2cc2038b46d6e7c76) Thanks
  [@nkavian](https://github.com/nkavian)! - Make interactive authorization and payment waits stoppable with Escape, and
  complete remote approval cancellation before ending the command.

- [#118](https://github.com/inflowpayai/inflow-cli/pull/118)
  [`636ecde`](https://github.com/inflowpayai/inflow-cli/commit/636ecded235218e37d7bf1d2cc2038b46d6e7c76) Thanks
  [@nkavian](https://github.com/nkavian)! - Show Collection and Offering images in their full human-readable details.
  Show directory search help when no search input is provided, reject extra positional arguments, distinguish invalid
  directory responses from request failures, keep payment options out of the directory's protocol summary, and report
  missing, malformed, or unsupported AEP claims with structured remediation details that identify individual address
  fields.

- [#115](https://github.com/inflowpayai/inflow-cli/pull/115)
  [`d62b052`](https://github.com/inflowpayai/inflow-cli/commit/d62b052788d886e1f3a8aeb6b9f50d617b3e9b86) Thanks
  [@nkavian](https://github.com/nkavian)! - Show the actionable ODP error message in combined human inspection output.

## 0.12.0

### Minor Changes

- [#114](https://github.com/inflowpayai/inflow-cli/pull/114)
  [`98c94aa`](https://github.com/inflowpayai/inflow-cli/commit/98c94aa2731c53629d7422b2a7343bf7d051abe1) Thanks
  [@nkavian](https://github.com/nkavian)! - Add MPP subscription activation and protocol-neutral subscription management
  commands. Display recurring terms before approval, select among multiple subscription options with stable option
  identifiers, and provide list, get, fetch, and cancel commands. Each fetch obtains a fresh short-lived authorization
  from InFlow; no standing subscription credential is stored in the local vault. Subscription output includes active,
  past-due, expired, cancelled, revoked, pending, and failed lifecycle states plus the next scheduled billing attempt.
  Subscription output identifies the seller by name and presents the seller website as a hostname in human-readable CLI
  tables while retaining the complete website URL in structured output.

### Patch Changes

- [#113](https://github.com/inflowpayai/inflow-cli/pull/113)
  [`6e53f63`](https://github.com/inflowpayai/inflow-cli/commit/6e53f6367c4ed1091c733871870023bc5c6cf394) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Advertise supported MPP method and intent pairs with
  `Accept-Payment` during payment and inspection probes while preserving explicit caller preferences.

- [#111](https://github.com/inflowpayai/inflow-cli/pull/111)
  [`240547e`](https://github.com/inflowpayai/inflow-cli/commit/240547e9e8b90542db5976ab776bc341b7a3180c) Thanks
  [@nkavian](https://github.com/nkavian)! - Add ODP payment-option filters, facets, and Service capability output.

## 0.11.3

### Patch Changes

- [#110](https://github.com/inflowpayai/inflow-cli/pull/110)
  [`8b8801b`](https://github.com/inflowpayai/inflow-cli/commit/8b8801bc08d99be2ed38a4f05b7e710043f5065e) Thanks
  [@nkavian](https://github.com/nkavian)! - Bundle runtime module imports used by MCP and network transports, accept
  empty directory suggestion results, and require the pinned Argon2 source when packaging Linux applications.

- [#108](https://github.com/inflowpayai/inflow-cli/pull/108)
  [`f43a58c`](https://github.com/inflowpayai/inflow-cli/commit/f43a58cc632bf60b79296e1626a62b03fd8f4f08) Thanks
  [@nkavian](https://github.com/nkavian)! - Select Windows installers using the native host architecture under
  PowerShell emulation and skip same-version MSI reconfiguration.

## 0.11.2

### Patch Changes

- [#105](https://github.com/inflowpayai/inflow-cli/pull/105)
  [`03373d5`](https://github.com/inflowpayai/inflow-cli/commit/03373d5bf0b0fbfdcc1369c906c6fb6f2804fe9f) Thanks
  [@nkavian](https://github.com/nkavian)! - Install verifier dependencies before staging and publishing native release
  assets.

## 0.11.1

### Patch Changes

- [#102](https://github.com/inflowpayai/inflow-cli/pull/102)
  [`870b4fb`](https://github.com/inflowpayai/inflow-cli/commit/870b4fb42a114365ceb467ffeaf97a430319f299) Thanks
  [@nkavian](https://github.com/nkavian)! - Fix Windows vault requests by closing each named-pipe connection exactly
  once.

## 0.11.0

### Minor Changes

- [#87](https://github.com/inflowpayai/inflow-cli/pull/87)
  [`c942115`](https://github.com/inflowpayai/inflow-cli/commit/c9421154ece45e7a3fca85b13d93faa367b88ca6) Thanks
  [@nkavian](https://github.com/nkavian)! - Add ODP Service directory search, inspection, Collection navigation,
  per-Service and federated Offering discovery, and read-only Action resolution. Protected catalog reads use the
  existing AEP runtime, and catalog caches are isolated by a verified access context or disabled. Resolved Action
  targets compose with the existing MPP and x402 payment commands. ODP failures return stable error codes without
  exposing internal errors or stack traces. Direct Service commands reject unadvertised operations with an actionable
  alternative, and the agentic discovery playbook guides capability-aware catalog navigation. Offering search exposes
  resolved filters and sorts, and aggregate discovery derives its required Service operation from the Offering request.
  The top-level inspect command reports ODP Service metadata before enrollment and payment details. Interactive ODP
  commands render tabular directory, Collection, Offering, capability, and Action results with copyable continuation
  commands and absolute schema-declared URLs. AEP Service identity mismatches fail with a stable non-retryable error.
  Offering lists include descriptions, Collection hierarchy labels use explicit terminology, and directory search
  presents facet counts as available filters over the complete matching result set. Offering details present structured
  Price Preview semantics and explicit Action and Offering identifiers. Invalid AEP Grant responses return a stable
  error instead of an internal-error fallback. Resource details omit Service-level ODP versions and empty localization
  metadata. Collection and Offering searches reject missing search criteria locally with actionable list-command
  guidance. Resolved compact Actions display their schema-declared inputs, required fields, and selectable values. MPP
  and x402 requests with `--data` retain the documented JSON content type through AEP-aware probes and payment replays.

### Patch Changes

- [#94](https://github.com/inflowpayai/inflow-cli/pull/94)
  [`a676003`](https://github.com/inflowpayai/inflow-cli/commit/a676003d8c42306b6e545f187bad480fcc83e80a) Thanks
  [@nkavian](https://github.com/nkavian)! - Protect vault initialization and credential rotation from partial
  vault-header writes.

- [#93](https://github.com/inflowpayai/inflow-cli/pull/93)
  [`1844276`](https://github.com/inflowpayai/inflow-cli/commit/1844276aafbe87e9bcd890eb9c29a13435c05c93) Thanks
  [@nkavian](https://github.com/nkavian)! - Bound AEP approval status and cancellation requests by their configured
  deadlines.

- [#98](https://github.com/inflowpayai/inflow-cli/pull/98)
  [`aebafd2`](https://github.com/inflowpayai/inflow-cli/commit/aebafd2154c59417bd1737efe8fe1d79a4ca402f) Thanks
  [@nkavian](https://github.com/nkavian)! - Treat assigned `--format=value` arguments as agent-mode output and normalize
  them for command parsing.

- [#97](https://github.com/inflowpayai/inflow-cli/pull/97)
  [`18e650d`](https://github.com/inflowpayai/inflow-cli/commit/18e650dfb196c1bf2d252068df44868b1d9fca4f) Thanks
  [@nkavian](https://github.com/nkavian)! - Report errors returned by streaming MCP commands and close interrupted
  command streams.

- [#99](https://github.com/inflowpayai/inflow-cli/pull/99)
  [`cee88f5`](https://github.com/inflowpayai/inflow-cli/commit/cee88f5d9e0c28641907f0ddbe3c1afeca7694bf) Thanks
  [@nkavian](https://github.com/nkavian)! - Restart a stopped vault daemon before persistent MCP tools that use
  vault-backed state.

- [#95](https://github.com/inflowpayai/inflow-cli/pull/95)
  [`6a8c182`](https://github.com/inflowpayai/inflow-cli/commit/6a8c182a441f782568b737db3c0112e81c25851a) Thanks
  [@nkavian](https://github.com/nkavian)! - Preserve usable credentials when replacement storage fails and retain
  recoverable secret cleanup work.

- [#96](https://github.com/inflowpayai/inflow-cli/pull/96)
  [`efb0a12`](https://github.com/inflowpayai/inflow-cli/commit/efb0a12a1276aaea6ddfdb8868597732fb6885b8) Thanks
  [@nkavian](https://github.com/nkavian)! - Preserve recoverable credential lifecycle state when secure storage deletion
  is temporarily unavailable.

- [#90](https://github.com/inflowpayai/inflow-cli/pull/90)
  [`b584f51`](https://github.com/inflowpayai/inflow-cli/commit/b584f513274a7b82adaf6995bd75e9e5c1f0850f) Thanks
  [@nkavian](https://github.com/nkavian)! - Preserve the executable and service configuration during Windows MSI
  upgrades, and authenticate the vault service by the server process identity reported by the named pipe.

- [#92](https://github.com/inflowpayai/inflow-cli/pull/92)
  [`261b3b2`](https://github.com/inflowpayai/inflow-cli/commit/261b3b2e06cf3c127327ba296667de4655ea150d) Thanks
  [@nkavian](https://github.com/nkavian)! - Reject Linux release key files containing untrusted additional primary keys
  and isolate verification state in a temporary directory.

## 0.10.3

### Patch Changes

- [#83](https://github.com/inflowpayai/inflow-cli/pull/83)
  [`5f1d720`](https://github.com/inflowpayai/inflow-cli/commit/5f1d720ef568813d79d1ff291379912cd10be085) Thanks
  [@nkavian](https://github.com/nkavian)! - Separate npm shim releases from runnable CLI builds that require the native
  vault peer verifier.

- [#77](https://github.com/inflowpayai/inflow-cli/pull/77)
  [`20125fb`](https://github.com/inflowpayai/inflow-cli/commit/20125fb9723fe20d518abed436b01d3574c6f894) Thanks
  [@nkavian](https://github.com/nkavian)! - Document Windows installation, upgrade, uninstall, direct-download, and
  release-operator workflows alongside macOS and Linux.

- [#81](https://github.com/inflowpayai/inflow-cli/pull/81)
  [`4402ef3`](https://github.com/inflowpayai/inflow-cli/commit/4402ef3a60caee679b598592dc1e7103dcfc0d8a) Thanks
  [@nkavian](https://github.com/nkavian)! - Clarify the top-level Agent Enrollment Protocol, inspect, Machine Payments
  Protocol, and x402 command descriptions.

- [#82](https://github.com/inflowpayai/inflow-cli/pull/82)
  [`c02edb2`](https://github.com/inflowpayai/inflow-cli/commit/c02edb2d084a9bf6ae4fcebb54a22ce8c9a060b4) Thanks
  [@nkavian](https://github.com/nkavian)! - Keep local-state vault handling independent from runtime InFlow API keys,
  report locked authentication status with a stable `VAULT_LOCKED` error, and isolate integration tests from the user's
  vault.

- [#80](https://github.com/inflowpayai/inflow-cli/pull/80)
  [`e321165`](https://github.com/inflowpayai/inflow-cli/commit/e3211657a904d83f2040851963fdf9d4d71c9793) Thanks
  [@nkavian](https://github.com/nkavian)! - Prevent command help and idempotent vault reset from requiring daemon
  startup, and restore verified development-daemon startup from the built CLI.

## 0.10.2

### Patch Changes

- [#71](https://github.com/inflowpayai/inflow-cli/pull/71)
  [`b4b4c97`](https://github.com/inflowpayai/inflow-cli/commit/b4b4c975363294a94ce49d4e2ceffb2f34ed7f4b) Thanks
  [@nkavian](https://github.com/nkavian)! - Publish verified macOS and Linux artifacts together through one immutable
  native release workflow.

- [#70](https://github.com/inflowpayai/inflow-cli/pull/70)
  [`177bad3`](https://github.com/inflowpayai/inflow-cli/commit/177bad36d0cedf10c638b02019beadd0fe53db98) Thanks
  [@nkavian](https://github.com/nkavian)! - Document the hosted signed-native installer as supporting macOS and Linux.

- [#68](https://github.com/inflowpayai/inflow-cli/pull/68)
  [`ec73126`](https://github.com/inflowpayai/inflow-cli/commit/ec73126903712f28163bf42772058034ea74334c) Thanks
  [@nkavian](https://github.com/nkavian)! - Remove encrypted vault data and broker identity keys when purging a Linux
  installation.

- [#72](https://github.com/inflowpayai/inflow-cli/pull/72)
  [`634136e`](https://github.com/inflowpayai/inflow-cli/commit/634136eb3959f5fffd27373e2a9b4e147fd148f8) Thanks
  [@nkavian](https://github.com/nkavian)! - Reject duplicate, missing, unexpected, corrupt, and digest-mismatched native
  release assets before publication.

## 0.10.1

### Patch Changes

- [#63](https://github.com/inflowpayai/inflow-cli/pull/63)
  [`db171ab`](https://github.com/inflowpayai/inflow-cli/commit/db171ab824eaded6cbfd92be12a392adc13a5544) Thanks
  [@nkavian](https://github.com/nkavian)! - Hide the hosted Windows installer from public setup instructions while
  production Artifact Signing approval is pending, and distinguish signed Linux release assets from future
  package-repository publication.

## 0.10.0

### Minor Changes

- [#39](https://github.com/inflowpayai/inflow-cli/pull/39)
  [`fda6120`](https://github.com/inflowpayai/inflow-cli/commit/fda6120e450644fd7461815b52d8f13cc25eb7e7) Thanks
  [@nkavian](https://github.com/nkavian)! - Add Agent Enrollment Protocol Service inspection, enrollment with Platform
  identity recovery and duplicate prevention, status, credential issuance, and revocation commands. Detect AEP
  authentication in the top-level inspect command and present AEP inspection and status details in tables. Store
  authentication secrets and AEP credential payloads in the encrypted local vault, with non-secret metadata in SQLite.
  On first use, delete the legacy plaintext `config.json` without migrating its credentials, requiring users to
  authenticate and enroll again. Add resource-aware AEP inspection and `aep fetch`, including anonymous success, caller
  request preservation, identity recovery, stored credential selection, pending Sign approval continuation, bounded
  redirects and responses, and structured resource body output. Persist fresh AEP Inspect documents per authenticated
  Platform user so separate CLI invocations reuse discovery safely. Ship a dedicated `agentic-enrollment` skill through
  the CLI, plugin, and web publication surfaces, and include every AEP command in language-model and MCP inventory
  regression coverage.

- [#46](https://github.com/inflowpayai/inflow-cli/pull/46)
  [`89b5464`](https://github.com/inflowpayai/inflow-cli/commit/89b54648a0fdb9ec3f5e3efc5396a3996bb42f3e) Thanks
  [@nkavian](https://github.com/nkavian)! - Publish macOS release artifacts for Apple Silicon and Intel Macs, render a
  multi-architecture Homebrew Cask, and point update/install messaging at the hosted install instructions.

- [#47](https://github.com/inflowpayai/inflow-cli/pull/47)
  [`f3e82c5`](https://github.com/inflowpayai/inflow-cli/commit/f3e82c566d31a06937b6d500558848341d6e7d1d) Thanks
  [@nkavian](https://github.com/nkavian)! - Publish the npm package as a compatibility notice that points users and
  agents to the signed native InFlow CLI instead of running commands or managing credentials.

  Check GitHub Releases for advisory signed-binary updates, surface a one-line human notice, return structured
  current/latest version metadata to agents, bound release checks to a short deadline, provide Homebrew and hosted
  installer upgrade guidance, and send the installed CLI version on InFlow API requests.

  Prepare native x64 and ARM64 Windows release payloads for Azure Artifact Signing, sign the executable before building
  the MSI, sign the MSI before generating checksums and WinGet manifests, and keep unsigned nonpublishing workflow
  validation available without production credentials.

- [#38](https://github.com/inflowpayai/inflow-cli/pull/38)
  [`ce2191a`](https://github.com/inflowpayai/inflow-cli/commit/ce2191a1a98095cb5bd05f2a38da451a545d94cb) Thanks
  [@nkavian](https://github.com/nkavian)! - Add MPP and x402 Fetch commands for completing deferred payment
  transactions, including structured continuation tool input from Pay, credential-safe seller replay, and
  replay-outcome-unknown error handling.

- [#39](https://github.com/inflowpayai/inflow-cli/pull/39)
  [`fda6120`](https://github.com/inflowpayai/inflow-cli/commit/fda6120e450644fd7461815b52d8f13cc25eb7e7) Thanks
  [@nkavian](https://github.com/nkavian)! - Make MPP and x402 pay/fetch AEP-aware. Seller requests complete AEP
  authentication before payment creation, compose non-colliding AEP and payment credentials on the final replay, and
  preserve the payment fetch continuation contract. AEP fetch reports payment-required handoffs, and combined inspect
  reports blocked AEP payment inspection without creating grants, approvals, or payments.

- [#35](https://github.com/inflowpayai/inflow-cli/pull/35)
  [`e4d4b0f`](https://github.com/inflowpayai/inflow-cli/commit/e4d4b0f712016f4de8240d1c7789b7d6571916c3) Thanks
  [@nkavian](https://github.com/nkavian)! - Require Node.js 24.15.0 or newer for the command-line package, development
  builds, and continuous integration.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`6d3191c`](https://github.com/inflowpayai/inflow-cli/commit/6d3191cafd62461dce611a9f1adcea70a1b4c9e1) Thanks
  [@nkavian](https://github.com/nkavian)! - Add self-contained Linux archives, Debian and RPM system-service packages,
  and a checksummed hosted installer with encrypted local vault storage, same-executable Unix socket peer verification,
  and signed APT and RPM repository metadata.

### Patch Changes

- [#53](https://github.com/inflowpayai/inflow-cli/pull/53)
  [`552157e`](https://github.com/inflowpayai/inflow-cli/commit/552157e70766c9bc711c50d2ad21122873e2730f) Thanks
  [@nkavian](https://github.com/nkavian)! - Harden signed credential storage recovery for SQLite corruption, interrupted
  secret lifecycle work, and expired AEP credential cleanup.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Use the latest AEP libraries and keep the internal user profile command out
  of the CLI, MCP, and agent documentation surfaces.

- [#36](https://github.com/inflowpayai/inflow-cli/pull/36)
  [`647cec4`](https://github.com/inflowpayai/inflow-cli/commit/647cec443fa2a4ae970c4d91d84813955e6e3350) Thanks
  [@nkavian](https://github.com/nkavian)! - Add the SQLite metadata repository and transactional secret-lifecycle
  foundation used by the signed command-line application.

- [#50](https://github.com/inflowpayai/inflow-cli/pull/50)
  [`5fc1f7b`](https://github.com/inflowpayai/inflow-cli/commit/5fc1f7b9ce317b7ee0d0e24d40fa07e453b6a1d4) Thanks
  [@nkavian](https://github.com/nkavian)! - Display unsupported CLI version responses from InFlow as actionable upgrade
  errors.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Report locally stored active session credentials in AEP Status output and
  return an actionable not-enrolled error when the Service no longer recognizes the locally stored Agent identity.

- [#54](https://github.com/inflowpayai/inflow-cli/pull/54)
  [`9b9af54`](https://github.com/inflowpayai/inflow-cli/commit/9b9af54cb28e4b52cef250c64b70a7533b86cc02) Thanks
  [@nkavian](https://github.com/nkavian)! - Decode MPP receipts by their standard base fields and project nested
  settlement details in payment output.

- [#61](https://github.com/inflowpayai/inflow-cli/pull/61)
  [`f0e0f8a`](https://github.com/inflowpayai/inflow-cli/commit/f0e0f8a1a8f609d1dd30fe38e57dc60a78d5cde7) Thanks
  [@nkavian](https://github.com/nkavian)! - Declare the Linux RPM package under the repository's MIT license.

- [#51](https://github.com/inflowpayai/inflow-cli/pull/51)
  [`eed570b`](https://github.com/inflowpayai/inflow-cli/commit/eed570b39c3f5795fac3e00e24d4036a75c26588) Thanks
  [@nkavian](https://github.com/nkavian)! - Report rejected authenticated account requests as actionable authentication
  errors instead of generic failures.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Recognize the packaged command-line symlink as the same executable as its
  signed local vault daemon.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Make vault unlock idempotent when the vault is already unlocked and report
  rejected PINs or passphrases as unlock failures.

- [#54](https://github.com/inflowpayai/inflow-cli/pull/54)
  [`c84e078`](https://github.com/inflowpayai/inflow-cli/commit/c84e078ff9b657e9e2e195a803f810561aa8a019) Thanks
  [@nkavian](https://github.com/nkavian)! - Run MPP challenge, credential, and receipt handling against the pinned
  upstream conformance suite.

- [#60](https://github.com/inflowpayai/inflow-cli/pull/60)
  [`93dc1a1`](https://github.com/inflowpayai/inflow-cli/commit/93dc1a12960450144ae125e4cae55902ad09ddca) Thanks
  [@nkavian](https://github.com/nkavian)! - Exercise secure vault daemon, storage, client, peer-verification, and Agent
  Enrollment Protocol failure paths.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Replace incompatible running macOS vault daemons before commands access
  vault-backed state after an in-place application update.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Harden local vault transport limits, secret-reference integrity,
  locked-state reporting, terminal passphrase handling, credential cleanup, and signed-build compatibility checks.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`51d6035`](https://github.com/inflowpayai/inflow-cli/commit/51d6035372c75d3bc0e7a15e126ef59837a3b420) Thanks
  [@nkavian](https://github.com/nkavian)! - Prepare the signed native CLI for local encrypted vault storage by packaging
  the vault daemon runtime, exposing vault lifecycle commands, enforcing daemon sleep-lock policy, adding macOS
  peer-verification plumbing, and wiring native dependencies.

- [#41](https://github.com/inflowpayai/inflow-cli/pull/41)
  [`d216e08`](https://github.com/inflowpayai/inflow-cli/commit/d216e08778c06f6cd856a3254b13c752df7a3ea8) Thanks
  [@nkavian](https://github.com/nkavian)! - Expand regression coverage for secure storage, payment completion failures,
  and AEP-aware payment inspection.

- [#59](https://github.com/inflowpayai/inflow-cli/pull/59)
  [`6d3191c`](https://github.com/inflowpayai/inflow-cli/commit/6d3191cafd62461dce611a9f1adcea70a1b4c9e1) Thanks
  [@nkavian](https://github.com/nkavian)! - Verify the Developer-ID-signed macOS package across vault initialization,
  credential persistence, process reuse, locking, peer rejection, logout, and daemon shutdown.

- [#40](https://github.com/inflowpayai/inflow-cli/pull/40)
  [`9a236ad`](https://github.com/inflowpayai/inflow-cli/commit/9a236adb636d4000fe75f7659e3b7f5a4f21225a) Thanks
  [@nkavian](https://github.com/nkavian)! - Add the macOS signed application packaging and Homebrew Cask rendering
  pipeline used for the InFlow command-line executable.

## 0.9.1

### Patch Changes

- Bundle the patched Incur runtime into the npm executable and smoke-test the packed package from a clean installation.

## 0.9.0

### Minor Changes

- [#33](https://github.com/inflowpayai/inflow-cli/pull/33)
  [`f7d709d`](https://github.com/inflowpayai/inflow-cli/commit/f7d709d43b9a6ee9765479e1d95ffcad6df6cfd6) Thanks
  [@nkavian](https://github.com/nkavian)! - Surface the MPP challenge `opaque` blob in `mpp decode` output and the
  settled `amount`/`currency` on the pay result.

### Patch Changes

- [#28](https://github.com/inflowpayai/inflow-cli/pull/28)
  [`c5a6e9d`](https://github.com/inflowpayai/inflow-cli/commit/c5a6e9d75b99aef7c4ecd0a2b332fc53742e3e18) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Normalize balance decimal response strings before rendering CLI
  output.

- [#34](https://github.com/inflowpayai/inflow-cli/pull/34)
  [`c27ea56`](https://github.com/inflowpayai/inflow-cli/commit/c27ea56e85d69337be7843a189e5237c6578e261) Thanks
  [@nkavian](https://github.com/nkavian)! - Bump `@inflowpayai/mpp` to `^0.7.0` and `@inflowpayai/mpp-buyer` to
  `^0.6.1`.

- [#29](https://github.com/inflowpayai/inflow-cli/pull/29)
  [`15f963c`](https://github.com/inflowpayai/inflow-cli/commit/15f963cbaf8a895c518d2fac9eb0908286dd88c7) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Default the production API base URL to `https://api.inflowpay.ai`
  for data endpoints, while OAuth/device auth keeps using `https://app.inflowpay.ai`. A single `INFLOW_BASE_URL` (or
  `apiBaseUrl`) override still redirects both hosts, so pointing the CLI at another environment stays a one-variable
  change.

## 0.8.0

### Minor Changes

- [#26](https://github.com/inflowpayai/inflow-cli/pull/26)
  [`30f0b97`](https://github.com/inflowpayai/inflow-cli/commit/30f0b976849ee2d424324c572f881dd37ce126b4) Thanks
  [@nkavian](https://github.com/nkavian)! - Surface Tempo MPP challenges in the `inspect`, `mpp inspect`, and `mpp pay`
  flows. Tempo challenges are projected and selected by their on-the-wire `amount` and `currency` — the same compact
  projection used for the `inflow` method — and can be paid with `--payment-method tempo`. The CLI carries no Tempo
  asset registry and no x402 concepts in the MPP path; currency/rail filters read the decoded challenge request
  directly. Also covers Tempo deposit-address data.

## 0.7.0

### Minor Changes

- [#21](https://github.com/inflowpayai/inflow-cli/pull/21)
  [`0127f1c`](https://github.com/inflowpayai/inflow-cli/commit/0127f1c37f72c1daab791dbf849c66431978ecae) Thanks
  [@nkavian](https://github.com/nkavian)! - Add `--bootstrap` and named-skill support to `--skill`, and project the web
  agent docs from the binary.
  - `--bootstrap` prints the agent setup guide (install, authenticate, load a playbook) - the same text served at
    https://inflowcli.ai/skill.md.
  - `--skill [name]` accepts an optional skill name (`--skill agentic-payments`, `--skill=agentic-payments`), defaulting
    to `agentic-payments`; unknown names exit 1 and list the available skills. Every `skills/<name>/SKILL.md` is
    embedded at build time.
  - Both flags are listed in `--help` global options.
  - `scripts/publish-skills.mjs` (wired into `build`/`release`) publishes the inflowcli.ai docroot from the binary:
    `skill.md` from `--bootstrap`, `llms.txt`/`llms-full.txt` from `--llms`/`--llms-full`, playbooks from
    `skills/*/SKILL.md`, and stamps the minimum Node version into the install scripts.
  - The npm `homepage`, skill metadata, and command descriptions now reference https://inflowcli.ai; user-facing strings
    are ASCII-only.

## 0.6.6

### Patch Changes

- [#19](https://github.com/inflowpayai/inflow-cli/pull/19)
  [`815b6a6`](https://github.com/inflowpayai/inflow-cli/commit/815b6a6e98415f421f9746b73bdef3333ad0894c) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Propagate the terminal result of `mpp`/`x402` `pay` and `status` in
  agent mode.

  These commands delegate to async-generator pipelines that surface terminal failures as the generator's return value
  (`return c.error(...)`), not as a yielded chunk. The command wrappers consumed the delegate with a bare `yield*`,
  which forwards yielded chunks but drops the return value, so the wrapper returned `undefined`. In buffered agent
  output (`--format json`) the framework then took the success path and emitted `{ ok: true, data: [] }` with exit code
  0, swallowing errors such as `NO_FILTERED_MATCH`. The wrappers now `return yield*` the delegate, so the error envelope
  is emitted with a non-zero exit code.

## 0.6.5

### Patch Changes

- [#16](https://github.com/inflowpayai/inflow-cli/pull/16)
  [`5efbbbd`](https://github.com/inflowpayai/inflow-cli/commit/5efbbbd55054bc40346c44a211521c3d72ce20c1) Thanks
  [@mnebliienko](https://github.com/mnebliienko)! - Document per-surface skill and MCP installation, testing, and update
  flows, and accept assignment-form global boolean flags such as `--verbose=true`.

- [#18](https://github.com/inflowpayai/inflow-cli/pull/18)
  [`4c8ae86`](https://github.com/inflowpayai/inflow-cli/commit/4c8ae86527b8979236863f9960b65f8ec7f103ed) Thanks
  [@nkavian](https://github.com/nkavian)! - Add a top-level `inflow inspect <url>` command — a protocol-agnostic,
  read-only probe that detects MPP and x402 from a single 402 response.
  - `inflow inspect <url>` makes one unauthenticated probe and decodes both the MPP `WWW-Authenticate: Payment`
    challenges and the x402 `PAYMENT-REQUIRED` accepts from the same response. It carries only the probe-shape flags
    (`--method`, `--data`, `--header`); for filtered probes or full per-protocol detail, use `inflow mpp inspect` /
    `inflow x402 inspect`.
  - Agent shape (`--format json`): `{ outcome, url, method, detected, mpp[], x402[], warnings? }`. The `mpp` and `x402`
    arrays are always present (empty when a protocol is absent); `detected` lists the protocols that carry at least one
    usable entry, so a caller can choose the pay rail (MPP wins when both are present). The x402 `amount` is the
    seller's raw atomic units and `asset` is the full on-chain contract address / mint rendered verbatim — not a token
    symbol.
  - When the seller advertises MPP but no `inflow`-method challenge, the `NO_INFLOW_MATCH` warning and the human view
    name the methods the seller did offer (for example `tempo`) and the warning carries a structured `methods` array.
  - A 402 carrying neither protocol header reports `detected: []` with a `NO_PAYMENT_CHALLENGE` warning rather than
    failing; a present-but-undecodable header surfaces as a per-protocol warning.

  core (`@inflowpayai/inflow-core`): adds the `runCombinedInspectPipeline` flow and the `parseMppHeaderFromProbe` /
  `parseX402HeaderFromProbe` helpers shared by the per-protocol and combined inspects.

## 0.6.4

### Patch Changes

- [#14](https://github.com/inflowpayai/inflow-cli/pull/14)
  [`278209e`](https://github.com/inflowpayai/inflow-cli/commit/278209ec13f733c0eff88a7b39823a6da2468b85) Thanks
  [@nkavian](https://github.com/nkavian)! - Clear the pending device-auth record after a successful inline `auth login`.

  The inline (agent / `--interval`) device-login path persisted the new tokens but left `pendingDeviceAuth` in the
  config file. Because `composeAuthSnapshot` prefers a pending record over saved tokens, `auth status` would report
  `authenticated: false, pending: true` despite a successful login until the device code expired. `runAuthLogin` now
  calls `clearPendingDeviceAuth()` in the same success step that writes the tokens, so the record is dropped
  immediately.

## 0.6.3

### Patch Changes

- [#12](https://github.com/inflowpayai/inflow-cli/pull/12)
  [`8036cd1`](https://github.com/inflowpayai/inflow-cli/commit/8036cd1e37531cce85b2e21df4ab930827cc0cf0) Thanks
  [@nkavian](https://github.com/nkavian)! - Unify plugin install naming and keep `pnpm verify` idempotent.
  - Rename the Cursor and agents marketplaces to `inflow` (matching the Claude marketplace, the plugin, and the `inflow`
    binary), so the install target is `inflow@inflow` on every host.
  - Correct the README install command to `/plugin install inflow@inflow`, and note that `inflowpayai/inflow-cli` is
    only the GitHub repo slug.
  - Stamp the version in the manifest JSON files surgically (replace only the `version` value) instead of reserializing
    with `JSON.stringify`, which reflowed arrays one-element-per-line and fought Prettier. `build` no longer leaves
    manifests in a shape the next `format` rewrites, so the pipeline converges in one pass.

## 0.6.2

### Patch Changes

- [#10](https://github.com/inflowpayai/inflow-cli/pull/10)
  [`fa8d827`](https://github.com/inflowpayai/inflow-cli/commit/fa8d827e82dc556dddb2d39b7c450bcc715c1fb5) Thanks
  [@nkavian](https://github.com/nkavian)! - Fix the plugin bundle so the skill and MCP server actually load, and broaden
  host coverage.
  - Add `skills`, `.mcp.json`, and `assets` symlinks under `plugins/inflow/` so the per-plugin manifests' `./skills/`,
    `./.mcp.json`, and `./assets/` paths resolve (previously they pointed at nonexistent paths and the skill/MCP server
    never loaded).
  - Add a Cursor per-plugin manifest (`plugins/inflow/.cursor-plugin/plugin.json`), a Cursor marketplace entry
    (`.cursor-plugin/marketplace.json`), and an agents marketplace entry (`.agents/plugins/marketplace.json`).
  - Stamp the repo-root `package.json` and the new Cursor per-plugin manifest from the version-sync script.
  - Mention MPP alongside x402 in the Codex top-level manifest and Claude marketplace descriptions.
  - Document agent/plugin install paths in the README.

## 0.6.1

### Patch Changes

- [#8](https://github.com/inflowpayai/inflow-cli/pull/8)
  [`61c8a3b`](https://github.com/inflowpayai/inflow-cli/commit/61c8a3b956116cf09aae4f473cc1bad04ec6c074) Thanks
  [@nkavian](https://github.com/nkavian)! - Drop the removed `settlement` field from MPP receipt handling.
  `@inflowpayai/mpp`'s `MppReceipt` no longer carries `settlement` (amount/currency), so `mpp pay` no longer projects
  `amount`/`currency` into its settlement summary, the `mpp decode` receipt view no longer prints a settled amount, and
  the receipt discriminator now keys on `challengeId`.

## 0.6.0

### Minor Changes

- [#5](https://github.com/inflowpayai/inflow-cli/pull/5)
  [`2d56708`](https://github.com/inflowpayai/inflow-cli/commit/2d5670854392e0e7c6218ad327c6f9435ce971e1) Thanks
  [@nkavian](https://github.com/nkavian)! - Add Machine Payments Protocol (MPP) support.

  The CLI gains a new `mpp` command group — `pay`, `status`, `inspect`, `decode`, `cancel`, and `supported` — backed by
  new core flows (`mpp-pay`, `mpp-status`, `mpp-inspect`, `mpp-decode`, `mpp-cancel`, `mpp-supported`, and shared
  helpers). A `use-flow-exit` hook and `best-effort-cancel` util provide graceful cancellation on interrupt, and a
  programmatic MPP pay example is added to `@inflowpayai/inflow-core`. Also refreshes x402 flow internals, docs, plugin
  manifests, and the agentic-payments skill.

## 0.5.2

### Patch Changes

- [#2](https://github.com/inflowpayai/inflow-cli/pull/2)
  [`c1879a0`](https://github.com/inflowpayai/inflow-cli/commit/c1879a0a2a907ae469a779a5049996607cf0fef0) Thanks
  [@nkavian](https://github.com/nkavian)! - Fix CI test races and pnpm-only settings leaking into npm.
