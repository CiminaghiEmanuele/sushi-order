# 🍣 Foglietto sushi

Web app per ordinare al ristorante di sushi in compagnia, senza passarsi il foglietto di carta.
Ognuno compila il proprio “foglietto” dal telefono (codice del piatto + quantità) e lo invia. Il tavolo vede
un unico foglietto con i codici già sommati, quante persone sono connesse e quante hanno finito:
basta ricopiarlo sul foglietto del ristorante.

- Frontend statico (HTML/CSS/JS, nessuna build, nessun framework), mobile-first, in italiano.
- API minima su **Azure Functions** (Node 20) gestite da **Azure Static Web Apps**.
- Dati su **Azure Table Storage** (un’entità per tavolo). Niente database da gestire.
- Nessun login, nessun account: costo in produzione praticamente nullo.

---

## Indice

1. [Come funziona](#come-funziona)
2. [Struttura del progetto](#struttura-del-progetto)
3. [Avvio in locale](#avvio-in-locale)
4. [Test](#test)
5. [Creare l’infrastruttura su Azure](#creare-linfrastruttura-su-azure)
6. [Pubblicare il codice sulla Static Web App](#pubblicare-il-codice-sulla-static-web-app)
7. [Aggiornamenti successivi](#aggiornamenti-successivi)
8. [Costi attesi](#costi-attesi)
9. [Eliminare le risorse](#eliminare-le-risorse)
10. [Sicurezza e privacy](#sicurezza-e-privacy)
11. [Riferimento API](#riferimento-api)

---

## Come funziona

### Il tavolo e il link d’invito

1. Chi arriva per primo **apre un tavolo**: inserisce il proprio nome e sceglie una **password admin**
   (da 4 a 64 caratteri). Diventa il *capotavola* 👑.
2. Riceve un **link d’invito** del tipo `https://<your-swa-url>/#/t/<id-tavolo>` da mandare agli amici
   (pulsante *Invita*: usa la condivisione del telefono o copia il link).
   L’id è casuale a 128 bit, quindi non si può indovinare, e non esiste un elenco pubblico dei tavoli.
   L’id sta dopo il `#`, quindi non finisce nei log HTTP.
3. Gli amici aprono il link, scrivono il proprio nome ed entrano. **Non serve nessuna password**.

### Il foglietto personale

- Ognuno aggiunge righe *codice piatto + quantità* (es. `42 × 2`, `105B × 1`).
  I codici sono numeri con al massimo due lettere finali.
- Finché non preme **Invia**, la bozza resta solo nel suo browser (`localStorage`): gli altri non la vedono.
- Dopo l’invio può premere **Modifica**: l’invio viene ritirato e torna in bozza.

### Il foglietto del tavolo e gli ordini numerati

- La scheda **Foglietto tavolo** mostra l’ordine in corso: i codici uguali sono **sommati**, con chi li ha
  ordinati e il totale dei piatti. Si aggiorna da solo ogni 2,5 secondi.
- In alto ci sono separatamente le persone **presenti** (attive negli ultimi 20 secondi) e quante hanno
  **inviato** (es. `✅ 2/3 hanno inviato`).
- Quando hanno inviato tutti compare **“Ordine N completo”** e si può copiare il foglietto con un tocco.
- Gli ordini sono numerati: **Ordine 1, Ordine 2, Ordine 3…** Con *Nuovo ordine* l’ordine in corso viene
  chiuso e se ne apre uno nuovo, **vuoto**. Gli ordini chiusi restano consultabili in *Ordini precedenti*.
  Nessun piatto passa da un ordine all’altro o da un tavolo all’altro.

### Password admin (per tavolo)

Le azioni che un partecipante normale non deve poter fare richiedono la password admin del tavolo,
**verificata dall’API** (non è solo un pulsante nascosto):

| Azione | Cosa fa |
|---|---|
| Correggere o togliere piatti | Cambia la quantità di un piatto inviato da qualcuno nell’ordine in corso (`0` = rimuovi) |
| Togliere una persona | La rimuove dal tavolo e cancella il suo invio nell’ordine in corso (il capotavola non si può togliere) |
| Nuovo ordine | Chiude l’Ordine N e apre l’Ordine N+1 vuoto |
| Chiudere il tavolo | Nessuno può più inviare o modificare; il foglietto resta consultabile |

- Sul server la password è salvata **solo come hash scrypt con sale casuale**, mai in chiaro.
- Chi apre il tavolo è già in modalità admin; chiunque altro può sbloccarla dall’*Area admin* se conosce la
  password. Nel browser la password resta solo in `sessionStorage` (si perde chiudendo la scheda).
- Dopo **8 tentativi sbagliati** l’area admin di quel tavolo si blocca per **5 minuti**.

### Limiti

| Limite | Valore |
|---|---|
| Persone per tavolo | 30 |
| Ordini per tavolo | 50 |
| Righe per foglietto personale | 60 |
| Quantità per riga | 1–50 |
| Durata di un tavolo | 48 ore, poi risulta scaduto |

---

## Struttura del progetto

| Percorso | Contenuto |
|---|---|
| `src/` | Frontend statico (`index.html`, `app.js`, `styles.css`) e `staticwebapp.config.json` (header di sicurezza, runtime API) |
| `api/` | Azure Functions (Node 20, modello di programmazione v4) |
| `api/src/functions/tables.js` | Unica funzione HTTP, rotta `tables/{*rest}` |
| `api/src/lib/core.js` | Logica di dominio, indipendente da HTTP e storage: validazione, ordini, aggregazione, password admin, vista pubblica |
| `api/src/lib/store.js` | Storage: **in memoria** (default) oppure **Azure Table Storage** se è impostata `TABLES_CONNECTION_STRING` |
| `preview/server.mjs` | Server locale senza dipendenze: serve `src/` e la stessa API |
| `tests/` | Test `node:test` della logica |
| `infra/main.bicep` | Infrastruttura Azure: Static Web App Free + Storage Account per Table Storage |

---

## Avvio in locale

Prerequisito: **Node.js 20** o successivo.

```powershell
git clone https://github.com/<owner>/<repo>.git
cd <repo>
```

### Senza Azurite (dati in memoria)

```powershell
npm run preview
```

Apri <http://127.0.0.1:5178>. I dati stanno in memoria: si azzerano quando fermi il server.
Il server ascolta solo su `127.0.0.1`. Per simulare più persone apri il link del tavolo in più browser
o finestre anonime: ognuno ha il proprio `localStorage`, quindi un’identità distinta.

Variabili opzionali: `PORT` (default `5178`) e `HOST` (default `127.0.0.1`).

### Con Azurite (Table Storage emulato)

[Azurite](https://learn.microsoft.com/azure/storage/common/storage-use-azurite) emula Table Storage in locale,
così provi lo stesso percorso dati della produzione e i dati sopravvivono ai riavvii del server.

```powershell
# 1. dipendenze dell'API (servono per il client Table Storage)
cd api; npm install; cd ..

# 2. in un terminale separato: emulatore Table Storage (porta 10002)
npx azurite-table --location .azurite

# 3. anteprima collegata ad Azurite
$env:TABLES_CONNECTION_STRING = "UseDevelopmentStorage=true"
npm run preview
```

Il server stampa `storage: Table Storage` all’avvio. La tabella `sushitables` viene creata automaticamente
(si cambia con `TABLES_TABLE_NAME`). La cartella `.azurite/` è già esclusa da git.

> In alternativa, con [Static Web Apps CLI](https://azure.github.io/static-web-apps-cli/) e Azure Functions
> Core Tools si può avviare la stessa app con `swa start src --api-location api`, mettendo
> `TABLES_CONNECTION_STRING` in `api/local.settings.json` (file già escluso da git).

---

## Test

```powershell
npm test
```

I test (`node:test`, nessuna dipendenza) coprono:
- due client con codici sommati;
- presenti e invii contati separatamente;
- presenza scaduta;
- nuovo ordine vuoto con lo storico;
- isolamento fra tavoli;
- password admin obbligatoria e mai esposta;
- azioni admin e blocco dopo troppi tentativi;
- modifica dell’invio e validazione delle righe.

---

## Creare l’infrastruttura su Azure

`infra/main.bicep` crea, in un resource group dedicato:

| Risorsa | SKU | Note |
|---|---|---|
| Static Web App | **Free** | Ospita il frontend e le API gestite (Node 20) |
| Storage Account | **Standard_LRS**, StorageV2 | Solo HTTPS, TLS 1.2, nessun accesso pubblico ai blob; contiene la tabella `sushitables` |

Imposta inoltre nelle **app settings** della Static Web App:
- `TABLES_CONNECTION_STRING`, calcolata al momento del deploy dalla chiave dello Storage Account (non è scritta
  da nessuna parte nel repository);
- `TABLES_TABLE_NAME`.

Parametri (tutti opzionali, nessun valore sensibile):

| Parametro | Default | Descrizione |
|---|---|---|
| `location` | `westeurope` | Regione: per la SWA Free sono ammesse `westeurope`, `centralus`, `eastus2`, `westus2`, `eastasia` |
| `staticWebAppName` | `swa-sushi-order` | Nome della Static Web App |
| `tableName` | `sushitables` | Nome della tabella |

Il nome dello Storage Account è generato in automatico (`stsushi` + hash del resource group).

### 1. Prerequisiti

- Una **subscription Azure** su cui puoi creare risorse (ruolo *Contributor* o superiore sul resource group).
- [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) 2.60 o successiva, con Bicep:
  ```powershell
  az bicep install   # oppure: az bicep upgrade
  ```
- Node.js 20+ (serve per installare le dipendenze dell’API e per la Static Web Apps CLI).

### 2. Login e scelta della subscription

```powershell
az login                                   # se hai più directory: az login --tenant <tenant-id>
az account list -o table                   # trova la subscription da usare
az account set --subscription <subscription-id>
az account show --query "{name:name, id:id}" -o table   # verifica
```

Se la subscription è nuova, registra i provider usati (basta una volta):

```powershell
az provider register -n Microsoft.Web
az provider register -n Microsoft.Storage
```

### 3. Resource group dedicato

```powershell
az group create -n <resource-group> -l westeurope
# esempio: az group create -n rg-sushi-order -l westeurope
```

### 4. Deploy del Bicep

Anteprima delle modifiche (facoltativa):

```powershell
az deployment group what-if -g <resource-group> -f infra/main.bicep
```

Deploy:

```powershell
az deployment group create -g <resource-group> -f infra/main.bicep `
  --query "properties.outputs" -o json
# parametri opzionali: --parameters staticWebAppName=<nome-swa> location=<regione>
```

Gli output contengono `url` (cioè `https://<your-swa-url>`), `staticWebAppName` e `storageAccountName`.

### 5. App settings

Le imposta il Bicep, non serve fare altro. Per controllare **solo i nomi**, senza stampare la connection string:

```powershell
(az staticwebapp appsettings list -n <nome-swa> -g <resource-group> -o json | ConvertFrom-Json).properties.PSObject.Properties.Name
# Bash: az staticwebapp appsettings list -n <nome-swa> -g <resource-group> -o json | jq -r '.properties | keys[]'
```

Devono comparire `TABLES_CONNECTION_STRING` e `TABLES_TABLE_NAME`. Se manca `TABLES_CONNECTION_STRING`,
l’API ripiega sulla memoria dell’istanza: i dati si perdono e non sono condivisi fra istanze.

---

## Pubblicare il codice sulla Static Web App

Non c’è una pipeline CI/CD: il deploy si fa dalla propria macchina con la
[Static Web Apps CLI](https://azure.github.io/static-web-apps-cli/). Il frontend non ha build, l’API sì
(solo dipendenze npm).

```powershell
# 1. dipendenze di produzione dell'API
cd api; npm ci --omit=dev; cd ..

# 2. token di deploy della SWA: solo in una variabile d'ambiente, non stamparlo e non committarlo
$env:SWA_CLI_DEPLOYMENT_TOKEN = az staticwebapp secrets list -n <nome-swa> -g <resource-group> `
  --query properties.apiKey -o tsv

# 3. pubblicazione in produzione
npx @azure/static-web-apps-cli deploy ./src --api-location ./api `
  --api-language node --api-version 20 --env production

# 4. pulizia
Remove-Item Env:SWA_CLI_DEPLOYMENT_TOKEN
```

Al termine la CLI stampa `Project deployed to https://<your-swa-url>`. Verifica:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://<your-swa-url>/                 # 200
curl.exe -s https://<your-swa-url>/api/tables/inesistente-ma-lungo-abbastanza  # {"error":"Tavolo non trovato..."}
```

Poi apri l’URL dal telefono, crea un tavolo e invita qualcuno.

> **Bash/macOS/Linux:** stessi comandi con `export SWA_CLI_DEPLOYMENT_TOKEN=$(az staticwebapp secrets list ...)`
> e `\` al posto del backtick per andare a capo.

---

## Aggiornamenti successivi

- **Solo codice** (frontend o API): ripeti i passi di [Pubblicare il codice](#pubblicare-il-codice-sulla-static-web-app).
  I tavoli in Table Storage restano.
- **Infrastruttura** (modifiche a `infra/main.bicep`): ripeti `az deployment group create` con gli stessi
  parametri. È idempotente e riscrive le app settings con la chiave attuale dello storage.
- **Rotazione della chiave dello storage** (es. se una connection string è finita in un log):
  ```powershell
  az storage account keys renew -g <resource-group> -n <storage-account> --key key1 -o none
  az deployment group create -g <resource-group> -f infra/main.bicep -o none   # riscrive TABLES_CONNECTION_STRING
  ```
- **Rigenerare il token di deploy** della SWA (se è stato esposto):
  ```powershell
  az staticwebapp secrets reset-api-key -n <nome-swa> -g <resource-group>
  ```

---

## Costi attesi

| Risorsa | Costo indicativo |
|---|---|
| Static Web App **Free** | **0 €** (include API gestite, HTTPS e 100 GB/mese di banda) |
| Storage Account Standard_LRS (Table Storage) | **Pochi centesimi al mese**: ogni tavolo occupa pochi KB, e le transazioni (polling ogni 2,5 s per persona) costano frazioni di centesimo per serata |

Totale per un uso fra amici: **circa 0 €/mese**. Prezzi aggiornati:
[Static Web Apps](https://azure.microsoft.com/pricing/details/app-service/static/) ·
[Table Storage](https://azure.microsoft.com/pricing/details/storage/tables/).
Per stare tranquilli si può impostare un budget con avviso in *Cost Management*.

I tavoli scaduti (oltre 48 ore) non sono più accessibili ma restano nella tabella. Lo spazio è irrisorio,
ma si possono cancellare in qualsiasi momento eliminando la tabella o le entità vecchie.

---

## Eliminare le risorse

Tutto vive nel resource group dedicato, quindi basta eliminarlo:

```powershell
az group delete -n <resource-group> --yes --no-wait
```

Questo cancella Static Web App, Storage Account e tutti i dati dei tavoli. L’operazione è irreversibile.

---

## Sicurezza e privacy

- **Chi ha il link entra.** Non c’è autenticazione: condividi il link solo con chi siede al tavolo.
  Il sito chiede ai motori di ricerca di non indicizzarlo (`X-Robots-Tag: noindex`).
- **Dati minimi:** solo il nome scelto da ciascuno e i codici dei piatti. Niente email, telefono o account.
- **Password admin:** sceglila diversa dalle tue password personali. Sul server c’è solo l’hash.
- **Segreti:** nel repository non ci sono chiavi, connection string o token. La connection string la
  genera il Bicep al deploy e il token di deploy si legge al momento e solo in una variabile d’ambiente.
  Non committare `api/local.settings.json` (è già in `.gitignore`).
- **Header di sicurezza** in `src/staticwebapp.config.json`: Content-Security-Policy restrittiva,
  `frame-ancestors 'none'`, `no-referrer`, `nosniff`.

---

## Riferimento API

Base: `/api`. Header facoltativi: `X-Participant: <participantId>` (lo riceve chi entra nel tavolo) e
`X-Host-Token` (lo riceve chi apre il tavolo; serve solo a mostrare il ruolo di capotavola, non autorizza azioni admin).

| Metodo e rotta | Body | Descrizione |
|---|---|---|
| `POST /tables` | `{ name, adminPassword }` | Apre un tavolo; risponde con `tableId`, `participantId` e lo stato |
| `GET /tables/{id}` | — | Stato pubblico del tavolo (ordine in corso, persone, storico) |
| `POST /tables/{id}/participants` | `{ name }` | Entra nel tavolo |
| `PUT /tables/{id}/submission` | `{ round, items: [{ code, qty }] }` | Invia il proprio foglietto per l’ordine `round` |
| `DELETE /tables/{id}/submission` | `{ round }` | Ritira il proprio invio (per modificarlo) |
| `POST /tables/{id}/admin/{azione}` | `{ password, ... }` | Azioni admin: `verify`, `rounds` (nuovo ordine), `line` (`round`, `participant`, `code`, `qty`; `qty: 0` rimuove), `remove-participant` (`participant`), `close` |

Errori: `400` dati non validi · `403` non autorizzato o password sbagliata · `404` tavolo inesistente o
scaduto · `409` ordine cambiato o tavolo chiuso · `429` troppi tentativi admin.
