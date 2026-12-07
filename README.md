# Job Application Tracker (n8n + Gmail + Google Sheets)

![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![n8n](https://img.shields.io/badge/n8n-workflows-EA4B71?logo=n8n&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

Tracks every job application automatically, and whether and when companies reply.

- **Applications are saved automatically** from confirmation emails (LinkedIn Easy Apply, Indeed, Workday, Greenhouse, Lever...) and from applications you **send by email** (your Sent folder).
- **Replies are matched** to the application (by Gmail thread, then by company name), with status and **days until reply**.
- **Every day at 9:00**, applications with no reply after 14 days become **Ghosted**.
- **Bookmarklet** (optional): one click on a job page saves it, for sites that send no confirmation email.

```
Gmail (Inbox + Sent) -> Filter job emails -> AI classify -> Read sheet -> Merge -> Write sheet
Schedule 9:00        -> Read sheet -> Find ghosted -> Write sheet
Bookmarklet click    -> Webhook -> Validate -> Read sheet -> Merge -> Write sheet -> "Saved"
```

## Sheet columns

| Column | Meaning |
|---|---|
| key | Normalized company name (used to match rows, don't edit) |
| company, role, source, job_url | What you applied for and where |
| status | Applied, Assessment, Interview, Rejected, Offer, Replied, Ghosted |
| applied_at | When you applied (UTC, `YYYY-MM-DD HH:mm`) |
| first_reply_at, reply_days | First reply from the company and how many days it took |
| last_update, last_subject | Latest email about this application |
| thread_ids | Gmail threads linked to the row (used for matching) |
| notes | e.g. "Reply received, but no application was tracked" |

## Setup (about 30 minutes, once)

### 1. Start n8n

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/), then in this folder:

```powershell
docker compose up -d
```

Open http://localhost:5678 and create your local n8n account.
Optional: create a `.env` file containing `TZ=Africa/Casablanca` (or your time zone) so the 9:00 check runs at your local time.

### 2. Create the Google Sheet

1. Create a new Google Sheet and rename the first tab to **Applications**.
2. File > Import > Upload `sheet-template.csv` > "Replace current sheet" (this creates the header row).
3. Copy the sheet's URL.

### 3. Configure and build

```powershell
node build.js
```

The first run creates `config.json` with a random secret. Open it and set:
- `sheetUrl`: the URL from step 2
- `llmUrl` / `llmModel`: the AI used to read emails (see "AI options" below)

Run `node build.js` again. It writes the 3 files in `workflows/` and `bookmarklet.txt`.

### 4. Google credentials (Gmail + Sheets)

1. Go to https://console.cloud.google.com, create a project.
2. APIs & Services > Library: enable **Gmail API** and **Google Sheets API**.
3. OAuth consent screen: External, add your own Google address as a test user.
4. Credentials > Create credentials > OAuth client ID > Web application.
   Authorized redirect URI: `http://localhost:5678/rest/oauth2-credential/callback`
5. In n8n: Credentials > New > **Gmail OAuth2** and **Google Sheets OAuth2**, paste the client ID and secret, click "Sign in with Google".

> **Important:** while the Google app is in "Testing" mode, Google expires the sign-in after about 7 days and the workflow stops. To avoid it, go to the OAuth consent screen and click **Publish app**. You will see an "unverified app" warning when signing in. That's fine for personal use (click Advanced > Continue).

### 5. AI credential (OpenRouter)

In n8n: Credentials > New > **OpenRouter** and paste your OpenRouter API key (it shows "Connection tested successfully").
For OpenAI or another provider instead, open the **Classify with AI** node and switch Authentication to Generic Credential Type > Header Auth (name `Authorization`, value `Bearer YOUR_KEY`).

### 6. Import and activate

1. In n8n: Workflows > Import from file, import the 3 files from `workflows/`.
2. Open each workflow and select the credentials on the nodes with a warning (Gmail, Google Sheets, Classify with AI).
3. Click **Execute workflow** once to test, then switch the workflow to **Active**.

New emails are checked every 5 minutes. Only emails that arrive after activation are processed. Past applications are not imported.

### 7. Bookmarklet (optional)

1. Show your bookmarks bar, right-click > Add page.
2. Name: `Save job`. URL: paste the whole content of `bookmarklet.txt`.
3. After applying on a site that sends no email, click **Save job** on the job page. A small window confirms "Saved to your job tracker".

The bookmarklet only works while n8n is running and the "Bookmarklet Capture" workflow is **Active** (it uses `/webhook/`, not `/webhook-test/`).

## AI options

| Option | config.json | Credential |
|---|---|---|
| OpenAI (default) | `llmUrl: https://api.openai.com/v1/chat/completions`, `llmModel`: a current model name from your OpenAI account | Header Auth with `Bearer sk-...` |
| Ollama (free, emails stay on your PC) | `llmUrl: http://host.docker.internal:11434/v1/chat/completions`, `llmModel: llama3.1` (or any model you pulled) | Header Auth with `Bearer ollama` (value is ignored) |
| Any OpenAI-compatible API (OpenRouter, Groq, Mistral...) | that provider's `/chat/completions` URL and model | Header Auth with its key |

With a cloud AI, the subject and first 3000 characters of job-related emails are sent to that provider. Other emails are filtered out before the AI step.

## Changing things

- Logic lives in `src/lib.js` (filter words, statuses, matching). After editing it, run `npm test` (tests + build), then re-import the workflow in n8n.
- Ghost delay, poll interval, sheet tab name: `config.json`, then `node build.js` and re-import.

## Troubleshooting

- **Nothing appears in the sheet:** open the workflow's Executions tab. If "Filter Job Emails" outputs 0 items, the email didn't look job-related; add words to `JOB_WORDS` in `src/lib.js`.
- **Two rows for the same company:** the AI wrote the company name differently (e.g. "Acme" vs "Acme Group Morocco"). Fix the `key` cell of one row to match the other and delete the duplicate.
- **Stopped working after a week:** Google sign-in expired. See the note in step 4.
- **Execution is red at "Classify with AI" or "Parse Classification":** the AI call failed (wrong key, model name or URL). Fix the credential or `config.json`, then open the failed execution and click **Retry** so those emails are not lost.
- **Sent applications show as replies:** open a "Gmail Sent" execution and check its output has `labelIds` containing `SENT`. That's how the workflow tells sent from received emails.

## Limits

- One row per company: a second application to the same company updates the existing row.
- Past applications (before activation) are not imported.

## Project structure

| Path | What it is |
|---|---|
| `src/lib.js` | All the logic: email filtering, AI parsing, matching, ghost detection |
| `build.js` | Generates the n8n workflows, bookmarklet and extension defaults from `src/lib.js` + `config.json` |
| `extension/` | Chrome extension to save a job page in one click |
| `test/` | Unit tests and a simulation of the generated workflows (`npm test`) |
| `deploy/` | Production setup on a VPS (Docker Compose + Caddy for HTTPS), see `deploy/DEPLOY.md` |

Generated files (`workflows/`, `bookmarklet.txt`, `extension/defaults.json`) and `config.json` contain your secret and are not committed.

## License

[MIT](LICENSE)
