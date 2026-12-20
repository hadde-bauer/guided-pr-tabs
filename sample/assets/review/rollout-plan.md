# Rollout plan — tiered cancellation fees

Staged rollout behind the `tiered_fees` flag.

## Stages

1. **Internal riders** (week 1) — compare fees against the old flat $5.50.
2. **10% of riders** in two cities (week 2).
3. **Everyone** (week 3), if refund tickets stay below 0.5% of trips.

## Watch

- Refund tickets per 1,000 cancellations
- Share of cancellations inside the free window
- Driver complaints about waived fees

> Roll back by turning off `tiered_fees`; refunds already issued are kept.

```json
{ "flag": "tiered_fees", "default": false }
```
