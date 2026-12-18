# sushi-order — Foglietto sushi

App per ordinare sushi al ristorante in compagnia: ognuno compila il proprio “foglietto” dal telefono
(codice piatto + quantità), lo invia, e il tavolo vede un unico foglietto con i codici già sommati,
quante persone sono connesse e quante hanno finito. Ogni foglietto è un ordine numerato (**Ordine 1, 2, 3…**):
“Nuovo ordine” apre l’ordine successivo, che parte vuoto; gli ordini precedenti restano consultabili nello storico.

## Come funziona

- **Nessun login.** Chi apre il tavolo diventa il *capotavola* (👑) e sceglie una **password admin**.
  Gli altri entrano dal link, compilano e inviano senza password.
- **Password admin** (verificata dall’API, non solo nascosta nella UI): salvata sul server solo come hash
  scrypt con sale casuale; nel browser resta in `sessionStorage` della scheda che l’ha usata. Dopo 8 tentativi
  sbagliati l’area admin del tavolo si blocca per 5 minuti. Serve per:
  - correggere la quantità o togliere un piatto inviato da qualcuno nell’ordine in corso;
  - togliere una persona dal tavolo (il suo invio nell’ordine in corso viene cancellato);
  - chiudere l’ordine in corso e iniziare il **nuovo ordine** (Ordine N+1);
  - **chiudere il tavolo** (nessuno può più inviare o modificare; il foglietto resta consultabile).
- **Link d’invito non enumerabile** (`/#/t/<id casuale a 128 bit>`), nessun elenco pubblico dei tavoli.
  L’id sta nel fragment `#`, quindi non finisce nei log HTTP.
- **Bozza personale**: finché non premi *Invia*, i tuoi piatti restano nel tuo browser (localStorage).
  Dopo l’invio puoi *Modificare* (l’invio viene ritirato e torna in bozza).
- **Foglietto del tavolo** (= ordine in corso): somma gli stessi codici, indica chi li ha ordinati, conta separatamente
  *presenti* (polling negli ultimi 20 s) e *inviati*; quando hanno inviato tutti mostra “Ordine N completo”.
  Aggiornamento ogni 2,5 s via polling.
- **Ordini isolati**: un invio pensato per un ordine chiuso viene rifiutato; nessun piatto passa fra ordini o tavoli.
- I tavoli scadono dopo 48 ore.

### API admin

`POST /api/tables/{id}/admin/{azione}` con `{"password": "..."}` nel body; azioni: `verify`, `rounds`
(nuovo ordine), `line` (`round`, `participant`, `code`, `qty`; `qty: 0` rimuove), `remove-participant`
(`participant`), `close`. Password sbagliata → `403`, troppi tentativi → `429`.

## Struttura

| Cartella | Contenuto |
|---|---|
| `src/` | Frontend statico (HTML/CSS/JS, nessuna build) + `staticwebapp.config.json` |
| `api/` | Azure Functions (Node, modello v4): un’unica funzione HTTP `tables/{*rest}` |
| `api/src/lib/core.js` | Logica di dominio condivisa (validazione, ordini, aggregazione, password admin, vista pubblica) |
| `api/src/lib/store.js` | Storage: **in memoria** (default) o **Azure Table Storage** se configurato |
| `preview/server.mjs` | Server locale senza dipendenze: serve `src/` e la stessa API con storage in memoria |
| `tests/` | Test `node:test` della logica (due client, isolamento, nuovo ordine, password admin) |

## Anteprima locale

```powershell
npm run preview   # http://127.0.0.1:5178
npm test
```

L’anteprima usa uno storage **in memoria**: i dati si azzerano al riavvio e il server ascolta solo su
`127.0.0.1`, quindi non è raggiungibile da altri dispositivi. Per provarla “da più persone” apri il link
in più browser/finestre anonime: ognuno ha un proprio localStorage e quindi un’identità distinta.

## Produzione (Azure Static Web Apps)

- `app_location: src`, `api_location: api`, nessun `output_location` (niente build del frontend).
- Impostare l’app setting `TABLES_CONNECTION_STRING` (connection string di uno Storage Account) per usare
  Azure Table Storage: un’entità per tavolo (`PartitionKey` = id tavolo), concorrenza ottimistica tramite ETag.
  Tabella predefinita `sushitables` (override con `TABLES_TABLE_NAME`), creata automaticamente.
- **Senza** quella variabile l’API ripiega sulla memoria dell’istanza Functions: va bene solo per prove,
  perché i dati si perdono e non sono condivisi fra istanze.
- In locale con Azure Functions Core Tools si può usare Azurite: `TABLES_CONNECTION_STRING=UseDevelopmentStorage=true`.

### Deploy (Bicep + SWA CLI)

`infra/main.bicep` crea una Static Web App **Free** (API gestite, Node 20) e uno Storage Account
`Standard_LRS` con la tabella `sushitables`, e imposta `TABLES_CONNECTION_STRING`/`TABLES_TABLE_NAME`
nelle app settings della SWA.

```powershell
az group create -n rg-sushi-order -l westeurope
az deployment group create -g rg-sushi-order -f infra/main.bicep
cd api; npm install --omit=dev; cd ..
$env:SWA_CLI_DEPLOYMENT_TOKEN = az staticwebapp secrets list -n swa-sushi-order -g rg-sushi-order --query properties.apiKey -o tsv
npx @azure/static-web-apps-cli deploy ./src --api-location ./api --api-language node --api-version 20 --env production
```

Non c'è una pipeline CI/CD: il deploy si lancia a mano.
