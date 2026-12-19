# Resume Blaster — Job Search & Outreach Workspace

A self-hosted job application and recruiter outreach workspace for technology internships, early-career roles, remote opportunities and company hiring drives. It combines live opportunity discovery with Gmail outreach, response tracking and application management in one dashboard.

## What the application does

| Workspace | Function |
| --- | --- |
| AI Autopilot | Discovers hiring contacts, validates recipients and runs resumable multi-account outreach. |
| PDF Campaign | Extracts contacts from uploaded PDFs, prepares personalized messages and sends selected applications. |
| Opportunity Radar | Scans Mumbai-area tech internships, jobs and upcoming walk-in drives, with links to the source or application page. |
| Foreign Targets | Browse international companies and target remote and global technology roles. |
| Inbox Radar | Synchronizes configured Gmail inboxes, classifies recruiter replies, assessments, interviews and automated responses. |
| Follow-up Queue | Shows follow-up eligibility and excludes candidates who have replied or bounced. |
| Bounce Cleanup | Reviews and reconciles delivery failures, manages suppression and provides an audit history of cleanup. |
| Tata Trust | Tracks relevant incoming replies and surfaces new alerts. |

### Dynamic Gmail sender management

Add, update or remove a sender from the AI Autopilot dashboard. The number of accounts is configurable through the UI. The backend verifies Gmail credentials before saving a new account, encrypts locally added app passwords and makes each active account available to the sending engine.

- New senders default to 100 messages per day, configurable from 1 to 150 per sender.
- Environment-configured accounts default to 150 messages per day unless a limit is specified.
- Daily campaign capacity is calculated from the sum of active sender limits. The current regional allocation is approximately 5/6 India and 1/6 foreign targets.
- For example, four accounts configured for 150 each provide an application cap of 600 messages per day (500 India and 100 foreign).
- Sender rotation skips disabled, capped and provider-limited accounts. The engine can wake when new sender capacity becomes available.
- Removing a sender removes its stored credential and prevents further dispatch through the removed account.
- A Gmail sending-limit response triggers a per-account 24-hour hold, persists the hold across restarts and allows remaining eligible senders to continue. The dashboard displays provider limits separately from application quotas.

The configured limits are application ceilings. Gmail can impose lower temporary limits, and actual send counts depend on eligible leads and provider responses.

### Opportunity Radar

Use **Scan Mumbai** to launch live searches for technical roles in Mumbai and the metropolitan region, including Andheri, Goregaon, Dadar, Kurla, Ghatkopar, Powai, Navi Mumbai and Thane.

- Searches public job boards, company career pages, ATS listings and walk-in announcements.
- Separates walk-in drives from online opportunities through hiring-mode filters.
- Walk-in results require an actionable date within the current five-day look-ahead window and a Mumbai-region location.
- Prioritizes direct company or ATS application links where available, with source links for listings and announcements.
- Filters closed, expired and irrelevant results, and supports saving opportunities and tracking application status.
- Uses parallel Tavily searches and bounded enrichment requests for a responsive Mumbai scan. The number of credits consumed varies with the requests made. Search coverage, results and duration depend on the available sources and API limits.

### Outreach and delivery handling

- Continuous dispatch is the default, with a batch size of 60 and a zero-minute scheduled break. Configurable cooldowns, pause, resume and stop are supported.
- The engine persists campaign state and uses shared outreach claims and historical delivery records to prevent overlapping applications across accounts.
- Recipient validation includes address syntax, DNS routing checks and optional third-party mailbox verification.
- SMTP acceptance records acceptance by the mail provider. A later delivery notice can update the delivery result.
- Inbox synchronization reconciles later bounce notifications, records failed delivery and suppresses unsuitable addresses.
- The cleanup workflow distinguishes clear delivery failures from messages that need review and retains an audit trail.
- Resume selection and frozen application templates are managed through the campaign configuration and document vault.

### Dashboard and access

The responsive workspace includes live counters, sender status cards, campaign logs, inbox views, application tracking and a resume preview. Choose from seven themes — Cobalt, Dark, Forest, Amazon, Flipkart, Meta and Sand. The browser remembers the selected theme.

The default installation opens the local workspace directly. Optional owner signup, sign-in and API access protection can be enabled through configuration.

## Quick start

### Requirements

- Node.js 18 or newer and npm (Node.js 20 or newer recommended).
- One or more Gmail accounts with two-step verification and app passwords for live outreach or inbox operations.
- A PDF resume for outgoing applications.
- A Tavily API key for the full live Opportunity Radar search. Mumbai scans can also use supported public boards. Gemini keys are optional for supported AI discovery workflows.

### Installation

```powershell
git clone https://github.com/ketan223/mail.git
cd mail
npm --prefix backend ci
Copy-Item backend/.env.example backend/.env
```

Set the credentials in `backend/.env`, or leave Gmail credentials blank and connect senders using the dashboard. Remove unused placeholder values from the example file before starting.

```dotenv
PORT=5000
WORKSPACE_AUTH_ENABLED=false
WORKSPACE_MANUAL_START=true

# Optional environment-configured Gmail sender
GMAIL_USER_1=
GMAIL_APP_PASSWORD_1=
GMAIL_DAILY_LIMIT_1=150

# Live search and optional AI discovery
TAVILY_API_KEY=
GEMINI_API_KEY_1=

# Optional third-party mailbox verification
EMAIL_VERIFICATION_PROVIDER=none
EMAIL_VERIFICATION_API_KEY=
```

Additional initial Gmail accounts can use numbered variables `GMAIL_USER_2`, `GMAIL_APP_PASSWORD_2`, `GMAIL_DAILY_LIMIT_2`, and so on. Tavily also supports numbered keys such as `TAVILY_API_KEY_1`.

| Setting | Purpose |
| --- | --- |
| `PORT` | HTTP port, default `5000`. Set `5050` to use the existing local workspace URL. |
| `WORKSPACE_AUTH_ENABLED` | Enable optional owner registration and sign-in when `true`. |
| `WORKSPACE_MANUAL_START` | When `true`, loads saved campaigns paused and disables the recurring inbox/cleanup daemon. |
| `TAVILY_VERIFICATION_MODE` | Controls Tavily lead verification mode. The default is `strict`. |
| `EMAIL_VERIFICATION_PROVIDER` | Optional `abstract`, `zerobounce` or `hunter` provider. The default is `none`. |

Start the application from the repository root.

```powershell
npm --prefix backend start
```

Open [http://localhost:5000](http://localhost:5000) (or your configured port). Express serves the API and frontend from the same process.

### First campaign

1. Open **AI Autopilot** and add your Gmail accounts using their email addresses and app passwords.
2. Set the sender limits and verify Gmail connectivity.
3. Review the selected resume, message and campaign settings.
4. Use dry-run mode to validate the queue without dispatching emails.
5. Start or resume outreach when ready. Watch the sender counters, campaign status and live logs.
6. Open **Inbox Radar** to review responses and **Bounce Cleanup** to inspect failed deliveries.
7. Open **Opportunity Radar** independently to scan, save and apply to current listings.

To enable owner authentication, set `WORKSPACE_AUTH_ENABLED=true`, restart and complete owner signup on the login page.

## Technology and architecture

- **Frontend:** HTML, CSS and vanilla JavaScript with browser-side polling and local theme preferences.
- **Backend:** Node.js and Express REST endpoints, Nodemailer SMTP, Gmail IMAP, Mailparser, Multer and PDF Parse.
- **Search:** Tavily Search and Extract, public hiring boards, ATS sources and optional Gemini-assisted discovery.
- **Persistence:** Local JSON state, contact directories, partitioned delivery history, outreach claims and encrypted sender credentials.

```text
Browser dashboard
      |
      v
Express API (backend/server.js)
      |-- Campaign engine --> validation + deduplication --> Gmail SMTP
      |-- Sender accounts --> encrypted local credential store
      |-- Inbox / delivery reconciliation --> Gmail IMAP
      |-- Opportunity Radar --> Tavily + public hiring boards / ATS
      |-- Local state, history, suppression and application tracking
```

## Repository layout

```text
mail/
├── README.md
├── MASTER_UPGRADE_BLUEPRINT_FOR_AI.md
├── LOCKED_EMAIL_TEMPLATES.json
├── backend/
│   ├── server.js
│   ├── .env.example
│   ├── config/              # Frozen application templates
│   ├── data/                # Contact directories and local runtime state
│   ├── services/            # Sender accounts, outreach, search and inbox services
│   ├── scripts/             # Discovery and maintenance utilities
│   └── tests/               # Automated regression tests
├── frontend/
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   ├── workspace.css
│   ├── auth.html
│   └── auth.js
└── mcp-server/              # Optional MCP integration
```

See [the current architecture and maintenance guide](MASTER_UPGRADE_BLUEPRINT_FOR_AI.md) for service boundaries, API routes and state behavior.

## Common API operations

| Method | Endpoint | Operation |
| --- | --- | --- |
| GET | `/api/health` | Application health |
| GET / POST | `/api/senders` | List or add senders |
| PATCH / DELETE | `/api/senders/:id` | Update limit or remove sender |
| POST | `/api/autonomous/start` | Start autonomous campaign |
| POST | `/api/autonomous/pause`, `/api/autonomous/resume` | Pause or resume campaign |
| POST | `/api/autonomous/stop` | Stop campaign |
| GET | `/api/autonomous/status` | Current progress and limit reason |
| POST | `/api/opportunities/hiring-drives/scan` | Scan current opportunities |
| GET | `/api/opportunities/hiring-drives` | Read the saved scan |
| GET | `/api/inbox/responses` | Inbox response list |
| POST | `/api/inbox/sync` | Synchronize inboxes |
| GET | `/api/bounces/preview` | Review delivery failures |
| GET | `/api/follow-ups` | Follow-up queue |

## Testing

```powershell
npm --prefix backend test
```

The suite covers recipient validation, email decoding and classification, inbox behavior, delivery reconciliation, hiring-drive freshness, owner authentication, sender capacity, duplicate outreach and follow-up eligibility.

## Local data and privacy

Keep `backend/.env`, app passwords, API keys, sender credential storage, owner state, campaign history, inbox contents and personal documents private. Runtime data lives in the local workspace. Back up local sender storage together with its encryption key when migrating an installation. The sample environment configuration contains placeholders only.

The project is designed for a local operator workspace. External hosting requires deployment-specific access controls, persistent storage, HTTPS and an appropriate credential management setup.
