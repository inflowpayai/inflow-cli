---
'@inflowpayai/inflow': minor
---

Add one-time Stripe Link payments to MPP. Production creates live spend requests and Sandbox uses Link test mode. The
CLI lists Stripe as an explicit Link option, uses the existing MPP polling flags and payment states, and returns
structured status, fetch, and cancel actions. The payment token goes directly to the seller, never to command output.
