/** Context labels bind ciphertext to its column (AES-GCM AAD). Keep them stable forever. */
export const CryptoContext = {
  personNationalId: 'Person.nationalIdNo',
  userMfaSecret: 'User.mfaSecret',
  settingsHybridApiKey: 'SystemSettings.hybridApiKey',
  connectorSecret: 'IntegrationConnector.secret',
  apiKeySecret: 'ApiKey.secret',
  signingKeyPrivate: 'SigningKey.privateKey',
} as const;
export type CryptoContextName = (typeof CryptoContext)[keyof typeof CryptoContext];
