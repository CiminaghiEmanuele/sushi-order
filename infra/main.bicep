// Infrastruttura minima: Static Web App (Free, API gestite) + Storage Account per Table Storage.
// Deploy: az deployment group create -g <rg> -f infra/main.bicep
targetScope = 'resourceGroup'

@description('Regione delle risorse (la SWA Free è disponibile in westeurope, centralus, eastus2, westus2, eastasia).')
param location string = 'westeurope'

@description('Nome della Static Web App.')
param staticWebAppName string = 'swa-sushi-order'

@description('Nome della tabella usata dall\'API.')
param tableName string = 'sushitables'

var storageName = 'stsushi${uniqueString(resourceGroup().id)}'
var tags = { app: 'sushi-order' }

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    accessTier: 'Hot'
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: true // le API gestite della SWA usano la connection string
  }
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource table 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  parent: tableService
  name: tableName
}

resource swa 'Microsoft.Web/staticSites@2023-12-01' = {
  name: staticWebAppName
  location: location
  tags: tags
  sku: { name: 'Free', tier: 'Free' }
  properties: {
    stagingEnvironmentPolicy: 'Disabled'
    allowConfigFileUpdates: true
  }
}

resource swaSettings 'Microsoft.Web/staticSites/config@2023-12-01' = {
  parent: swa
  name: 'appsettings'
  properties: {
    TABLES_CONNECTION_STRING: 'DefaultEndpointsProtocol=https;AccountName=${storage.name};AccountKey=${storage.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'
    TABLES_TABLE_NAME: table.name
  }
}

output staticWebAppName string = swa.name
output url string = 'https://${swa.properties.defaultHostname}'
output storageAccountName string = storage.name
