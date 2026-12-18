# sushi-order — Foglietto sushi

App per ordinare sushi al ristorante in compagnia: ognuno compila il proprio “foglietto” dal telefono
(codice piatto + quantità), lo invia, e il tavolo vede un unico foglietto con i codici già sommati,
quante persone sono connesse e quante hanno finito. “Aggiungi piatti” apre un nuovo giro che parte vuoto;
i giri precedenti restano consultabili nello storico del tavolo.

## Come funziona

- **Nessun login.** Chi apre il tavolo diventa il *capotavola* (👑): riceve un token segreto salvato solo
  nel suo browser ed è l’unico che può avviare un nuovo giro.
- **Link d’invito non enumerabile** (`/#/t/<id casuale a 128 bit>`), nessun elenco pubblico dei tavoli.
  L’id sta nel fragment `#`, quindi non finisce nei log HTTP.
- **Bozza personale**: finché non premi *Invia*, i tuoi piatti restano nel tuo browser (localStorage).
  Dopo l’invio puoi *Modificare* (l’invio viene ritirato e torna in bozza).
- **Foglietto del tavolo**: somma gli stessi codici, indica chi li ha ordinati, conta separatamente
  *presenti* (polling negli ultimi 20 s) e *inviati*. Aggiornamento ogni 2,5 s via polling.
- **Giri isolati**: un invio pensato per un giro chiuso viene rifiutato; nessun piatto passa fra giri o tavoli.
- I tavoli scadono dopo 48 ore.

## Struttura

| Cartella | Contenuto |
|---|---|
| `src/` | Frontend statico (HTML/CSS/JS, nessuna build) + `staticwebapp.config.json` |
| `api/` | Azure Functions (Node, modello v4): un’unica funzione HTTP `tables/{*rest}` |
| `api/src/lib/core.js` | Logica di dominio condivisa (validazione, giri, aggregazione, vista pubblica) |
| `api/src/lib/store.js` | Storage: **in memoria** (default) o **Azure Table Storage** se configurato |
| `preview/server.mjs` | Server locale senza dipendenze: serve `src/` e la stessa API con storage in memoria |
| `tests/` | Test `node:test` della logica (due client, isolamento, nuovo giro, permessi) |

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
