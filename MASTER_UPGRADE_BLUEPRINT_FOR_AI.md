# Resume Blaster — Current Architecture and Maintenance Guide

This guide describes the current local Node.js application and its operational behavior. The [main README](README.md) contains installation and user-facing instructions.

## Application boundaries

The Express process in `backend/server.js` hosts the browser workspace, REST API, campaign engine and periodic inbox synchronization. The frontend uses vanilla JavaScript and polls API endpoints for progress. Services handle separate responsibilities and persist local state under `backend/data/`.

| Area | Primary implementation |
| --- | --- |
| Workspace navigation, themes, sender controls and campaign views | `frontend/index.html`, `frontend/app.js`, `frontend/workspace.css`, `frontend/styles.css` |
| Campaign execution and scheduling | `backend/server.js` |
| Sender storage, per-account limits and reservations | `backend/services/senderAccounts.js` |
| Historical duplicate checks and persistent outreach claims | `backend/services/outreachDeduplication.js`, `backend/services/sentLogManager.js`, `backend/services/deliveryHistory.js` |
| Recipient validation and suppression | `backend/services/emailValidator.js`, `backend/services/suppressionService.js` |
| Lead discovery and location-specific templates | `backend/services/aiCompanyDiscovery.js`, `backend/services/locationRouter.js`, `backend/services/leadExtractor.js`, `backend/config/frozen_templates.js` |
| Live opportunity discovery | `backend/services/hiringDriveRadar.js`, `backend/services/tavilySearchService.js`, `backend/services/publicHiringBoards.js`, `backend/services/technicalOpportunityDiscovery.js` |
| Gmail inbox synchronization and classification | `backend/services/inboxTracker.js`, `backend/services/emailClassifier.js`, `backend/services/emailContentCleaner.js`, `backend/services/inboxSnapshot.js` |
| Delivery failure reconciliation and cleanup | `backend/services/deliveryNotices.js`, `backend/services/recordDeliveryFailure.js`, `backend/services/bouncePurgeService.js` |
| Referral processing and targeted reply alerts | `backend/services/referralRerouteService.js`, `backend/services/tataTrustWatcher.js` |
| Owner access and follow-up planning | `backend/services/workspaceAuth.js`, `backend/services/workspacePlanning.js` |

## Campaign execution

```text
Lead queue or manual selection
    -> Contact history and suppression checks
    -> Recipient validation
    -> Reserve an eligible sender
    -> Build message and attach selected PDF
    -> Reserve persistent outreach claim
    -> Verify sender remains available and send through Gmail SMTP
    -> Record accepted, rejected or uncertain outcome
    -> Update campaign status and counters
```

### Capacity and lifecycle

- Each enabled account contributes its configured daily limit (1–150) to the aggregate cap. Existing environment accounts default to 150 and UI-added accounts default to 100.
- `campaignLimits()` allocates approximately one sixth of the aggregate quota to foreign outreach and the remainder to India.
- The default batch is 60 with no scheduled inter-batch cooldown. When configured, a cooldown produces a scheduled next batch. Eligible leads and provider availability determine actual throughput.
- `senderRotation()` reserves available slots, skips unavailable senders and releases each reservation after the send attempt.
- The engine persists its payload metadata, status, queue, progress, limit reason and scheduling information in campaign state.
- When all local or provider capacity is exhausted, the engine records the corresponding reason. A periodic capacity check and sender changes can wake eligible campaigns.
- `WORKSPACE_MANUAL_START=true` restores saved campaigns paused and disables automatic periodic mailbox sync. Owner authentication is independently controlled by `WORKSPACE_AUTH_ENABLED`.

### Adding and removing accounts

`POST /api/senders` verifies Gmail SMTP credentials before adding the account. The store encrypts locally added credentials and keeps the associated key local. `PATCH /api/senders/:id` changes account capacity. `DELETE /api/senders/:id` removes credentials and makes stale reservations fail their availability check. The API summary exposes sender identity, counters, active status and applicable provider hold, while keeping app passwords private.

### Gmail limits and delivery

The daily limit specified in the application is an upper bound. Gmail can reject dispatch before a sender reaches it. A recognized provider daily-limit error persists a 24-hour hold for that sender. Remaining eligible accounts can continue, and the affected contact is requeued if dispatch was explicitly rejected.

Persistent outreach claims distinguish successful SMTP acceptance, explicit rejection and uncertain transport outcomes. Explicit rejection can release the claim for a safe retry. An uncertain post-dispatch result retains its claim to reduce duplicate applications. Later bounces are reconciled against delivery records, and a bounce cleanup should preserve that historical deduplication evidence.

Preflight DNS and optional mailbox verification reduce avoidable failures. Mailbox availability, final delivery and recruiter responses depend on external mail systems.

## Opportunity Radar

The active scan endpoint is `POST /api/opportunities/hiring-drives/scan`. It accepts a hiring scan mode (`mumbai`, `walkin` or `online`) and returns saved, actionable results. The corresponding GET endpoint retrieves results and filters expired listings. Concurrent scans of the same mode are guarded.

The Mumbai scan issues several parallel basic-depth Tavily queries covering local tech roles, ATS pages and walk-in announcements. Public hiring board reads run alongside search. Further extraction of incomplete sources is time-bounded. Results are normalized and classified into role and hiring mode, location, source URL, application link, date and other available evidence.

Walk-in listings require a date in the current five-day look-ahead window and a recognized Mumbai metropolitan location. Online listings use the available application and freshness evidence. Search coverage and availability can vary by API quota, source uptime and how much information each employer publishes. The frontend presents the resulting listings and provides save and application status tracking.

## Inbox, alerts and cleanup

The periodic mailbox routine runs every 30 seconds when manual-start mode is disabled, and prevents overlapping execution. The dashboard also provides an on-demand inbox sync. The synchronizer parses messages, associates them with the receiving account, classifies recruiter responses and detects delivery notices. Snapshot and alert state help avoid repeated notifications for previously seen messages.

Delivery notice processing records failed recipients and maintains suppression state. Bounce Cleanup offers preview, review, purge history and separate trash operations. Follow-up planning consults delivery history and inbox replies to exclude inappropriate follow-ups. Referral processing shares sender reservations and outreach claims with the campaign engine.

## Local persistence

| Location | Responsibility |
| --- | --- |
| `backend/data/sender-accounts/` | Encrypted sender credentials, account overrides and provider-limit state |
| `backend/data/workspace-owner.json` | Optional owner registration state |
| `backend/data/outreach-claims/` | Accepted and in-progress outreach identities |
| `backend/data/campaign_state.json` | Saved campaign metadata, counters, queue and scheduling |
| `backend/data/sent_log.json`, `sent_logs/`, `success/`, `failed/` | Delivery history and partitioned send records |
| `backend/data/suppression_list.json` | Suppressed recipients |
| `backend/data/inbox_responses.json`, `classified_replies.json` | Local inbox and response data |
| `backend/data/hiring_radar_*.json` | Cached hiring scans |
| `backend/data/saved_opportunities.json`, `applied_opportunities.json` | Application tracking |

Contact directories serve as discovery inputs. Runtime files are created during normal operation as needed. Keep credentials, mail content, local delivery records and personal documents private. Local sender backups need their associated encryption key to remain usable.

## Verification and maintenance

From the repository root, run `npm --prefix backend test` before publishing changes. The suite includes these regression areas:

- Email syntax, DNS routing and suppression.
- Email decoding, classification and inbox snapshots.
- Delivery reconciliation and protection of historical outreach records.
- Concurrent duplicate prevention and uncertain SMTP outcomes.
- Sender configuration, dynamic rotation, removal and persisted provider limits.
- Opportunity freshness, location and date filtering.
- Owner authentication and follow-up eligibility.

For local operational verification, start the server with `WORKSPACE_MANUAL_START=true`, test health and sender summaries, then use the dashboard dry-run before intentionally dispatching a campaign. Tavily-backed searches require a configured search key. Mumbai scans can also read supported public boards. A live Gmail send requires valid authorized sender credentials and eligible recipients.

When changing campaign behavior, exercise the normal manual, autonomous and referral entry points. Preserve persistent deduplication and delivery reconciliation across restarts and retries. Treat local state files and credentials as durable user data during maintenance.
