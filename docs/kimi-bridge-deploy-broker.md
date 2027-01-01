# Broker trusted Git/Forgejo e Deploy Docker per `kimi-bridge`

Specifica di integrazione **server-side** da applicare nella repository `server-config` su VPS Hetzner
(`167.235.140.43`), in una sessione separata e dopo revisione umana.

> **Stato di questo documento:** nessuna modifica è stata applicata al server di produzione durante la
> realizzazione dei MCP. Il contesto sullo stato live (reti, DNS, ACL di dockgate, policy Squid, path,
> permessi, layout di `finance-assistant`) proviene dall'analisi live del `2027-01-01` fornita in input.
> I client MCP descritti qui sono stati implementati e testati nella `dev-suite`; prima del deploy del
> broker su `server-config` verificare i punti segnati come **[VERIFICA LIVE]** sul filesystem/compose
> corrente (in particolare `/srv/issue-bot-src/deploy_agent.py` e `deploy_handler.py`, non riletti live
> in questa sessione).

---

## 1. Perché questo design elimina i fallimenti osservati

Nella sessione fallita di ~9 minuti l'agente nell'istanza `finance` ha dovuto aggirare quattro muri che
questa architettura rimuove **alla radice**, senza indebolire alcun perimetro:

| Problema osservato | Causa strutturale | Soluzione del design |
|---|---|---|
| MCP `server-mgmt` non parte in container Linux | Path Windows `C:/...` committato, `uv run` prova a scaricare Python 3.15 da GitHub | MCP dev-suite solo **Node 22 + bundle esbuild self-contained** (`node .mcp-servers/<nome>/dist/index.js`), nessun `uv` né Python |
| `git push` via SSH fallisce (`forgejo:22` non risolve) | Rete `kimi-finance` non raggiunge `forgejo`, nessuna chiave SSH, token admin usato a mano in un container usa-e-getta | Il **broker** è su una rete in comune con `forgejo` (`kimi-net`), raggiunge `http://forgejo:3000` e pusha con token Forgejo **scoped per singolo repo**, custodito solo su host |
| `origin/main` resta falsamente `[ahead 1]` | Push fatto da container esterno, refs locali non aggiornate | Il broker pusha (o sincronizza) sullo **stesso repository bind-mounted** e aggiorna `refs/remotes/origin/<branch>` (`update-ref` + fetch refspec) solo dopo verifica `ls-remote` |
| Deploy impossibile da sandbox (`/host/srv` illeggibile, `BUILD=0`, `down`/`build` vietati da dockgate, `.env` 0600 root) | Docker build e credenziali stack non possono stare nell'istanza | Solo il **broker trusted** monta `/var/run/docker.sock` e `/srv` (stesso path dell'host), esegue build/compose/health/rollback con script pinnato |
| Bypass sandbox (`alpine --user 0` con `docker.sock` montato) | Mancanza di un percorso ufficiale | Nessun socket Docker e nessun token Forgejo nell'istanza; nell'istanza c'è solo il client stdio che chiama HTTP al broker |

Commit locali nel workspace li continua a fare l'agente con `git` normale (con `git -c safe.directory=<path>`
se serve, mai `git config --global`). Push e deploy passano dal broker.

### Principi non negoziabili rispettati

- Nessun socket Docker grezzo né socket-proxy scrivibile nelle istanze di progetto (né nei loro child process MCP).
- Nessun token Forgejo admin (`/root/.forgejo-admin-token`) o chiave privata SSH nei container delle istanze.
  Il token admin root non viene montato nemmeno nel broker: serve **una sola volta sull'host** per provisioning
  (sezione 5) e poi non viene usato a runtime.
- Token Forgejo con scope minimo `write:repository`, utente/token dedicato per singolo repository, file
  `0600 root:root` sul filesystem host. Passati a `git` solo via `GIT_ASKPASS` temporaneo pulito in `finally`,
  mai in URL, mai in `.git/config`, mai in argv, mai in log.
- `git` chiamato sempre con `-c safe.directory=<path>` per singola invocazione: nessuna scrittura su
  `/home/kimi` (read-only) e nessun `git config --global`.
- Nessuna modifica a `dockgate`, `kimi-bridge-gate`, `kimi-bridge-socket-proxy`, Squid o router Traefik.
  Il broker **non** viene pubblicato da Traefik e **non** espone porte sull'host.

---

## 2. Topologia di rete e isolamento

### 2.1 Raggiungibilità senza compromettere l'isolamento tra istanze

Ogni istanza `kimi-bridge-<svc>` vive sulla propria rete `kimi-<svc>`, con `read_only: true`, `uid=1000:1000`,
`HOME=/tmp`, `KIMI_CODE_HOME=/home/kimi/.kimi-code`, `working_dir` (da garantire) `/workspace`.

**Scelta raccomandata — una rete bridge interna dedicata per coppia (istanza, broker):**

Per ogni progetto abilitato `<p>` si crea una rete `bridge` `internal: true` chiamata `kimi-broker-<p>`:

- la rete è **interna** (`internal: true`): nessun traffico esterno può essere instradato da quell'interfaccia;
- vi sono collegati **solo** il container `kimi-deploy-broker` e il container `kimi-bridge-<p>`;
- nessuna porta host pubblicata (`ports:` assente sul broker), nessuna label Traefik;
- il nome DNS `kimi-deploy-broker` (assegnato tramite `networks.<rete>.aliases`) risolve via DNS embedded
  Docker direttamente dall'istanza `<p>`, che resta invariata su `kimi-<svc>`.

Alternativa con una sola rete condivisa `kimi-deploy` collegata a tutte le istanze: funziona a livello
funzionale ma, essendo un bridge Docker con ICC abilitato, renderebbe ogni istanza raggiungibile via rete
dalle altre (es. `finance` → `serverconfig`). Se si sceglie comunque la rete singola `kimi-deploy` per ridurre
il numero di reti, impostare policy `iptables`/`DOCKER-USER` che consente verso le reti `kimi-deploy*` solo
traffico con destinazione l'IP del broker e blocca il traffico container↔container diverso dal broker, e
mantenere comunque il controllo ACL per token lato broker. **La specifica sotto assume le reti dedicate
`kimi-broker-<p>`**: non introduce lateralità tra progetti nemmeno a livello TCP.

Perché collegamento via compose e non `docker network connect` manuale: l'istanza viene ricreata a ogni
aggiornamento di `server-config`; un `network connect` a mano sopravvive solo fino al primo recreate. Aggiungere
la rete in modo persistente al servizio `kimi-bridge-<svc>` nel suo compose (sezione 8, diff proposto).

### 2.2 Reti e volumi del container broker

Il broker è **un unico container trusted** `kimi-deploy-broker` che serve entrambi i domini (`/v1/git/*` e
`/v1/deploy/*`), oppure — se si preferisce separare il token di push da quello di deploy a livello di processo —
due container identici con profili di endpoint diversi. La specifica di default è **un solo container**.

Reti a cui è collegato `kimi-deploy-broker`:

1. `kimi-broker-<p>` (per ogni progetto abilitato, alias `kimi-deploy-broker`, `internal: true`): riceve HTTP dagli agenti.
2. `kimi-net`: rete in cui risiede il container `forgejo` (IP di rete `172.30.0.4`, nome `forgejo`). Permette al
   broker di raggiungere Forgejo via **`http://forgejo:3000` (HTTP chiaro)**. Non serve HTTPS su `:3000` (che
   fallisce handshake TLS) e non serve passare da Squid. Nel container broker impostare
   `NO_PROXY=forgejo,localhost,127.0.0.1` e `no_proxy=forgejo,localhost,127.0.0.1` (e usare `trust_env=False`
   per le chiamate healthcheck, sezione 6.4).

Montaggi nel container broker (cruciale il **path 1:1**):

| Sorgente host | Target nel broker | Modo | Motivo |
|---|---|---|---|
| `/var/run/docker.sock` | `/var/run/docker.sock` | `rw` | Solo il broker parla col daemon. Il client Docker CLI nel broker crea bind mount interpretati dal **daemon host**: i path passati a compose devono essere path host. |
| `/srv` (oppure sottoalberi specifici montati allo **stesso identico path**) | `/srv` | `rw` | Vedi nota sotto. |
| `/srv/kimi-deploy-broker/state` | `/var/lib/kimi-broker` | `rw` | Mirror bare, release record JSON, job store persistente. |
| `/srv/kimi-deploy-broker/config/deploy.yml` | `/etc/kimi-broker/deploy.yml` | `ro` | Config per-repo pinnata. |
| `/srv/kimi-deploy-broker/secrets/agent-tokens.json` | `/run/secrets/agent-tokens.json` | `ro` | Hash SHA-256 dei token per-istanza → ACL progetti. |
| `/srv/kimi-deploy-broker/secrets/forgejo-<p>.token` | `/run/secrets/forgejo-<p>.token` (o letto da dir montata `ro`) | `ro` | Token Forgejo scoped del singolo repo, `0600 root:root` sull'host. |

> **Perché `/srv` (o sottoalberi) al medesimo path e non sotto `/host/srv`:** quando `docker compose` nel
> broker legge `build.context: ./app` o un bind relativo `./app:/app` in `/srv/finance-assistant/docker-compose.yml`,
> il percorso che invia al daemon è risolto dal client. Se il broker montasse `/srv` in `/host/srv`, il daemon
> proverebbe a montare `/host/srv/finance-assistant/app` sull'host (inesistente). Montando `/srv` su `/srv`
> (consentiti sottoalberi esatti: `/srv/kimi-bridge/projects` rw e `/srv/finance-assistant` rw, montati a `/srv/...`)
> i path client e daemon coincidono byte-per-byte. **Non** montare `/srv/finance-assistant` da `/host/srv`.

Sicurezza del processo broker:

- `user: "0:0"` dentro il container broker. È richiesto per leggere `/srv/finance-assistant` (`0700 root:root`),
  non toccare i permessi di `.env` (`0600`) e `secrets/` (`0700`), e scrivere ref git nel workspace. Il socket
  Docker montato equivale comunque a root sull'host: va bene **solo** perché questo container non è raggiungibile
  da internet, non ha socket/shell esposti all'agente, e non condivide filesystem di stato con i sandbox.
- Rootfs container broker `read_only: true`, `tmpfs: /tmp:size=64m,mode=1777` (o directory askpass privata
  `/run/askpass` in tmpfs mode `0700` creata dal processo): gli script `GIT_ASKPASS` vivono in tmpfs dentro il
  broker e non vengono mai scritti su disco persistente. Lo stato persistente va solo in `/var/lib/kimi-broker`.
- Immagine broker Debian/Ubuntu o `python:3.11-slim-bookworm` con: `git`, `docker` CLI e plugin `docker compose`
  (copiabili dall'immagine ufficiale `docker:28-cli` insieme a `cli-plugins/docker-compose` e `cli-plugins/docker-buildx`
  per non avere alcun problema di buildx mancante), più Python 3.11 per il servizio HTTP broker. L'immagine
  contiene anche `ca-certificates` (per healthcheck pubblici HTTPS). Non serve `uv` sul broker (pip con
  `requirements.txt` pinnato in fase di build immagine).
- Resource limits ragionevoli (`cpus`, `mem_limit` — attenzione che i build figli li esegue il daemon host, quindi
  il limite container broker limita solo l'orchestratore; applicare timeout di build lato broker).

### 2.3 Nessuna dipendenza da Squid per il traffico agente → broker

- Il client Node 22 (`fetch` nativo / undici) **non usa `HTTP_PROXY`/`HTTPS_PROXY` di default**, quindi la chiamata
  a `http://kimi-deploy-broker:8080` esce direttamente sull'interfaccia Docker interna dell'istanza.
- Non serve aggiungere `forgejo.dgtlz.dev` alla allowlist Squid né toccare `NO_PROXY` globale di sistema. Per
  difesa in profondità (qualora una libreria client leggesse `HTTP_PROXY` in futuro), aggiungere solo
  `kimi-deploy-broker` a `NO_PROXY`/`no_proxy` dell'istanza (senza rimuovere voci esistenti).
- Il broker non deve usare il proxy per Forgejo interno (`NO_PROXY` come sopra e `git -c http.proxy=` vuoto
  per gli URL interni `http://forgejo:3000/...`, così anche un `http_proxy` ereditato non instrada Forgejo su Squid).

---

## 3. Valutazione del prior art `/srv/issue-bot-src` (riuso vs accoppiamento Telegram)

File presenti sul server (dall'analisi live): `deploy_agent.py`, `deploy_handler.py`, `repo_locks.py`,
`DEPLOY_MODE=hermetic`, config `deploy.yml` con `git_url` e `compose_dir`.

### Cosa riusare (pattern, non il processo Telegram)

1. **Modello trust boundary**: micro-servizio HTTP con header `X-Agent-Token` e socket Docker / credenziali
   solo in quel processo. È esattamente il confine giusto.
2. **Modalità `hermetic`**: mirror bare sul host che fa `git fetch` da `git_url` Forgejo, risolve uno SHA esatto
   da `<remote>/<branch>`, ed esporta/builda da **sorgente pulito del commit** (`git archive <sha>` o checkout
   temporaneo in directory isolata), **mai** da file modificati non committati del workspace.
3. **`deploy.yml` pinnato e `repo_locks.py`**: directory compose e servizi vengono da config lato server, mai
   dal client; lock per repo impedisce due deploy sovrapposti sullo stesso stack.
4. **Estrazione codice**: `[VERIFICA LIVE]` se `deploy_handler.py` espone funzioni pure importabili
   (es. risoluzione SHA, preparazione clean export, rollback), importarle in un nuovo package/servizio
   `kimi-deploy-broker` invece di duplicarle; se sono intrecciate con la sessione Telegram/`data` webhook,
   estrarre le sole funzioni pure in un modulo condiviso usato da entrambi (senza modificare il comportamento
   del bot Telegram esistente).

### Cosa NON riusare così com'è (limiti noti e risposta di progetto)

1. **Risposta sempre `202` senza esito**: oggi `POST /push` è webhook-style (si aspetta `data` di evento Forgejo)
   e risponde subito `202`, con l'esito notificato via callback Telegram. Un MCP che deve verificare deploy e
   rollback **non può** lavorare a callback cieco. Soluzione: nuova API `/v1/*` basata su **job registry**
   (`job_id` + store persistente JSON/SQLite in `/var/lib/kimi-broker/jobs.json` o `jobs.sqlite`) con endpoint
   di submit e endpoint di long-poll del risultato (sezione 4). Il job termina solo dopo aver scritto l'esito
   completo nello store e aver notificato una `threading.Condition` (nessun polling Telegram necessario).
2. **Telegram nel percorso critico**: il broker MCP deve funzionare anche se Telegram è irraggiungibile.
   Non montare `TELEGRAM_BOT_TOKEN` / chat id nel container `kimi-deploy-broker`; il codice di notifica
   Telegram viene invocato solo da un adapter opzionale nullo (`Notifier` no-op). Non aggiungere dipendenze
   da `issue-bot` che importano all'avvio il client Telegram o richiedono env Telegram obbligatorie.
3. **Container separato dal bot**: consigliato deployare `kimi-deploy-broker` come **nuovo stack/servizio
   indipendente** (`/srv/kimi-deploy-broker/`), non dentro il container `issue-bot` esistente. Motivi:
   reti diverse (il bot Telegram non deve stare sulle reti `kimi-broker-*` né avere `/var/run/docker.sock` rw se
   oggi non ce l'ha già, riducendo l'impatto di un eventuale prompt injection sul bot); cicli di riavvio
   indipendenti; secret per-istanza separati dal token Telegram. `[VERIFICA LIVE]` se l'`issue-bot` esistente
   monta già `docker.sock` rw e gira come root, comunque preferire container dedicato per isolare il token
   d'accesso al bot pubblico/webhook dai token interni delle istanze.
4. **Lingua del broker vs MCP**: il divieto Python/`uv` riguarda i processi MCP che girano **dentro le istanze
   Kimi** (rootfs read-only, `HOME=/tmp`, egress ristretto). Il broker host può legittimamente essere Python
   3.11 (riusando `deploy_handler.py` e `repo_locks.py` con dipendenze installate a build-time dell'immagine).
   I due MCP in `mcp-servers/` della dev-suite sono invece **100% TypeScript/Node 22 bundlati con esbuild**.

---

## 4. Contratto HTTP esatto del broker (consumato dai due MCP)

Autenticazione: tutti gli endpoint `/v1/*` richiedono header:

```
X-Agent-Token: <token-della-singola-istanza>
```

(il broker può accettare anche `Authorization: Bearer <token>` come fallback, ma i client dev-suite inviano
`X-Agent-Token`). `Content-Type: application/json` sulle richieste POST con body.

### 4.1 Autenticazione per-istanza e autorizzazione per-progetto (ACL obbligatoria)

File `/srv/kimi-deploy-broker/secrets/agent-tokens.json` (`0600 root:root`, montato `ro`):

```json
{
  "version": 1,
  "tokens": {
    "<sha256-hex-del-token-del-istanza-finance>": {
      "instance": "finance",
      "projects": ["finance"]
    },
    "<sha256-hex-del-token-del-istanza-serverconfig>": {
      "instance": "serverconfig",
      "projects": ["serverconfig"]
    }
  }
}
```

Regole del broker:

1. Calcolare `sha256(raw_token)` sul token ricevuto e confrontare in tempo costante (`hmac.compare_digest`)
   con le chiavi del file; ricaricare il file se `mtime` cambia (rotazione senza restart).
   (Va benissimo anche un JSON `{ "token_plaintext": { ... } }` `0600 root:root` se più comodo operativamente,
   purché resti solo root-only; l'hash SHA-256 evita che un backup/log accidentale del file esponga i token.)
2. Token assente/sconosciuto → **HTTP 401** `{"ok": false, "error": "unauthorized", "code": "UNAUTHORIZED"}`.
3. Token valido ma `project` richiesto **non presente in `projects` di quel token** → **HTTP 403**
   `{"ok": false, "error": "token not allowed for project", "code": "FORBIDDEN_PROJECT"}`.
   Non limitarsi a filtrare la risposta: rifiutare esplicitamente la richiesta. Un'istanza `finance` non può
   quindi pushare o deployare `serverconfig` anche se conosce il nome del progetto.
4. `project` sintatticamente non valido (regex `^[a-z0-9][a-z0-9-]{0,62}$`) → **HTTP 400**.
5. `project` valido e autorizzato dal token ma assente da `deploy.yml` → **HTTP 404** con `{"ok": false, "code": "UNKNOWN_PROJECT", "error": ...}`.
6. Nomi server/volume: i client `git-forgejo` e `deploy-manager` possono passare lo **stesso** token file del
   broker per-istanza (env `GIT_FORGEJO_BROKER_TOKEN_FILE` e `DEPLOY_BROKER_TOKEN_FILE` che puntano allo stesso
   mount read-only) oppure due token diversi per separare privilegi push e deploy. La scelta minimale e
   raccomandata è **un solo token per istanza** che abilita `push`+`sync`+`deploy` **solo su quel progetto**.

Errori HTTP generali:

- Body risposta sempre JSON con almeno `{"ok": false, "code": "<CODICE>", "error": "<messaggio>"}` sugli errori.
- Errori non-2xx **non contengono mai** token, header `Authorization`/`X-Agent-Token`, env o URL con userinfo.
- Per `git push` rifiutato non-fast-forward rispondere **HTTP 409** con `code: "NOT_FAST_FORWARD"` (i client
  mappano correttamente il fallimento e preservano `NOT_FAST_FORWARD`/`BROKER_REJECTED`).

### 4.2 Endpoint Git (chiamati da `mcp-servers/git-forgejo`)

#### `POST /v1/git/push`

Request body (il client omette i campi opzionali non impostati):

```json
{
  "project": "finance",
  "branch": "main",
  "remote": "origin",
  "force": false,
  "expected_sha": "<sha-40-esadecimale-opzionale>"
}
```

Comportamento server-side deterministico:

1. Verifica ACL progetto; carica voce `deploy.yml` per `project`. `branch` default = `project_cfg.branch`
   (`"main"`). Rifiuta branch non nell'elenco `allowed_branches` (default `[project_cfg.branch]`).
   Se `force` è `true` e `allow_force` non è `true` in `deploy.yml` → HTTP 400 (`FORCE_NOT_ALLOWED`).
2. Path repo = `project_cfg.workspace` **preso da config server** (mai accettare un path host dal client).
   Ogni comando git usa `cwd=<workspace>` e prefisso `["git", "-c", f"safe.directory={workspace}", "-c", "credential.helper="]`.
3. Lock per `project` (riuso `repo_locks.py` o lock registry proprio).
4. Fetch aggiornamenti da Forgejo prima del push per conoscere il vero stato remoto (vedi §5 per auth HTTP):
   normalizza URL push da `git remote get-url <remote>` → `http://forgejo:3000/<owner>/<repo>.git`
   (ricavato da `project_cfg.forgejo_repo` se presente, es. `mario/finance-assistant`).
   Non modificare `git remote set-url`: passare l'URL HTTP interno esplicito a push/fetch/ls-remote.
5. Se `expected_sha` è presente e diverso da `git rev-parse refs/heads/<branch>` locale → HTTP 409
   `code: "EXPECTED_SHA_MISMATCH"` (protegge da push di un HEAD cambiato nel frattempo).
6. Esegui push **senza `--force` di default**: `git push <http_internal_url> refs/heads/<branch>:refs/heads/<branch>`.
   Se rifiutato non-fast-forward → **HTTP 409** `{"ok": false, "code": "NOT_FAST_FORWARD", "error": "<stderr pulito e redatto>", "branch": ...}`.
7. Verifica remota reale: `git ls-remote <http_internal_url> refs/heads/<branch>` → deve restituire lo SHA
   appena pushato (`local_sha`); se diverso → HTTP 502 `code: "PUSH_VERIFY_MISMATCH"` (non aggiornare refs locali).
8. Allinea remote-tracking ref **nello stesso repo bind-mounted del workspace**:
   `git update-ref refs/remotes/<remote>/<branch> <remote_sha>` (o `git fetch` con refspec
   `+<branch>:refs/remotes/<remote>/<branch>`). Non toccare il branch locale né il working tree.
9. Rispondi **HTTP 200**:

```json
{
  "ok": true,
  "project": "finance",
  "branch": "main",
  "sha": "0123456789abcdef0123456789abcdef01234567",
  "remote_sha": "0123456789abcdef0123456789abcdef01234567",
  "remote_url_host": "forgejo",
  "pushed_refs": ["refs/heads/main"],
  "message": "Pushed refs/heads/main to Forgejo and verified remote SHA"
}
```

Nota `remote_url_host`: è l'host dell'URL effettivamente usato dal broker (es. `forgejo` per
`http://forgejo:3000/...`); non contiene mai credenziali.

#### `POST /v1/git/fetch` e `POST /v1/git/sync`

Request body: `{"project": "finance", "branch": "main", "remote": "origin"}` (`branch` e `remote` opzionali).

- `git_fetch`: fetch con refspec `+refs/heads/<branch>:refs/remotes/<remote>/<branch>` (o wildcard su
  `refs/heads/*` se branch omesso) con `--prune --no-tags`. Solo tracking refs, nessun reset locale.
- `git_sync_refs` (il client chiama `/v1/git/sync`): fetch + allineamento esplicito dei remote-tracking ref
  della branch configurata verso SHA risolto dal Forgejo via `ls-remote`, così anche un ref locale corrotto
  viene riportato al valore reale. Nessun `reset --hard`, nessun `checkout`, nessun `branch -f`.
- Risposta **200** (campi extra permessi):

```json
{
  "ok": true,
  "project": "finance",
  "remote": "origin",
  "branch": "main",
  "remote_sha": "<sha>",
  "updated_refs": ["refs/remotes/origin/main"],
  "message": "Remote-tracking refs aligned with Forgejo"
}
```

### 4.3 Endpoint Deploy (chiamati da `mcp-servers/deploy-manager`)

#### `POST /v1/deploy/plan`

Request: `{"project": "finance", "ref": "main"}` (`ref` default `"main"`; può essere branch o SHA esplicito).

Comportamento:

1. ACL progetto (401/403 come sopra).
2. Nel mirror bare `/var/lib/kimi-broker/mirrors/<project>.git` (con `.git` non nella working dir; mirror bare
   vero `<project>.git`): `git fetch` da `http://forgejo:3000/<owner>/<repo>.git` con auth askpass (§5),
   risolvi `ref` → `candidate_sha` (`refs/remotes/origin/<ref>` o ref remoto/branch; se `ref` è uno SHA a 40 hex
   verifica che esista nel repo e che sia discendente/uguale a `origin/<branch>` configurato:
   `git merge-base --is-ancestor <sha> origin/<branch>` — altrimenti HTTP 400 `REF_NOT_ON_BRANCH`).
3. Leggi SHA correntemente deployato (`previous_sha`) dal release store `releases/<project>.json` (fallback:
   label `ai.dgtlz.deploy.sha` sul container del servizio principale, poi commit iniziale/empty diffstat se assente).
4. Calcola `commit_message` (`git log -1 --format=%s candidate_sha`), `diffstat` (`git diff --stat <prev> <candidate>`
   se `prev` esiste e non è vuoto, altrimenti stringa che indica primo deploy), file compose e servizi da `deploy.yml`,
   healthcheck previsti da `deploy.yml`.
5. Rispondi **200** (il client fa `deepScrub` e passa attraverso i campi; rispettare almeno questi):

```json
{
  "ok": true,
  "project": "finance",
  "branch": "main",
  "ref": "main",
  "sha": "<candidate_sha_40_hex>",
  "commit_message": "fix: ...",
  "previous_sha": "<sha-attuale-o-null>",
  "diffstat": " app/main.py | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)",
  "compose_file": "docker-compose.yml",
  "compose_files": ["docker-compose.yml"],
  "services": ["dashboard"],
  "healthchecks": {
    "internal_exec": "http://127.0.0.1:8765/healthz",
    "public_url": "https://finance.dgtlz.dev/healthz"
  }
}
```

#### `POST /v1/deploy/jobs` (con header `Idempotency-Key`)

Headers aggiuntivi: `Idempotency-Key: <uuid-o-stringa-8..128>`.

Request body (inviato dai client):

- Deploy: `{"action": "deploy", "project": "finance", "ref": "main"}`
- Rollback: `{"action": "rollback", "project": "finance"}` (o con `"to_sha": "<sha>"` se `deploy_rollback` riceve `to_sha`)

Risposta immediata (senza attendere la build): **HTTP 202**

```json
{ "job_id": "<uuid-opaque>", "status": "queued", "action": "deploy", "project": "finance" }
```

(Se una richiesta con **lo stesso `(instance, Idempotency-Key)`** arriva una seconda volta — retry client dopo
timeout/errore di rete sulla POST — il broker deve restituire **HTTP 200 o 202 con lo STESSO `job_id` e stato
corrente**, senza creare né avviare un secondo job. Persistere la mappa idempotency key → `job_id` su disco con
atomic rename e retention almeno 24h. Se manca header `Idempotency-Key` su `POST /v1/deploy/jobs` rispondere 400.)

Stati job validi: `"queued"`, `"running"`, `"succeeded"`, `"failed"`, `"rolled_back"`, `"cancelled"`.
Il client considera terminali anche `success`/`done: true`, ma il broker deve usare lo schema qui sopra.

#### `GET /v1/deploy/jobs/<job_id>?wait_ms=<0..20000>`

- Il client chiama con `wait_ms` = `min(20000, budget_rimanente)` durante `deploy_run`/`deploy_rollback`, e
  con `wait_ms=0` per i poll puntuali di `deploy_status({job_id})`.
- Semantica long-poll: se `job` è già terminale **o** il suo `version` interno (contatore progressivo incrementato
  a ogni cambio di step/stato) è cambiato rispetto a un `last_seen_version` opzionale — oppure `wait_ms=0` —
  rispondere **subito**. Altrimenti attendere sulla `threading.Condition` del job **al massimo**
  `min(wait_ms, 20000)` ms; allo scadere rispondere comunque con lo stato corrente (mai lasciare la connessione
  appesa oltre `wait_ms + 1s`). Non è richiesto che il broker risponda solo allo stato terminale: risposta
  anticipata su cambio stato/step è ben gestita dal client (che ripete il poll fino allo stato terminale).
- Se `job_id` non esiste o non appartiene a un progetto consentito dal token: **HTTP 404** (non 403, così non si
  rivela nemmeno l'esistenza del `job_id` di un altro progetto; il client lo mappa come `BROKER_NOT_FOUND`).
- Il job worker è completamente disaccoppiato dalla singola connessione HTTP della long-poll: se il client abortisce
  la richiesta GET per timeout/disconnect, **non cancellare e non interrompere il job di deploy in corso**. Il
  thread worker prosegue fino a uno stato terminale e aggiorna lo store.
- Risposta **200** mentre gira:

```json
{ "job_id": "<id>", "status": "running", "action": "deploy", "project": "finance", "current_step": "build" }
```

- Risposta **200** a job terminato con successo: il `result` è il payload che il client restituisce direttamente
  al modello (`body.result ?? body`):

```json
{
  "job_id": "<id>",
  "status": "succeeded",
  "action": "deploy",
  "project": "finance",
  "result": {
    "ok": true,
    "project": "finance",
    "sha": "<sha deployato>",
    "previous_sha": "<sha precedente o null>",
    "duration_ms": 48210,
    "steps": [
      { "name": "resolve_sha", "ok": true, "duration_ms": 120, "log_tail": "..." },
      { "name": "export_sources", "ok": true, "duration_ms": 300, "log_tail": "..." },
      { "name": "backup", "ok": true, "duration_ms": 450, "log_tail": "..." },
      { "name": "compose_up_build_wait", "ok": true, "duration_ms": 45000, "log_tail": "<ultime max 80 righe, redatte>" },
      { "name": "smoke_health", "ok": true, "duration_ms": 600, "log_tail": "HTTP 200" }
    ],
    "health": { "ok": true, "checks": [{ "target": "...", "ok": true, "status": 200 }] },
    "smoke": { "ok": true, "url": "https://finance.dgtlz.dev/healthz", "status": 200 },
    "rolled_back": false
  }
}
```

- Risposta **200** a job fallito **con rollback automatico riuscito** (schema richiesto dal modello):

```json
{
  "job_id": "<id>",
  "status": "failed",
  "result": {
    "ok": false,
    "project": "finance",
    "sha": "<sha che si e provato a deployare>",
    "previous_sha": "<sha ripristinato>",
    "duration_ms": 91234,
    "steps": [ "... step fallito con log_tail redatto (ultime 80 righe) ...", { "name": "auto_rollback", "ok": true, "duration_ms": 15000, "log_tail": "..." } ],
    "health": { "ok": false, "error": "<motivo health iniziale fallito>" },
    "smoke": null,
    "rolled_back": true,
    "rollback_health": { "ok": true },
    "error": "<causa originaria del fallimento deploy, redatta>"
  }
}
```

- Se il rollback automatico fallisce a sua volta: `ok: false`, `rolled_back: false`, `rollback_failed: true`,
  `error` esplicito che dichiara lo stato incerto e che serve intervento manuale. Non nascondere mai un rollback
  fallito dietro `rolled_back: true`.

Regole sui `log_tail` e segreti nel result:

- Il broker stesso deve limitare `log_tail` a **max 80 righe e max 16 KB** prima di salvarlo nel job store
  (così anche `jobs.json` non accumula output illimitato) e applicare redazione di token (`[REDACTED]`), anche se
  il client applica già una propria redazione (`deepScrub`) e taglia a 80 righe. Difesa in profondità su entrambi.

#### `GET /v1/deploy/projects/<project>/status`

Chiamato da `deploy_status` senza `job_id`. Verifica ACL progetto (401/403/404). Risposta **200**:

```json
{
  "ok": true,
  "project": "finance",
  "sha": "<sha attualmente deployato>",
  "deployed_sha": "<stesso valore per compatibilità>",
  "previous_sha": "<sha precedente>",
  "containers": [
    {
      "name": "finance-dashboard",
      "service": "dashboard",
      "state": "running",
      "health": "healthy",
      "image_id": "sha256:...",
      "labels": { "ai.dgtlz.deploy.sha": "<sha>" }
    }
  ],
  "health": { "ok": true, "public_url": "https://finance.dgtlz.dev/healthz", "status": 200 },
  "last_deploy": {
    "sha": "<sha>",
    "previous_sha": "<prev>",
    "deployed_at": "2027-01-01T14:00:00Z",
    "ok": true,
    "job_id": "<ultimo job id>",
    "duration_ms": 48210
  }
}
```

Fonte veritiera dello SHA deployato: **file di release persistente scritto atomicamente dal broker**
(`/var/lib/kimi-broker/releases/<project>.json`) **incrociato con label sui container/compose** (§6.3).
Il file di release va scritto solo **dopo** che build/up e health/smoke sono riusciti (o aggiornato con l'esito
del rollback se fallito). Per stato container usare `docker inspect` / `docker compose ps --format json` dal
broker (che ha il socket), filtrando le label a quelle `ai.dgtlz.*` / `com.docker.compose.service` (non ritornare
`Config.Env` intero dei container per non esporre variabili sensibili in `deploy_status`!).

#### `GET /healthz`

Non autenticato (serve solo ai healthcheck Docker interni del broker): `200 {"ok": true}`. Esposto solo dentro
la rete Docker del broker; non pubblicare la porta 8080 sull'host (`ports:` assente).

---

## 5. Push/fetch autenticati verso Forgejo sul broker (token scoped, mai persistenti)

### 5.1 Perché un utente macchina dedicato per singolo repo

In Forgejo/Gitea i Personal Access Token hanno scope funzionali (`write:repository`), ma un token dell'utente
`mario` eredita l'accesso a **tutti** i repo di `mario`. Per ottenere che il token possa scrivere **solo**
`mario/finance-assistant`:

1. Creare un utente dedicato non-admin, es. `kimi-push-finance` (senza email pubblica/token di reset usabili,
   password random lunga non salvata o disabilitata per login UI, permessi `is_admin=false`).
2. Aggiungere `kimi-push-finance` come **collaboratore con permesso Write solo sul repository**
   `mario/finance-assistant` (e nessun accesso agli altri repo). Se più repo condividono la stessa policy
   si può valutare una team machine user per singolo repo — resta consigliato un utente per repo.
3. Generare un token per quell'utente con scope **`write:repository`** (il token abilita push e fetch HTTPS).
   Forgejo consente all'admin di creare un token per altro utente via API usando l'header `Sudo` (verificare sulla
   versione Forgejo installata con `GET /api/v1/version` — **[VERIFICA LIVE]**).

Script di provisioning **eseguito una sola volta sull'host come root** da `server-config` (non in un container
istanza, non stampa token a video; usa `http://<forgejo-ip-o-porta-locale>/api/v1` raggiungibile dall'host o
`docker exec forgejo` per parlare con `127.0.0.1:3000` dall'interno della rete Forgejo senza passare per Traefik):

- Chiama `POST /api/v1/admin/users` per creare `kimi-push-<p>` (se già esistente: `GET` e continua) con
  `Authorization: token $(cat /root/.forgejo-admin-token)` letto in memoria Python (mai in argv `curl`).
- Chiama `PUT /api/v1/repos/mario/<repo>/collaborators/kimi-push-<p>` con body `{"permission": "write"}`.
- Per creare il token dell'utente: `POST /api/v1/users/kimi-push-<p>/tokens` con header
  `Authorization: token <admin>` + `Sudo: kimi-push-<p>` e body
  `{"name": "kimi-bridge-push-finance", "scopes": ["write:repository"]}`. (Se la versione Forgejo non supporta
  `Sudo` su questa route: login una tantum con password random generata e inviata via stdin/HTTPS locale
  a `/users/kimi-push-<p>/tokens` con Basic Auth, poi non salvare la password; `[VERIFICA LIVE]` sulla versione.)
- Scrivere il campo `sha1` (valore del token) restituito nella risposta **solo** in
  `/srv/kimi-deploy-broker/secrets/forgejo-<p>.token` creato con `os.open(..., 0o600)` + `os.chmod(..., 0o600)`,
  proprietario `root:root`, e stampare a stdout solo un riepilogo tipo `"token written (sha256 prefix: abcd1234)"`
  per confronto non sensibile. Non loggare mai il token né la risposta JSON completa.
- Cancellare eventuali copie temporanee dalla RAM al più presto. **`/root/.forgejo-admin-token` non viene montato
  in nessun container** (né broker, né istanze, né container usa-e-getta).

Revoca/rotazione: eliminare il token dall'utente macchina via UI admin Forgejo e rigenerarlo con lo stesso script,
poi riavviare (o lasciare reload file-based del) broker.

### 5.2 Invocazione `git` con `GIT_ASKPASS` effimero

Ogni operazione `git fetch`/`git push`/`git ls-remote` verso `http://forgejo:3000/<owner>/<repo>.git` nel broker:

1. Legge il token dal file `0600 root:root` (`open(...).read().strip()`).
2. Crea directory temporanea privata con `tempfile.mkdtemp(prefix="askpass-", dir="/tmp")` (`0700` — `/tmp` è
   tmpfs del container broker), scrive script eseguibile `askpass.sh` mode `0700` che **non contiene il token**:

   ```sh
   #!/bin/sh
   case "$1" in
     *sername*|*Username*) printf '%s\n' 'oauth2' ;;
     *) printf '%s\n' "$BROKER_ASKPASS_TOKEN" ;;
   esac
   ```

   Per prompt username il nome utente `oauth2` (o `kimi-push-<p>`) va bene per i token Forgejo. Passare il token
   **solo** nella variabile d'ambiente `BROKER_ASKPASS_TOKEN` del processo figlio (non nel testo dello script).
3. `env` figlio esplicito: include `PATH`, `GIT_ASKPASS=<path assoluto>`, `BROKER_ASKPASS_TOKEN=<token>`,
   `GIT_TERMINAL_PROMPT=0`, `HOME=/nonexistent` (evita che git cerchi `.gitconfig` in `/root`), e **rimuove**
   `HTTP_PROXY`, `HTTPS_PROXY`, `http_proxy`, `https_proxy` per le connessioni a `forgejo:3000` (o passa
   `-c http.proxy=`). Nessun `--local` o `--global` config con credenziali; remote URL passato in argv è
   `http://forgejo:3000/...` senza userinfo.
4. Argv git sempre con `["-c", f"safe.directory={repo_path}", "-c", "credential.helper="]` prima del sottocomando.
   `credential.helper=` (vuoto) disabilita credential helper di sistema/cache per quella singola chiamata.
5. `subprocess.run(..., shell=False, timeout=<timeout>, capture_output=True, text=True, env=env)`; in `finally`
   `shutil.rmtree(askpass_dir, ignore_errors=True)`. Non serializzare `env` nei log. Applicare
   `stderr.replace(token, "[REDACTED]")` anche sui messaggi che risalgono a HTTP/MCP.

Deploy key SSH: non vengono usate da questo flusso e restano read-only su host. `ssh://git@forgejo:22/...`
resta il remote scritto nel workspace per compatibilità con PC/altri strumenti; il broker usa l'URL HTTP interno
solo come parametro ai singoli comandi `git`, senza riscrivere `.git/config`.

---

## 6. Pipeline deterministica di deploy (host-side, pinnata)

Tutti i comandi del client sono vietati dal disegno: `deploy_run` accetta al massimo `project`, `ref` (branch o
SHA consentito) e flag `dry_run` (gestito come `deploy_plan`). Non esiste alcun parametro per passare comandi
shell, path compose arbitrari, servizi non elencati o override di `.env`.

### 6.1 Parametri `deploy.yml` per progetto (lista completa)

Percorso host: `/srv/kimi-deploy-broker/config/deploy.yml` (montato read-only nel broker). Esempio completo per
`finance` (generalizzabile agli altri servizi `serverconfig`, ecc.):

```yaml
version: 1

# Impostazioni globali opzionali (override per progetto permessi)
defaults:
  allowed_branches: ["main"]
  allow_force: false
  keep_backups: 5
  build_timeout_s: 600
  up_timeout_s: 300
  health_timeout_s: 90
  health_interval_s: 3

projects:
  finance:
    # Identità git / Forgejo
    git_url: "ssh://git@forgejo:22/mario/finance-assistant.git"   # riferimento informativo; push via http_internal_base
    http_internal_base: "http://forgejo:3000"                     # raggiungibile dal broker su kimi-net
    forgejo_repo: "mario/finance-assistant"                        # owner/repo; URL HTTP = http://forgejo:3000/mario/finance-assistant.git
    forgejo_token_file: "/run/secrets/forgejo-finance.token"       # file 0600 root sull'host
    branch: "main"
    allowed_branches: ["main"]
    allow_force: false

    # Workspace bind-mounted nell'istanza (/workspace == /srv/kimi-bridge/projects/finance)
    workspace: "/srv/kimi-bridge/projects/finance"
    remote_name: "origin"

    # Stack runtime reale sull'host (NON un repo git)
    stack_dir: "/srv/finance-assistant"
    compose_project: "finance-assistant"
    compose_files: ["docker-compose.yml"]                          # risolti relativi a stack_dir
    compose_service: "dashboard"
    allowed_services: ["dashboard"]                                # unico sottoinsieme su cui compose può agire
    compose_profiles: []

    # Esportazione sorgenti pulite dal commit nello stack runtime
    sources_dir: "app"                                            # sotto stack_dir → /srv/finance-assistant/app
    exclude_from_export:
      - ".git"
      - ".venv"
      - ".env"
      - "__pycache__"
      - "*.pyc"
    # Mai sovrascrivere/rimuovere nel corso del deploy (proteggi anche se presenti in app/)
    preserve_paths:
      - ".env"
      - "secrets"
      - "app/.env"

    # Container/image attesi per status e rollback rapido
    image_name: "finance-assistant:local"
    release_label_key: "ai.dgtlz.deploy.sha"
    managed_by_label:
      key: "ai.dgtlz.kimi-bridge.managed-by"
      value: "finance"                                            # valore atteso da dockgate per restart via label

    # Healthcheck post-deploy (eseguiti dal broker, MAI da env proxy dell'istanza)
    healthchecks:
      container_healthcheck_required: true                        # compose --wait deve vedere healthy
      exec_loopback:
        enabled: true
        container: "finance-dashboard"
        url: "http://127.0.0.1:8765/healthz"
      public_url:
        enabled: true
        url: "https://finance.dgtlz.dev/healthz"
        expected_status: [200]
        timeout_s: 10

    smoke:
      # Comandi smoke opzionali: solo argv pinnati in config lato host, mai dal client
      argv_commands: []   # es. [["docker", "exec", "finance-dashboard", "python", "-c", "..."]] se serve

    # Policy commit deployabili
    allow_ancestor_commits: true   # consente rollback esplicito a un commit antecedente su main
```

Parametri che **non** vengono mai accettati dal body HTTP del client (e se presenti nel body vanno ignorati o
rifiutati con 400 — raccomandato 400 `INVALID_PARAMETER` se il client invia chiavi fuori schema noto):
`stack_dir`, `workspace`, `compose_files`, `compose_project`, `compose_service`, `git_url`, `env`, `command`,
`mounts`, `volumes`, `labels` arbitrari.

### 6.2 Push vs mirror per il deploy: quale repo clonare/buildare

Per il **deploy** usare un **mirror bare dedicato** `/var/lib/kimi-broker/mirrors/<project>.git` (pattern
`DEPLOY_MODE=hermetic` del prior art), non il working tree del workspace e non `.git` del workspace come sorgente
di file. Vantaggi:

- zero interferenza con file sporchi, stash o checkout in corso da parte dell'agente;
- risoluzione di uno **SHA esatto** raggiungibile dal branch configurato direttamente da Forgejo (è lo stesso
  SHA che `git_push` ha verificato via `ls-remote`);
- il broker non deve fidarsi del contenuto del working tree nel workspace bind-mounted, dove l'agente può avere
  file non committati o script di build modificati localmente.

Il workspace viene usato solo per **`git_push`** (perché l'agente committa lì) e per l'aggiornamento dei
remote-tracking refs (`update-ref`), che rendono immediatamente coerente `git status` nell'istanza.

### 6.3 Pipeline passo-passo di `deploy` (e `result.steps[].name`)

Pipeline fissa lato server, ogni passo cronometrato (`duration_ms`) e registrato con `log_tail` bounded+redatto:

1. **`resolve_sha`** (`ok`, `duration_ms`, `log_tail`):
   - Nel mirror bare `git remote set-url origin <http_internal_url>` (mirror di proprietà del solo broker, URL
     senza token; oppure `git fetch <http_internal_url>` diretto così non serve nemmeno configurare remote).
   - `git fetch --prune --no-tags <http_internal_url> +refs/heads/<branch>:refs/remotes/origin/<branch>` con askpass (§5.2).
   - Risolvi `ref` in `candidate_sha`; se `ref` è SHA, verifica `git merge-base --is-ancestor <candidate> refs/remotes/origin/<branch>`
     quando `allow_ancestor_commits: true`, oppure che sia uguale al tip del branch se `allow_ancestor_commits: false`.
   - `previous_sha` letto da `releases/<project>.json` (o label `ai.dgtlz.deploy.sha` sul container). Se
     `previous_sha == candidate_sha` e `force_recreate` non richiesto: non fare short-circuit silenzioso se il
     container non è sano — verificare stato/health; in caso di deploy già a quel SHA e healthy si può ritornare
     `ok: true` con step `noop_already_deployed` (documentato nel result) oppure rieseguire comunque la pipeline
     deterministica. Raccomandato: rieseguire la pipeline (idempotente e ripara stack non sani).
2. **`export_sources`**:
   - Crea staging dir su **stesso filesystem** di `stack_dir`: `/srv/<stack>/.deploy-staging/<job_id>/app`
     (creare dir `.deploy-staging` root `0700`, rimuoverla in cleanup a fine job).
   - Estrai il commit pulito: `git archive --format=tar <candidate_sha> -o <staging>/src.tar` (nel mirror bare,
     `cwd` non serve), poi estrai `tar` in `<staging>/app` **filtrando i path**: rifiuta entry assolute, con
     `..` o symlink che puntano fuori (Python `tarfile` filter='data' su Python 3.11.4+ — usare esplicitamente
     `extractall(path, filter="data")` o filtro manuale sicuro).
   - Applica le esclusioni: non copiare/tenere `.git`, `.venv`, `.env`, `__pycache__`, `*.pyc` (e `preserve_paths`
     relativi a `sources_dir`, come `app/.env`). **Controlla di sicurezza**: se nel commit esiste un file
     `.env` tracciato che confligge con `stack_dir/.env` o `app/.env`, non sovrascrivere mai il file runtime:
     lasciarlo escluso e segnalarlo in `log_tail` dello step (warning non segreto, nome file soltanto).
   - Costruisci `<staging>/compose-release.yml` (override compose root-owned mode `0600`, vedi §6.4) che imposta
     per ciascun servizio in `allowed_services` le label:
     - `ai.dgtlz.deploy.sha: "<candidate_sha>"`
     - `ai.dgtlz.kimi-bridge.managed-by: "<managed_by_label.value>"` (es. `finance` — **[VERIFICA LIVE]** sul sorgente
       `dockgate/main.go` che la regola di dockgate confronti `Config.Labels["ai.dgtlz.kimi-bridge.managed-by"] == <servizio>`
       e non un nome container: usare il valore `<servizio>` che dockgate si aspetta).
     Il passaggio dell'override compose con `-f` serve perché le label in compose sono statiche e `deploy_plan`
     non modifica `docker-compose.yml` tracciato. **Persistenza override**: salvare il file definitivo in
     `<stack_dir>/.deploy/compose-release.yml` (`0600 root:root`) in modo atomico durante lo step successivo,
     così `deploy_status` può ispezionare la configurazione corrente. Nota: un eventuale `docker compose up`
     manuale futuro lanciato fuori dal broker senza `-f .deploy/compose-release.yml` non includerà quelle label
     fino al prossimo deploy broker — `deploy_status` usa perciò anche `releases/<project>.json` come fonte primaria.
3. **`backup`** (prima di toccare runtime):
   - Backup directory runtime: copia preservando metadata e permessi dell'attuale `<stack_dir>/app` in
     `<stack_dir>/app.bak.<UTC-timestamp>` tramite `cp -a` (oppure `shutil.copytree(..., symlinks=True,
     copy_function=shutil.copy2)`; non usare symlink se il daemon bind-mounta l'app — copia reale directory).
     Backup dir `root:root` con stessi modi del tree originale (non `chmod -R 777`!). Conserva anche `.env` e
     `secrets/` a livello `<stack_dir>` intatti (non vengono né spostati né copiati con permessi diversi; registra
     solo checksum/metadata non segreti, non contenuto `.env`).
   - Tag di sicurezza dell'immagine precedente per rollback rapido **senza rebuild**: interroga
     `docker inspect -f '{{.Image}}' <container>` per i container dei servizi interessati e tagga l'immagine
     precedente come `finance-assistant:rollback-<previous_short_sha_or_ts>` (`docker tag <prev_image_id> <tag>`).
     Motivo: `compose build` sposta il tag `finance-assistant:local` sulla nuova immagine; avere il tag di
     rollback rende il ritorno immediato indipendente dal filesystem.
   - Se l'export deve sostituire `<stack_dir>/app`: per evitare che un container esistente con bind mount sulla
     vecchia inode continui a leggere i vecchi file, usa uno swap atomico di directory
     (`app` → `app.prev.<job_id>` sullo stesso filesystem, poi `mv <staging>/app` → `<stack_dir>/app`), poi
     `docker compose up -d --build --wait --force-recreate <servizi>` (§6.4). In questo modo ogni container
     ricreato bind-monta la directory nuova. I backup `app.bak.<ts>` / `app.prev` restano disponibili per rollback.
   - Applica i permessi sorgenti esportati: directory `0755`, file `0644` (preservando bit `0755` per file eseguibili
     già marcati `100755` nell'archivio git), owner `root:root` (o owner atteso dal Dockerfile — i file vengono
     comunque letti nel container image; non `chown -R 1000` che potrebbe rompere owner attesi root dell'app).
4. **`compose_up_build_wait`**:
   - Comando argv (nessuna shell, `cwd=<stack_dir>`, timeout `build_timeout_s`/`up_timeout_s`, env pulito senza
     `DOCKER_HOST`/`DOCKER_CONTEXT` ereditati da chissà dove — forzare `DOCKER_HOST=unix:///var/run/docker.sock`
     nel broker per puntare al socket del daemon host):

     ```
     docker compose -f /srv/finance-assistant/docker-compose.yml -f /srv/finance-assistant/.deploy/compose-release.yml \
       --project-directory /srv/finance-assistant -p finance-assistant \
       up -d --build --wait --force-recreate --wait-timeout <health_timeout_s> dashboard
     ```

   - Se si preferisce sfruttare la cache build per non ricreare servizi non modificati, omettere `--force-recreate`
     **solo** quando non è stato fatto swap di directory bind-mounted; con swap di `app/` includerlo sempre (o
     limitare `--force-recreate` ai soli `allowed_services`, che è quello che l'argv fa).
   - Solo i servizi in `allowed_services` vengono passati in coda all'argv (mai `docker compose up` sull'intero
     stack senza servizi espliciti, così un servizio proxy/DB non viene toccato per errore).
5. **`smoke_health`** (eseguito **dal broker**, non dall'istanza e senza usare `HTTP_PROXY`/`HTTPS_PROXY`):
   - Controllo healthcheck container: `docker inspect --format '{{json .State.Health}}'` sui container dei servizi
     (`status == "healthy"`; se manca healthcheck in compose e `container_healthcheck_required: true` → fallisci).
   - Controllo loopback interno via exec nel container (non richiede collegare il broker alla rete interna del
     progetto): `docker exec finance-dashboard python3 -c 'import urllib.request,sys; r=urllib.request.urlopen("http://127.0.0.1:8765/healthz", timeout=5); sys.exit(0 if r.status==200 else 1)'`
     (oppure `wget -q -O /dev/null http://127.0.0.1:8765/healthz` se l'immagine non ha python — scegliere per progetto
     in `deploy.yml` un argv di healthcheck compatibile con l'immagine target, es. `python3` presente nell'immagine
     Python dell'app finance). **`[VERIFICA LIVE]`** quali binary (`python3`/`python`/`curl`/`wget`) esistono
     nell'immagine `finance-assistant:local`.
   - Controllo URL pubblico dal broker host/container (verso Traefik): `https://finance.dgtlz.dev/healthz`
     con `expected_status: [200]`. In Python: `requests.Session()` con `session.trust_env = False` (ignora
     completamente `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` env del container broker) e `timeout=10`; oppure
     `curl --noproxy '*' -fsS -o /dev/null -w '%{http_code}' ...`. Verificare anche contenuto minimo atteso se
     l'endpoint lo offre (es. JSON `{"status":"ok"}` — opzionale in `deploy.yml` `body_contains`).
   - Eseguire eventuali `smoke.argv_commands` pinnati in `deploy.yml` (se non vuoti).
6. **`write_release_record`**:
   - Scrittura atomica (`write tmp` + `os.replace`) di `/var/lib/kimi-broker/releases/<project>.json` con
     `{project, sha: candidate_sha, previous_sha, deployed_at (RFC3339 UTC), image_ids: {service: image_id},
     compose_release_file, backup_dir, job_id, ok: true, duration_ms}`.
   - `result.ok = true`, `rolled_back = false`.

### 6.4 Rollback automatico e rollback esplicito (`deploy_rollback`)

**Rollback automatico**: se uno step `export_sources`/`backup`/`compose_up_build_wait`/`smoke_health` fallisce:

1. Non lasciare lo stack sulla versione rotta: esegui `auto_rollback`:
   - se `<stack_dir>/app` era stato sostituito e il backup esiste: ripristina il contenuto precedente di `app`
     (swap inverso da `backup_dir`), **senza** toccare `.env` né `secrets/` in `<stack_dir>`;
   - re-point tag immagine: per ogni servizio con `previous_image_id` noto, `docker tag <previous_image_id> <image_name>`
     (es. `docker tag sha256:... finance-assistant:local`); così non è necessario un rebuild per ripristinare;
   - esegui compose `up -d --no-build --wait --force-recreate` sullo stesso compose file + override release
     (con label SHA aggiornata a `previous_sha` riscritta nell'override prima del comando) limitato ad
     `allowed_services`;
   - riesegui gli stessi healthcheck di smoke (`rollback_health` / step `auto_rollback_verify`).
2. Esito:
   - rollback riuscito → job `status: "failed"` (il tentativo di deploy nuovo è fallito), `result.ok: false`,
     `result.rolled_back: true`, `result.sha` = SHA che si intendeva deployare, `result.previous_sha` = SHA
     ripristinato (ora di nuovo in produzione), `result.rollback_health` ok, `result.error` = causa originaria.
     Non aggiornare `releases/<project>.json.sha` al nuovo SHA: resta `previous_sha` (aggiorna solo
     `last_deploy` con `{ok:false, rolled_back:true, attempted_sha:...}`).
   - rollback fallito → `result.ok: false`, `result.rolled_back: false`, `result.rollback_failed: true`,
     `result.error` che avvisa esplicitamente che il servizio potrebbe essere in stato non sano.

**Rollback esplicito** (`deploy_rollback` MCP → job `action: "rollback"`):

- Senza `to_sha`: target = `previous_sha` registrato nell'ultimo release record (oppure `previous_sha` esposto
  nell'ultimo `last_deploy` riuscito; mantenere nel release record lo storico degli ultimi `keep_backups` deploy
  riusciti `[{sha, backup_dir, image_ids, deployed_at}]` così `previous_sha` è sempre il riferimento valido).
- Con `to_sha`: consentito solo se presente nello storico release di `deploy.yml`/`releases` **oppure** se commit
  esistente e antenato del branch autorizzato (`allow_ancestor_commits`). Se non disponibile → job `failed` con
  `error` chiaro, senza eseguire alcun comando distruttivo.
- Esegue la stessa procedura di rollback (ripristino `app` dal backup associato a quella release se disponibile,
  altrimenti clean export `git archive` di `to_sha` dallo stesso mirror Forgejo + `docker tag` dell'immagine
  registrata se presente o rebuild da quella release). Metodo deterministico raccomandato quando il backup non
  copre più quella versione: rebuild clean export di `to_sha` con `--build`.
- Successo → job `status: "succeeded"`, `result: { ok: true, project, sha: <to_sha>, previous_sha: <sha_precedente_al_rollback>, duration_ms, steps, health, smoke, rolled_back: true }`.

### 6.5 Label `ai.dgtlz.kimi-bridge.managed-by` e dockgate (interazione opzionale)

I container reali `finance-dashboard` e `finance-mongodb` oggi non hanno la label `managed-by` richiesta da
dockgate per `start|stop|restart|kill`. Con il broker deploy non serve cambiare dockgate per deployare: il broker
fa tutto via socket diretto. Se in futuro si vuole permettere **restart rapido via dockgate/docker-manager**
(senza passare per un deploy completo), aggiungere ai servizi applicativi del compose la label:

```yaml
labels:
  - "ai.dgtlz.kimi-bridge.managed-by=finance"
```

`[VERIFICA LIVE]` leggere `/srv/kimi-bridge/stacks/kimi-bridge/dockgate/main.go` per confermare il formato esatto
del valore atteso (`<servizio>` della regola dockgate). Non indebolire dockgate, non aggiungere allowlist POST
nuove, non montare il socket proxy scrivibile nell'istanza. Nota che aggiungere la label a un container non lo
abilita a montare socket né gli dà nuove credenziali: abilita solo restart del container dalla sua stessa
istanza via dockgate (che resta il threat model già previsto da dockgate).

---

## 7. Riutilizzo di `repo_locks.py` e serializzazione job

- Un lock per `project` protegge sia `POST /v1/git/push` (o lock separato più breve: push e deploy possono usare
  lock distinti se `push` tocca `.git` mentre deploy usa il mirror bare — **usare però lo stesso lock sul
  mirror bare** per fetch/clone del mirror così push di fetch e fetch di deploy non corrompono il mirror).
- Per i job deploy/rollback: un worker thread per progetto (o coda FIFO per `project`) che esegue **un solo
  job deploy alla volta per progetto**; job su progetti diversi possono correre in parallelo (limitare comunque
  concorrenza globale build a 2 per non saturare CPU/RAM del VPS Hetzner durante `docker build` — es. semaforo
  globale `BoundedSemaphore(2)` attorno a `compose build`).
- I `job_id` non vengono mai cancellati mentre il client potrebbe interrogarli: retention job store almeno 24 ore
  (o ultimi 200 job per progetto), persistenza su disco con flush prima di rispondere al client. Se il container
  broker viene riavviato mentre un job era `running`, all'avvio marcali come `failed` con
  `error: "broker restarted during job execution; check deploy_status and container health before retrying"`
  e `rolled_back: false` — non rilanciarli in automatico all'avvio (rischio doppio deploy concorrente).

---

## 8. Configurazione proposta per `server-config` (diff / blocchi da applicare in sessione separata)

> Tutti i blocchi sotto sono **proposte** da adattare ai file compose reali dopo `[VERIFICA LIVE]` dei nomi dei
> file (`/srv/kimi-bridge/...` e repo `server-config`). Non applicare a caldo senza `docker compose config` e
> finestra di deploy controllata.

### 8.1 Nuovo stack `/srv/kimi-deploy-broker/`

Struttura file su host da creare (tutti i file con secret `root:root` `0600`, directory `secrets` `0700`):

```
/srv/kimi-deploy-broker/
├── docker-compose.yml
├── Dockerfile
├── requirements.txt                 # pinnato (es. requests==..., httpx/yaml come richiesto)
├── app/
│   ├── server.py                    # HTTP server (stdlib ThreadingHTTPServer o FastAPI già in uso)
│   ├── auth.py                      # X-Agent-Token + hash sha256 + ACL per progetto
│   ├── git_ops.py                   # push/fetch/sync_refs con GIT_ASKPASS e safe.directory
│   ├── deploy_ops.py                # plan, pipeline deploy, rollback, release store, smoke
│   └── config.py                    # caricamento deploy.yml validato
├── config/
│   └── deploy.yml                   # 0600 root:root (non contiene token, solo path e nomi)
├── secrets/
│   ├── agent-tokens.json            # 0600 root:root — hash token per istanza
│   └── forgejo-finance.token        # 0600 root:root — token scoped write:repository repo singolo
└── state/                           # 0700 root:root (montato /var/lib/kimi-broker)
    ├── mirrors/
    ├── releases/
    └── jobs/
```

`Dockerfile` proposto (bookworm slim, Python 3.11, git, docker CLI + compose plugin + buildx plugin da immagine
ufficiale docker):

```dockerfile
FROM docker:28-cli AS dockercli

FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
WORKDIR /opt/kimi-broker
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ ./app/
ENV PYTHONUNBUFFERED=1 DOCKER_HOST=unix:///var/run/docker.sock
# NON avviare come non-root: deve leggere .env/stack root 0700 e scrivere release file 0600.
ENTRYPOINT ["python", "-m", "app.server", "--host", "0.0.0.0", "--port", "8080", "--config", "/etc/kimi-broker/deploy.yml"]
```

`docker-compose.yml` proposto per il broker (rete `kimi-broker-finance` esterna creata una tantum, `kimi-net`
esterna già esistente):

```yaml
services:
  deploy-broker:
    build: .
    image: kimi-deploy-broker:local
    container_name: kimi-deploy-broker
    user: "0:0"
    restart: unless-stopped
    read_only: true
    working_dir: /opt/kimi-broker
    environment:
      PYTHONDONTWRITEBYTECODE: "1"
      NO_PROXY: "forgejo,localhost,127.0.0.1"
      no_proxy: "forgejo,localhost,127.0.0.1"
      KIMI_BROKER_TOKENS_FILE: /run/secrets/agent-tokens.json
      KIMI_BROKER_STATE_DIR: /var/lib/kimi-broker
    tmpfs:
      - /tmp:rw,nosuid,nodev,size=64m,mode=1777
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      # Path 1:1 con l'host per bind mount compose e workspace git:
      - /srv/kimi-bridge/projects:/srv/kimi-bridge/projects:rw
      - /srv/finance-assistant:/srv/finance-assistant:rw
      # Config e secret solo lettura, root-only sull'host:
      - /srv/kimi-deploy-broker/config/deploy.yml:/etc/kimi-broker/deploy.yml:ro
      - /srv/kimi-deploy-broker/secrets/agent-tokens.json:/run/secrets/agent-tokens.json:ro
      - /srv/kimi-deploy-broker/secrets/forgejo-finance.token:/run/secrets/forgejo-finance.token:ro
      # Stato persistente broker:
      - /srv/kimi-deploy-broker/state:/var/lib/kimi-broker:rw
    networks:
      kimi-broker-finance:
        aliases: ["kimi-deploy-broker"]
      kimi-net:
        aliases: ["kimi-deploy-broker-git"]
    expose:
      - "8080"
    # Nessuna sezione ports:, nessun provider Traefik, nessuna label Traefik.
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:8080/healthz"]
      interval: 15s
      timeout: 5s
      retries: 5
      start_period: 10s

networks:
  kimi-broker-finance:
    external: true
  kimi-net:
    external: true
```

Nota `tmpfs /tmp`: non aggiungere il flag `noexec` a `/tmp` (o al mount dedicato askpass), perché git invoca lo
script `GIT_ASKPASS` con `exec` diretto e su un filesystem `noexec` fallirebbe con `EACCES`. Mantenere invece
`suid/nodev` disattivi (`nosuid,nodev`) come nel blocco sopra. In alternativa, per mantenere `/tmp` `noexec`,
montare un tmpfs separato solo per gli askpass (es. `/run/kimi-askpass` con `rw,nosuid,nodev,exec,size=8m,mode=0700`)
e passare quella directory come base `dir=` a `tempfile.mkdtemp`.

Creazione rete interna (una volta):

```
docker network create --driver bridge --internal kimi-broker-finance
```

### 8.2 Diff proposto sul servizio istanza `kimi-bridge-finance` (stack `/srv/kimi-bridge`)

Nel file compose che definisce `kimi-bridge-<svc>` (`[VERIFICA LIVE]` nome file e servizio esatto, probabilmente
in `/srv/kimi-bridge/docker-compose*.yml` o per-progetto):

```yaml
services:
  kimi-bridge-finance:                       # nome servizio reale da VERIFICA LIVE
    # ... campi esistenti invariati (read_only, user 1000:1000, HOME=/tmp, DOCKER_HOST dockgate, ecc.) ...
    working_dir: /workspace                  # garantisce che args relativi ".mcp-servers/..." risolvano a /workspace/...
    environment:
      # ... env esistenti preservate ...
      # URL broker interno (uguale per git-forgejo e deploy-manager); i client non usano proxy per fetch nativo:
      GIT_FORGEJO_BROKER_URL: "http://kimi-deploy-broker:8080"
      DEPLOY_BROKER_URL: "http://kimi-deploy-broker:8080"
      # Progetto di default per i tool che omettono 'project':
      GIT_FORGEJO_PROJECT: "finance"
      DEPLOY_PROJECT: "finance"
      # Token del broker per singola istanza letto da file read-only montato da secret host
      # (in alternativa impostare le variabili *_TOKEN direttamente via env secret compose senza montare file):
      GIT_FORGEJO_BROKER_TOKEN_FILE: "/run/secrets/kimi-broker-agent-token"
      DEPLOY_BROKER_TOKEN_FILE: "/run/secrets/kimi-broker-agent-token"
      # Non necessario per fetch nativo, ma utile se un futuro client rispettasse HTTP_PROXY:
      NO_PROXY: "${NO_PROXY:-localhost,127.0.0.1},kimi-deploy-broker"
      no_proxy: "${no_proxy:-localhost,127.0.0.1},kimi-deploy-broker"
    secrets:
      - source: finance_kimi_broker_token
        target: kimi-broker-agent-token
        mode: 0444        # il processo MCP gira come uid 1000 e deve poter leggere il file secret del broker!
    networks:
      # rete esistente kimi-finance preservata, NON rimuoverla:
      kimi-finance: {}
      kimi-broker-finance: {}

secrets:
  finance_kimi_broker_token:
    file: /srv/kimi-deploy-broker/secrets/agent-token-finance

networks:
  kimi-finance:
    external: true
  kimi-broker-finance:
    external: true
```

Punti fondamentali sul mount del token broker letto da uid 1000:

- Con Docker Compose `secrets` su engine non-swarm, il file viene montato nel container tipicamente con permessi
  proprietario root ma `mode: 0444` (Compose li rende leggibili secondo `mode` richiesto). Se invece si monta un
  bind volume file semplice `- /srv/.../agent-token-finance:/run/secrets/agent-token:ro` e l'host file è
  `0600 root:root`, **l'uid 1000 dell'istanza non lo legge** (`EACCES`) e il client MCP fallirebbe con
  `TOKEN_FILE_UNREADABLE`. Due soluzioni pulite:
  1. `secrets:` compose con `mode: 0444` sopra (proprietario root ma file world-readable **solo dentro quel
     container dell'istanza** — esposizione limitata ai processi dell'istanza stessa, che è il subject autorizzato
     per quel token); file sorgente host resta `0600 root:root` (Docker daemon legge il file host come root
     prima di montarlo). `long_syntax` `mode` in compose non-swarm: verificare `[VERIFICA LIVE]` con
     `docker exec kimi-bridge-finance ls -l /run/secrets/` che l'uid 1000 legga effettivamente il file.
  2. Se l'engine montasse comunque `0600 root:root`, usare variabile d'ambiente nel compose (`DEPLOY_BROKER_TOKEN_FILE`
     non serve; impostare `GIT_FORGEJO_BROKER_TOKEN` e `DEPLOY_BROKER_TOKEN` tramite `env_file` o `environment`
     interpolato da file root-only letto da compose come root, senza scrivere il valore nel repo):
     `GIT_FORGEJO_BROKER_TOKEN: ${FINANCE_BROKER_TOKEN}` passato a `docker compose` dalla shell root sul server,
     oppure piccolo entrypoint helper sull'host che esporta il token nel solo `env` del processo istanza. Attenzione:
     un token in `Config.Env` del container istanza è leggibile via `docker inspect` da chi ha già accesso al daemon
     sull'host (cioè root/dockgate — dockgate redatta `Config.Env` per container non propri), non da altre istanze
     per via di dockgate. Preferire comunque il file secret con permessi corretti e verificarlo con test di lettura
     come uid 1000: `docker exec -u 1000:1000 kimi-bridge-finance test -r /run/secrets/kimi-broker-agent-token`.

- Non aggiungere in `.kimi-code/mcp.json` gli `env` con il token (`GIT_FORGEJO_BROKER_TOKEN`,
  `DEPLOY_BROKER_TOKEN`) **né con i path dei token file** (`GIT_FORGEJO_BROKER_TOKEN_FILE`,
  `DEPLOY_BROKER_TOKEN_FILE`) passati tramite wizard `plan.envVars`: tutte le variabili con `TOKEN` nel nome
  sono marcate `secret: true` nei `metadata.json` perché il gate CI `validate-env-secrets.mjs` lo richiede su
  qualsiasi nome che contiene `TOKEN` (anche se `*_TOKEN_FILE` contiene solo un percorso). Con `secret: true` e
  valori passati dal wizard, l'installer dev-suite attiva `secret-env-launch.mjs` che legge da
  `~/.dev-suite/env/<storeId>.json` (con `HOME=/tmp` nell'istanza quel file non è persistente né presente se
  generato da un altro utente/macchina). Passare broker URL/progetto/token-file da **env del container istanza
  via compose**, come sopra, evita del tutto il secret launcher, lascia `.kimi-code/mcp.json` pulito e privo di
  segreti, e mantiene i path relativi funzionanti.

### 8.3 `.kimi-code/mcp.json` risultante nel workspace `/srv/kimi-bridge/projects/finance`

Forma generata dalla dev-suite quando i due server sono installati e nessun `env` viene iniettato nella entry
(le variabili arrivano dall'ambiente del processo Kimi ereditato dal compose istanza, vedi §8.2):

```json
{
  "mcpServers": {
    "git-forgejo": {
      "command": "node",
      "args": [".mcp-servers/git-forgejo/dist/index.js"],
      "toolTimeoutMs": 120000
    },
    "deploy-manager": {
      "command": "node",
      "args": [".mcp-servers/deploy-manager/dist/index.js"],
      "toolTimeoutMs": 300000
    }
  }
}
```

- Nessun `"type": "stdio"` (Kimi non lo documenta), nessun `uv run`, nessun path `C:/...`, nessun `cwd` hardcoded
  Linux (il `cwd` è garantito da `working_dir: /workspace` nel compose dell'istanza; il writer preserva comunque
  un eventuale `cwd` già presente).
- `toolTimeoutMs` sono già dichiarati come campi `toolTimeoutMs` nei `metadata.json` dei due server e vengono
  propagati automaticamente da `installation.service.ts` al writer Kimi (`git-forgejo`: `120000` ms = 2 min;
  `deploy-manager`: `300000` ms = 5 min, con budget di attesa client predefinito di `240000` ms = 4 min:
  regola da rispettare sempre se si cambia `DEPLOY_MCP_WAIT_TIMEOUT_MS`, `toolTimeoutMs >= wait_timeout + 30000`).
- I bundle in `.mcp-servers/git-forgejo/` e `.mcp-servers/deploy-manager/` vengono committati insieme al config:
  nella dev-suite `.mcp-servers/` non è in `.gitignore` di proposito, così un clone o un container che monta il
  workspace ha subito i file `dist/index.js` self-contained senza `npm install`.

### 8.4 Pulizia della voce PC-only `server-mgmt` da `.kimi-code/mcp.json`

La voce `server-mgmt` (path `C:/Users/...` e `uv run`) funziona solo sul PC Windows. Regole di igiene:

1. **Rimuoverla dal `.kimi-code/mcp.json` di progetto committato** e spostarla nella config **user-level** del
   solo PC Windows: `C:\Users\mario\.kimi-code\mcp.json` (ovvero `$KIMI_CODE_HOME/mcp.json` sul PC). Così non entra
   più nel repository e non arriva mai al container Linux. Ricordare che in Kimi la entry project-level ha
   precedenza su quella user-level con lo stesso nome: non tenere due entry omonime in conflitto.
2. Se per qualche motivo deve restare temporaneamente nel file committato (non consigliato come soluzione
   definitiva), è supportato `"enabled": false` (documentato in Kimi), che ora il writer della dev-suite
   **preserva** alle sincronizzazioni successive — ma non affidarsi a un eventuale override user-level `enabled: true`
   senza verificarne la semantica di merge nella versione Kimi installata.
3. Cosa fa ora dev-suite per proteggere l'utente (già implementato e testato):
   - Non riscrive mai le entry estranee (`server-mgmt` resta byte-identica se non gestita).
   - Non cancella più come “stale” né durante uninstall entry machine-local (`uv`, script `.py`, path assoluto
     macchina fuori da `.mcp-servers/`) anche se un vecchio manifest `.dev-suite.json` / `.dev-suite-manifest.json`
     ne elencasse il nome per errore. Le normali entry stale dei bundle dev-suite continuano a essere rimosse.
   - Preserva i campi documentati Kimi (`enabled`, `toolTimeoutMs`, `startupTimeoutMs`, `enabledTools`,
     `disabledTools`, `cwd`) sulle entry gestite riscritte, senza fondere vecchi `env`/`command`/`args` o residui
     HTTP (`url`/`type`).
   - Espone `findNonPortableKimiEntries(configText)` per segnalare in diagnostica entry con `uv` o path
     assoluti macchina (`C:/...`, `/home/...`) fuori da `.mcp-servers/`.

---

## 9. Modifiche alla codebase dev-suite già pronte da copiare sul VPS (elenco file artefatto)

I client sono self-contained e pronti in dev-suite (dopo `npm run build` in `mcp-servers/`):

- `mcp-servers/git-forgejo/dist/index.js` (+ `metadata.json`, `package.json`) →
  `/srv/kimi-bridge/projects/<p>/.mcp-servers/git-forgejo/...`
- `mcp-servers/deploy-manager/dist/index.js` (+ `metadata.json`, `package.json`) →
  `/srv/kimi-bridge/projects/<p>/.mcp-servers/deploy-manager/...`

La struttura `cli/catalog/mcp-servers/` viene generata con `cd cli && npm run catalog` (solo dopo build di tutti i
`dist/`, perché `copy-catalog.mjs` esce con errore 1 se manca anche un solo `dist/index.js`).

Nota avvio in istanza: `read_only: true` del container non impedisce a `node` di leggere `dist/index.js` dal
bind mount `/workspace`, né impedisce a `git` di operare sul bind mount scrivibile `/workspace`. Verificare che
`dist/` dei nuovi bundle non abbia permessi `0600 root` sull'host: devono essere leggibili da uid 1000 (`0644`
file, `0755` directory — `chmod -R a+rX .mcp-servers/git-forgejo .mcp-servers/deploy-manager` da root sul host).

---

## 10. Checklist ordinata di applicazione e test per la sessione `server-config`

Eseguire in questo ordine, verificando ogni gate prima di passare al successivo. **Nessun passo richiede di
indebolire dockgate, socket-proxy, Squid o Traefik.**

1. **Backup e verifica live preliminare (sola lettura)**
   - Leggere versione Forgejo (`GET /api/v1/version` o `docker exec forgejo ...`), config `issue-bot-src`
     (`deploy_agent.py`, `deploy_handler.py`, `deploy.yml`, `repo_locks.py`), `dockgate/main.go` (chiave e valore
     label `managed-by`), compose stack `/srv/kimi-bridge`, `/srv/finance-assistant/docker-compose.yml` (bind
     mount di `./app`, healthcheck, network, user dell'immagine, binary disponibili per health exec).
   - Snapshot filesystem host di `/srv/finance-assistant/docker-compose.yml` e stato compose
     (`docker compose -p finance-assistant ps`) per confronto.
2. **Creare rete interna e secret/token broker**
   - `docker network create --driver bridge --internal kimi-broker-finance` (idempotente: controllare prima se esiste).
   - Generare token casuali ad alta entropia per istanza (`openssl rand -hex 32`), salvare il plaintext solo nei
     file host `0600 root:root` `/srv/kimi-deploy-broker/secrets/agent-token-finance` (uno per istanza) e gli hash
     in `agent-tokens.json` (`0600 root:root`), con mapping `{finance: ["finance"]}` (e poi `serverconfig` solo
     quando configurato).
3. **Provisionare su Forgejo utente/token scoped per `mario/finance-assistant`** con lo script root host di §5.1
   (token file `/srv/kimi-deploy-broker/secrets/forgejo-finance.token` `0600 root:root`). Test manuale dalla shell
   root host (o `docker exec` in container temporaneo sulla rete `kimi-net` che monta **solo quel token file** in
   `0600` letto da root, poi distrutto): `git ls-remote http://forgejo:3000/mario/finance-assistant.git` con askpass
   deve riuscire; verificare che lo stesso token NON abbia accesso ad altri repo privati (es. `server-config` →
   deve risultare 401/403/404). Distruggere il container di test immediatamente.
4. **Scrivere `deploy.yml` e avviare solo il container `kimi-deploy-broker`**
   - Verificare `docker compose config` nel nuovo stack. Avviare `docker compose up -d --build deploy-broker`.
   - Verificare `docker network inspect kimi-broker-finance` (deve contenere solo `kimi-deploy-broker`).
   - Dal container broker: `docker exec kimi-deploy-broker curl -fsS http://127.0.0.1:8080/healthz` → `{"ok":true}`.
   - Dal container broker: `docker exec kimi-deploy-broker getent hosts forgejo` → IP `172.30.0.4`; test TCP
     `http://forgejo:3000` (HTTP 200/302/404 su root o `/api/v1/version` → 200). Verificare che il broker **non**
     accetti connessioni da reti non previste e non abbia porte pubblicate (`docker port kimi-deploy-broker` vuoto).
   - Test ACL con token finto/errato via `curl` da un container usa-e-getta attaccato solo a `kimi-broker-finance`
     (rimosso subito dopo): token errato → 401; token valido di `finance` con body `project: "serverconfig"` → 403.
5. **Preparare i bundle MCP e la config nel workspace `finance`**
   - Copiare/installare `.mcp-servers/git-forgejo` e `.mcp-servers/deploy-manager` da dev-suite in
     `/srv/kimi-bridge/projects/finance/.mcp-servers/...` con permessi leggibili da uid 1000.
   - Rimuovere `server-mgmt` (entry `C:/...` + `uv run`) da `.kimi-code/mcp.json` del repo (salvarlo sul PC in
     `C:\Users\mario\.kimi-code\mcp.json`) e lasciare le entry `node .mcp-servers/...` con `toolTimeoutMs` corretti.
   - Applicare il diff §8.2 al compose dell'istanza `finance` (`working_dir`, env broker, secret token file,
     rete `kimi-broker-finance` aggiunta **mantenendo** `kimi-finance`), poi ricreare solo l'istanza
     `kimi-bridge-finance` (`docker compose ... up -d kimi-bridge-finance`), verificando che i servizi
     applicativi `finance-dashboard` e `finance-mongodb` non vengano toccati da questo comando.
6. **Verifiche di lettura MCP dentro l'istanza (nessun deploy ancora)**
   - `docker exec -u 1000:1000 kimi-bridge-finance test -r /run/secrets/kimi-broker-agent-token` → exit 0.
   - `docker exec kimi-bridge-finance getent hosts kimi-deploy-broker` → risolve IP rete `kimi-broker-finance`.
   - Verificare che nel processo container istanza **non** ci sia `/var/run/docker.sock` né proxy docker scrivibile
     nuovo (`docker inspect` mounts di `kimi-bridge-finance` rispetto a prima: nessun socket docker aggiunto).
   - Lanciare Kimi nell'istanza e verificare che `git-forgejo` e `deploy-manager` compaiano tra i server MCP
     connessi (bundle avviato da `node .mcp-servers/...` in meno di pochi secondi, nessun download Python).
   - Chiamare `git_status` → risponde con branch `main`, `sha`, `dirty_files` senza diff segreti. Chiamare
     `deploy_status` (solo lettura) → risponde `deployed_sha`/`sha` e stato container (o valori iniziali se nessun
     deploy broker è ancora avvenuto: al primo giro, se il release record non esiste ancora, `deploy_status` deve
     ricavare sha/immagine dai container in esecuzione e riportare `release_record_missing: true` o `sha: null`
     senza errore fatale).
7. **Test `git_push` / `git_sync_refs` controllato**
   - Fare un commit di prova innocuo (es. riga in un file non applicativo o branch/PR di test — non forzare `main`
     se non voluto; `allowed_branches` temporaneamente può includere un branch `test/broker-push` da eliminare
     subito dopo su Forgejo) sul workspace e chiamare `git_push`.
   - Verificare che il Forgejo remoto punti allo SHA atteso, che nell'istanza `git status -sb` non mostri più
     `[ahead 1]` falso e `refs/remotes/origin/main` sia aggiornato, e che `.git/config` non contenga token.
   - Verificare che un push non-fast-forward (simulato con test di integrazione client contro broker di test)
     ritorni errore strutturato `NOT_FAST_FORWARD` senza forzare nulla. **Non testare `--force` su `main`.**
8. **Test `deploy_plan` (dry-run, zero modifiche)**
   - Chiamare `deploy_plan` (o `deploy_run({ dry_run: true })`) per `ref: "main"` e controllare che restituisca
     lo SHA candidato da Forgejo, `previous_sha`, diffstat, `services: ["dashboard"]` e healthcheck previsti,
     senza creare job né toccare `/srv/finance-assistant/app`.
9. **Primo `deploy_run` reale su `finance` con finestra controllata e rollback verificato**
   - Scegliere un commit di test sicuro già pushato su Forgejo. Chiamare `deploy_run({ ref: "<sha>" })`.
   - Verificare JSON finale `ok: true`, `rolled_back: false`, `sha` uguale a quello atteso, `duration_ms`, `steps`
     completi con `log_tail` ≤ 80 righe e privi di segreti; verificare `deploy_status` che ora mostra il nuovo SHA
     e label `ai.dgtlz.deploy.sha` aggiornata su `finance-dashboard`; verificare `https://finance.dgtlz.dev/healthz`.
   - Verificare che `.env` (`0600 root`) e `secrets/` (`0700 root`) in `/srv/finance-assistant` abbiano mtime,
     owner e contenuto invariati (confronto stat prima/dopo senza stampare `.env`).
   - Test rollback esplicito controllato: `deploy_rollback({ to_sha: "<previous_sha>" })` → verificare che lo
     stack torni al commit precedente, health ok e `rolled_back: true` nel risultato (poi eventualmente ri-deployare
     lo SHA desiderato).
   - Simulare un fallimento healthcheck (es. con un commit di test che fa rispondere male `/healthz` su un branch
     temporaneo autorizzato in `allowed_branches` solo per quel test, **non** mettendo in produzione codice rotto
     senza rete di sicurezza — fatelo solo con rollback automatico già collaudato) e verificare che il broker
     esegua `auto_rollback` e riporti `ok: false, rolled_back: true` con health ripristinata. Rimuovere subito
     il branch di test da `allowed_branches` e da Forgejo.
10. **Estensione a `serverconfig` o altri progetti (solo dopo ok su `finance`)**
    - Ripetere reti `kimi-broker-<p>`, token Forgejo scoped per repo, token broker istanza, voce in `deploy.yml`
      (path reali del progetto `serverconfig` — **non** assumere che anche `serverconfig` abbia lo stesso layout
      `app/` di finance: verificarne compose e sorgenti), mount secret e riavvio controllato di quella sola istanza.
    - Rispettare sempre la regola di non toccare `kimi-bridge-gate`, `kimi-bridge-socket-proxy` e router Traefik.

---

## 11. Riferimento comportamenti dei client MCP (dev-suite)

### `git-forgejo`

- Tool: `git_status`, `git_push`, `git_fetch`, `git_sync_refs`.
- Selezione modalità `git_push`/`git_fetch`/`git_sync_refs`: `mode: "broker" | "local" | "auto"` (default `auto`:
  usa broker se `GIT_FORGEJO_BROKER_URL` è impostato, altrimenti locale).
- In broker mode il `project` è preso da argomento `project`, oppure da `GIT_FORGEJO_PROJECT` (l'env funziona
  anche quando il path del repo ha basename `workspace`, come `/workspace`); se mancano sia l'argomento sia
  l'env → errore `INVALID_ARGUMENT` chiaro (per questo §8.2 imposta `GIT_FORGEJO_PROJECT=finance` e
  `DEPLOY_PROJECT=finance` nell'ambiente del container).
- Errori HTTP del broker nel client `git-forgejo`: `401`/`403` → `BROKER_AUTH_FAILED` (no retry); `404` →
  `BROKER_ERROR` (`broker_code: "ENDPOINT_NOT_FOUND"`); `409` con body JSON `code: "NOT_FAST_FORWARD"` →
  `NOT_FAST_FORWARD`; altri 4xx/5xx → `BROKER_ERROR`; errore di rete o timeout → `BROKER_UNAVAILABLE`. Timeout
  HTTP broker client da `GIT_FORGEJO_BROKER_TIMEOUT_MS` (default `60000` ms, min 1000 max 600000).
- Path confinement locale: `GIT_MCP_ALLOWED_ROOTS` (`path.delimiter`-separati, default `process.cwd()`), controlli
  realpath/symlink; `git -c safe.directory=<repo>` sempre presente.
- Modalità locale diretta: `FORGEJO_URL` + `FORGEJO_TOKEN`/`FORGEJO_TOKEN_FILE`, normalizzazione remote
  SSH/HTTP solo per il comando `git push`/`ls-remote` (mai `.git/config`), askpass temporaneo rimosso in `finally`,
  `force` vietato salvo `GIT_MCP_ALLOW_FORCE=1` e `force: true`, verifica `ls-remote` e `update-ref` tracking ref.

### `deploy-manager`

- Tool: `deploy_plan`, `deploy_run` (supporta `dry_run: true`), `deploy_rollback`, `deploy_status`
  (supporta `job_id` per polling diretto o solo `project` per lo stato deployment).
- Config env client: `DEPLOY_BROKER_URL`, `DEPLOY_BROKER_TOKEN` / `DEPLOY_BROKER_TOKEN_FILE`, `DEPLOY_PROJECT`,
  `DEPLOY_MCP_HTTP_TIMEOUT_MS` (default `30000`), `DEPLOY_MCP_WAIT_TIMEOUT_MS` (default `240000`),
  `DEPLOY_MCP_POLL_INTERVAL_MS` (default `2000`).
- Pattern di attesa: async job (`POST /v1/deploy/jobs` con header `Idempotency-Key`) + loop client di long-poll
  `GET /v1/deploy/jobs/:id?wait_ms=...` entro `DEPLOY_MCP_WAIT_TIMEOUT_MS`. Se il budget scade ma il job gira
  ancora, il tool ritorna un risultato **non-errore MCP** con `{ok: false, pending: true, code: "JOB_STILL_RUNNING",
  job_id, message: "... do not start a duplicate deploy ..."}`: l'agente deve chiamare `deploy_status({ job_id })`,
  mai rilanciare `deploy_run` alla cieca. Se il job termina con rollback automatico riuscito, il tool restituisce
  il JSON completo `{ok: false, rolled_back: true, ...}`.
- Dettagli HTTP implementati del client deploy-manager:
  - Su `401`/`403` risponde `isError: true` con `code: "BROKER_AUTH_FAILED"` senza mostrare il body e **senza alcun
    retry** (esattamente 1 richiesta HTTP).
  - Su `400`/`409`/`422` → `BROKER_REJECTED` (no retry, `details.reason` = testo scrubbed max 1000 char); su `404`
    → `BROKER_NOT_FOUND` (no retry).
  - Retry automatico (massimo 1 retry dopo 250 ms) solo su errore rete, timeout HTTP o `5xx` per richieste GET
    nei loop di `waitForJob` e per `POST /v1/deploy/jobs` (che riusa sempre lo stesso `Idempotency-Key` e body).
    Nessun retry automatico su `POST /v1/deploy/plan`; `deploy_status` (sia con `job_id` sia per progetto) usa
    timeout `DEPLOY_MCP_HTTP_TIMEOUT_MS` e zero retry.
  - Long-poll del job: `wait_ms = min(20000, floor(remainingBudgetMs))` sempre `>= 1`; timeout HTTP della singola
    poll = `max(DEPLOY_MCP_HTTP_TIMEOUT_MS, wait_ms + 10000)`. Il broker deve rispondere entro `wait_ms` (o appena
    il job cambia/termina). Se il server risponde non-terminale in <100 ms il client dorme
    `DEPLOY_MCP_POLL_INTERVAL_MS` prima del poll successivo.
