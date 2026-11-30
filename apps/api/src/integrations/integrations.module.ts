import { Global, Module } from '@nestjs/common';
import { ApiKeyHmacGuard } from './api-key-hmac.guard.js';
import { ApiKeysService } from './api-keys.service.js';
import { InboundController } from './inbound.controller.js';
import { IntegrationsController } from './integrations.controller.js';
import { LDAP_DIRECTORY, LdaptsDirectory } from './ldap/ldap-directory.js';
import { LdapService } from './ldap/ldap.service.js';

@Global()
@Module({
  controllers: [IntegrationsController, InboundController],
  providers: [
    ApiKeysService,
    ApiKeyHmacGuard,
    LdapService,
    { provide: LDAP_DIRECTORY, useFactory: () => new LdaptsDirectory() },
  ],
  exports: [ApiKeysService, LdapService],
})
export class IntegrationsModule {}
