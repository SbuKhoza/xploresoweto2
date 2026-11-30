# Retention and cleanup (implemented in `poiSweep`, every 6 h; recommendations to confirm)
| Data | Retention | Mechanism |
|---|---|---|
| Pending uploads (`poi-pending`) | 24 h | sweep deletes; also deleted at submission |
| Published notice + public photos | until expiry (default 30 d, 7–90) or earlier removal | sweep expires (also notices with no usable expiry: fail-safe) |
| Review photos of closed reports (rejected/resolved/withdrawn/expired) | 90 d after closure | sweep purges images, keeps the record |
| Private submission records | **recommend 12 months after closure, then delete or anonymise** (not automated; needs a decision) | manual / future job |
| Safety reports | 180 d | `expireAt` + sweep |
| Removal requests | 365 d | `expireAt` + sweep |
| Daily counters | 3 days | `expireAt` + sweep |
| Audit log | existing policy | – |
Wanted notices past `expiresAt` are set `listable: false` (the only automated change ever made to a wanted notice).
