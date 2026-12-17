---
'@inflowpayai/inflow': patch
'@inflowpayai/inflow-core': patch
---

Use SDK validation for Offering searches and preserve actionable selector guidance in direct and federated results.
Retain earlier matches and counts alongside a failed continuation and bound retries for transient discovery reads.
Filter Directory results by resource type and advertised trust, select root Collections and filter discovery by trust.
Save complete OpenAPI responses atomically, including HTTP error bodies, preserving existing files on write failure.
