# Deploy to your VPS

Assumes a Linux VPS (Ubuntu/Debian) you can SSH into, and a domain or subdomain you control.

## 0. Before you start
- Point a DNS **A record** for your subdomain (for example `n8n.yourdomain.com`) to the VPS public IP. Wait a few minutes.
- On the VPS, allow only ports 22, 80 and 443 in the firewall.
- Install Docker on the VPS if it isn't there (https://docs.docker.com/engine/install/).

## 1. Copy the files
From your PC, copy the `deploy` folder to the server:

```powershell
scp -r deploy YOUR_USER@YOUR_VPS_IP:~/jobtracker
```

## 2. Configure
On the VPS:

```bash
cd ~/jobtracker
cp env.example .env
nano .env          # set DOMAIN, TZ and N8N_ENCRYPTION_KEY
```

Generate the encryption key with `openssl rand -hex 32` and paste it in `.env`. Save a copy of it in your password manager.

## 3. Start
```bash
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml logs -f n8n   # Ctrl+C to leave the logs
```

Open `https://YOUR_DOMAIN`. The first load can take a minute while Caddy gets the HTTPS certificate. Create the owner account with a strong password.

## 4. Google Cloud: add the new redirect address
In Google Cloud (project job-tracker) > Google Auth Platform > Clients > "n8n job tracker", add this under Authorized redirect URIs (keep the localhost one if you still use it):

```
https://YOUR_DOMAIN/rest/oauth2-credential/callback
```

Save. It can take a few minutes to apply.

## 5. Rebuild the workflows for the server (on your PC)
In `config.json` set `"n8nBaseUrl": "https://YOUR_DOMAIN"`, then:

```powershell
node build.js
```

## 6. Set up n8n on the server
Credentials don't move between n8n installs, so create them again on the server:
- **Gmail OAuth2 API** and **Google Sheets OAuth2 API**: same Client ID and secret, then Sign in with Google.
- **OpenRouter**: your API key.

Then import the 3 files from `workflows/` (one new workflow each), select the credentials in the red nodes, run the Gmail workflow once to test, and **Publish** them.

## 7. Turn off the local copy
Once the server works, stop the local one so emails aren't processed twice:

```powershell
docker compose down
```

## Maintenance
- Update n8n: `docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d`
- Back up the `n8n_data` volume and your `N8N_ENCRYPTION_KEY`.
- Google sign-in expires about every 7 days while the Google app is in "Testing". To stop that, publish the app (needs a home page and privacy policy link on your domain).
