---
name: zero-downtime-deploy
disable-model-invocation: true
description: |
  Zero-downtime deployment strategies and automation: blue-green, rolling, and canary
  deployments with Nginx upstream switching, symlink-based atomic deploys, rsync
  deploy scripts, GitHub Actions SSH deploy workflows, health check polling, and
  rollback runbooks.

  USE WHEN:
  - Implementing blue-green deployment with Nginx upstream swapping
  - Writing a production deploy script with symlink-based atomic release management
  - Configuring canary traffic splitting with Nginx split_clients
  - Setting up a GitHub Actions workflow that deploys via SSH with health check polling
  - Writing or testing a rollback runbook
  - Planning database migration strategy alongside zero-downtime deploys

  DO NOT USE FOR:
  - Kubernetes rolling updates and canary with Argo Rollouts (use the kubernetes skill)
  - Container image building and registry management (use the docker skill)
  - Cloud-specific deployment (AWS CodeDeploy, GCP Cloud Deploy — use the cloud skill)
  - Frontend-only CDN cache invalidation strategies
allowed-tools: Read, Grep, Glob, Write, Edit, Bash
---

# Zero-Downtime Deployment — Strategies and Automation

## Reference Files

Detailed reference material lives in sibling files — read only when the task needs it:

- [quick-ref/blue-green.md](quick-ref/blue-green.md) — blue-green concept, Nginx upstream config and swap script; read when implementing blue-green.
- [quick-ref/deploy-scripts.md](quick-ref/deploy-scripts.md) — Capistrano-style layout + rsync/symlink deploy script and the GitHub Actions deploy workflow; read when writing the deploy script or CI pipeline.

## Strategy Comparison

| Strategy | Traffic Shift | Rollback Speed | Cost | Risk |
|----------|--------------|----------------|------|------|
| Blue-Green | Instant (upstream or DNS swap) | Instant (swap back) | 2x infrastructure | Low — old version ready |
| Rolling | Gradual (instance by instance) | Medium (redeploy previous) | 1x infrastructure | Medium — mixed versions briefly |
| Canary | Percentage-based | Near-instant (drop to 0%) | 1x + small canary fleet | Low — small blast radius |

Choose based on: infrastructure cost tolerance, rollback requirements, and whether users can tolerate seeing mixed versions during deploy.

---

## Rolling Deployment

Nginx upstream with `max_fails` for automatic routing around unhealthy instances:

```nginx
upstream app {
    server 127.0.0.1:3000 max_fails=3 fail_timeout=30s;
    server 127.0.0.1:3001 max_fails=3 fail_timeout=30s;
    server 127.0.0.1:3002 max_fails=3 fail_timeout=30s;
    keepalive 32;
}
```

Rolling update loop:
```bash
#!/bin/bash
# Rolling update: restart each instance sequentially
APP_INSTANCES=(myapp@3000 myapp@3001 myapp@3002)
HEALTH_URL="http://127.0.0.1"

for INSTANCE in "${APP_INSTANCES[@]}"; do
    PORT=${INSTANCE##*@}
    echo "Restarting $INSTANCE..."
    sudo systemctl restart "$INSTANCE"

    echo "Waiting for $INSTANCE to become healthy..."
    for i in $(seq 1 30); do
        if curl -fsS --max-time 2 "${HEALTH_URL}:${PORT}/health" > /dev/null 2>&1; then
            echo "$INSTANCE is healthy after ${i}s"
            break
        fi
        sleep 1
    done

    if ! curl -fsS --max-time 2 "${HEALTH_URL}:${PORT}/health" > /dev/null 2>&1; then
        echo "ERROR: $INSTANCE failed health check — stopping rolling update"
        exit 1
    fi

    echo "$INSTANCE healthy — continuing to next instance..."
    sleep 2   # Brief pause between restarts
done

echo "Rolling update complete"
```

---

## Canary Deployment

Route a percentage of traffic to the new version using Nginx `split_clients`:

```nginx
# Hash on client IP for sticky routing (same user always sees same version)
split_clients "${remote_addr}" $upstream_pool {
    10%     canary;   # 10% to new version
    *       stable;   # 90% to current version
}

upstream stable {
    server 127.0.0.1:3000;
    keepalive 32;
}

upstream canary {
    server 127.0.0.1:3001;
    keepalive 32;
}

server {
    location / {
        proxy_pass http://$upstream_pool;
    }
}
```

Adjust percentage by editing the `split_clients` block and reloading Nginx. Monitor error rate and latency in Grafana before increasing canary percentage. To promote canary to 100%: replace `stable` backend with canary code and set `*` to the stable upstream.

---

## Rollback Runbook

```
# ROLLBACK RUNBOOK — Production Deploy Rollback
# Trigger: health check failing post-deploy, error rate spike, user reports

## Step 1: Detect and Confirm Problem
  - [ ] Check Grafana: error rate, response time, 5xx count
  - [ ] Check application logs: journalctl -u myapp --since "5 minutes ago"
  - [ ] Confirm: problem started after deploy, not before

## Step 2: Immediate Mitigation (choose one)

  Option A — Symlink rollback (< 30 seconds):
    sudo /opt/scripts/deploy.sh --rollback

  Option B — Blue-green swap back (< 10 seconds):
    sudo /opt/scripts/blue-green-swap.sh blue

  Option C — Manual symlink swap:
    PREVIOUS=$(ls -t /var/www/myapp/releases | sed -n '2p')
    ln -sfn "/var/www/myapp/releases/$PREVIOUS" /var/www/myapp/current
    sudo systemctl restart myapp

## Step 3: Verify
  - [ ] curl https://example.com/health → 200 OK
  - [ ] Check Grafana: error rate returning to baseline
  - [ ] Check application logs: no new errors

## Step 4: Communicate
  - [ ] Post in #incidents: "Rolled back deploy at HH:MM — investigating root cause"
  - [ ] Update status page if customer-visible

## Step 5: Root Cause and Post-Mortem
  - [ ] Identify what caused the failure (diff the two releases)
  - [ ] Fix the issue in a branch
  - [ ] Add test coverage for the bug
  - [ ] Re-deploy after thorough testing
  - [ ] Write 5-minute post-mortem (what happened, why, what we changed)
```

---

## Environment Management

Secrets and environment configuration must never live in the repository.

### Systemd EnvironmentFile

`/etc/systemd/system/myapp.service`:
```ini
[Unit]
Description=My Application
After=network.target

[Service]
Type=simple
User=myapp
WorkingDirectory=/var/www/myapp/current
EnvironmentFile=/var/www/myapp/shared/.env
ExecStart=/usr/bin/node /var/www/myapp/current/dist/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

`/var/www/myapp/shared/.env` (`chmod 640`, owned by `myapp:myapp`):
```env
NODE_ENV=production
DATABASE_URL=postgresql://user:pass@localhost:5432/myapp_prod
REDIS_URL=redis://localhost:6379
SECRET_KEY=very-long-random-secret
```

Inject from CI secrets (never commit):
```bash
# In GitHub Actions — write .env from secrets before rsync
cat > /tmp/myapp.env <<EOF
NODE_ENV=production
DATABASE_URL=${{ secrets.DATABASE_URL }}
SECRET_KEY=${{ secrets.SECRET_KEY }}
EOF
scp /tmp/myapp.env deploy@server:/var/www/myapp/shared/.env
```

---

## Database Migration Strategy

### Expand/Contract (Forward-Only) Pattern

Zero-downtime migrations require that new code and old code can run against the **same database schema** simultaneously.

| Phase | Schema Change | Code |
|-------|--------------|------|
| **Expand** | Add new column/table (nullable or with default) | Both old and new code work |
| **Deploy** | Roll out new code | New code uses new column |
| **Contract** | Remove old column/table (old code no longer running) | Cleanup migration |

**Safe live changes (additive-only):**
- Adding a nullable column
- Adding a column with a DEFAULT value
- Creating a new table
- Adding an index CONCURRENTLY (Postgres): `CREATE INDEX CONCURRENTLY idx_name ON table(col)`

**Unsafe live changes (require maintenance window or expand/contract):**
- Renaming a column or table
- Dropping a column
- Adding a NOT NULL column without DEFAULT
- Adding a unique constraint (locks table)
- Changing a column type

```bash
# Postgres: create index without locking the table
psql -c "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_email ON users(email);"
```

---

## Anti-Patterns

| Anti-Pattern | Problem | Fix |
|--------------|---------|-----|
| Deploy directly to production without staging | No validation that new version works before users see it | Always deploy to staging first; run smoke tests |
| No health check after deploy | Failed deploy discovered by users, not monitoring | Poll `/health` endpoint in deploy script; auto-rollback on failure |
| Migrations that break old code | During rolling deploy, old pods crash against new schema | Use expand/contract: deploy backward-compatible schema first, then new code |
| No rollback plan | Incident duration extends while team figures out how to revert | Test rollback on staging quarterly; keep rollback script in deploy pipeline |
| Storing secrets in deploy script or repository | Credential exposure in git history | Use `EnvironmentFile` in systemd; inject secrets from CI environment |
| Running database migrations in the deploy script (blocking) | Long-running migration holds deploy and may hold table lock | Run migrations separately before code deploy; use `CREATE INDEX CONCURRENTLY` |
| Single `latest` tag for Docker images | Previous version destroyed — rollback requires rebuild | Tag images with git SHA: `myapp:abc1234`; keep last N images |
| No concurrent deploy protection | Two deploys in parallel corrupt release directory | Use `concurrency: group: production-deploy` in GitHub Actions |
| Deploying without draining connections from old version | In-flight requests to old instance are killed mid-response | Add `SIGTERM` handler to app; configure systemd `TimeoutStopSec=30` |

---

## Troubleshooting

| Symptom | Likely Cause | Diagnostic & Fix |
|---------|--------------|------------------|
| Health check never passes after deploy | App crashes on startup, wrong port, or missing env var | `journalctl -u myapp -n 50`; check port with `ss -tlnp`; verify `.env` file readable |
| Symlink swap race (two deploys collide) | Concurrent deploys overwrite each other's `current` link | Add `concurrency` group in CI; use deploy lock file (`flock`) |
| SSH key not found in CI | Secret not set, or wrong secret name | Check GitHub Actions secrets tab; test with `echo "${{ secrets.DEPLOY_SSH_KEY }}" | wc -c` |
| `rsync: connection unexpectedly closed` | SSH auth failure or server unreachable | Test manually: `ssh -i key deploy@host 'echo ok'`; check `known_hosts` |
| Database migration fails mid-deploy | Migration error, constraint violation, or timeout | Roll back migration manually; restore from pre-deploy backup if data corrupted |
| `sudo: /opt/scripts/deploy.sh: command not found` | sudo PATH doesn't include script directory | Use full absolute path in sudoers; verify script exists at that path |
| Old release not cleaned up; disk fills up | `KEEP_RELEASES` cleanup not running or failing | `ls -lt /var/www/myapp/releases`; run cleanup manually; check deploy script exit code |
| Nginx returns 502 after upstream swap | New backend not ready, or upstream block misconfigured | `nginx -t`; check upstream port is listening (`ss -tlnp`); check Nginx error log |
| `ln -sfn` doesn't update symlink | Target directory doesn't exist, or path typo | `ls -la /var/www/myapp/current`; verify RELEASE_DIR was created successfully |
| Rollback deploys same broken version | Most recent and second-most-recent releases are both broken | Check release list: `ls -lt releases/`; manually point to an older known-good release |
