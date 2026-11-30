import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  LICENSE_FEATURE_VALUES,
  computeFingerprint,
  generateKeyPair,
  issueLicense,
  verifyLicenseFile,
  type LicenseFeature,
} from './index';

const HELP = `670PASS licence tool (vendor side)

Usage:
  670pass-license keygen      [--out <dir>] [--key-id <id>] [--force]
  670pass-license fingerprint --machine-id <file|string> [--salt <text>]
  670pass-license issue       --private-key <pem> --org <name> --fingerprint <hex64> --max-profiles <n>
                              (--sla-expires <YYYY-MM-DD> | --sla-days <n>) [--key-id <id>]
                              [--features LDAP_SYNC,HYBRID_PUBLIC_VERIFIER,...] [--out <file.lic>]
  670pass-license verify       --public-key <pem> --file <file.lic> [--fingerprint <hex64>]

Features: ${LICENSE_FEATURE_VALUES.join(', ')}

Typical flow:
  1. keygen once; keep private.pem offline, put public.pem in the appliance LICENSE_PUBLIC_KEYS.
  2. Customer opens Backoffice → License and sends you the "hardware fingerprint".
  3. issue a .lic bound to that fingerprint; customer uploads it in the Backoffice.
`;

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

function need(value: string | undefined, flag: string): string {
  if (!value) fail(`missing --${flag}`);
  return value;
}

function readTextOrLiteral(value: string): string {
  return existsSync(value) ? readFileSync(value, 'utf8') : value;
}

function main(argv: string[]): void {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(HELP);
    return;
  }

  const { values } = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      out: { type: 'string' },
      'key-id': { type: 'string' },
      force: { type: 'boolean' },
      'machine-id': { type: 'string' },
      salt: { type: 'string' },
      'private-key': { type: 'string' },
      'public-key': { type: 'string' },
      org: { type: 'string' },
      fingerprint: { type: 'string' },
      'max-profiles': { type: 'string' },
      'sla-expires': { type: 'string' },
      'sla-days': { type: 'string' },
      features: { type: 'string' },
      file: { type: 'string' },
    },
  });

  switch (command) {
    case 'keygen': {
      const dir = resolve(values.out ?? 'license-keys');
      const keyId = values['key-id'] ?? 'v1';
      const privatePath = join(dir, `${keyId}.private.pem`);
      const publicPath = join(dir, `${keyId}.public.pem`);
      if (existsSync(privatePath) && !values.force)
        fail(`${privatePath} exists (use --force to overwrite)`);
      mkdirSync(dir, { recursive: true });
      const pair = generateKeyPair();
      writeFileSync(privatePath, pair.privateKeyPem, { mode: 0o600 });
      try {
        chmodSync(privatePath, 0o600);
      } catch {
        /* chmod is best-effort on Windows */
      }
      writeFileSync(publicPath, pair.publicKeyPem);
      console.log(`Private key (KEEP OFFLINE): ${privatePath}`);
      console.log(`Public key:                 ${publicPath}`);
      console.log('\nAppliance setting (LICENSE_PUBLIC_KEYS):');
      console.log(JSON.stringify({ [keyId]: pair.publicKeyPem }));
      return;
    }

    case 'fingerprint': {
      const machineId = readTextOrLiteral(need(values['machine-id'], 'machine-id'));
      console.log(computeFingerprint(machineId, values.salt ?? ''));
      return;
    }

    case 'issue': {
      const maxProfiles = Number(need(values['max-profiles'], 'max-profiles'));
      if (!Number.isInteger(maxProfiles) || maxProfiles < 1)
        fail('--max-profiles must be a positive integer');

      const issuedAt = new Date();
      let slaExpiresAt: Date;
      if (values['sla-expires']) {
        slaExpiresAt = new Date(`${values['sla-expires']}T23:59:59+09:00`); // end of day in Asia/Dili
      } else if (values['sla-days']) {
        slaExpiresAt = new Date(issuedAt.getTime() + Number(values['sla-days']) * 86_400_000);
      } else {
        fail('provide --sla-expires <YYYY-MM-DD> or --sla-days <n>');
      }
      if (Number.isNaN(slaExpiresAt.getTime())) fail('invalid SLA date');

      const features = (values.features ?? '')
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean);
      const unknown = features.filter(
        (f) => !(LICENSE_FEATURE_VALUES as readonly string[]).includes(f),
      );
      if (unknown.length) fail(`unknown feature(s): ${unknown.join(', ')}`);

      const file = issueLicense({
        privateKeyPem: readTextOrLiteral(need(values['private-key'], 'private-key')),
        keyId: values['key-id'] ?? 'v1',
        licensedOrgName: need(values.org, 'org'),
        hardwareFingerprint: need(values.fingerprint, 'fingerprint'),
        maxActiveProfiles: maxProfiles,
        issuedAt: issuedAt.toISOString(),
        slaExpiresAt: slaExpiresAt.toISOString(),
        features: features as LicenseFeature[],
      });
      const out = resolve(values.out ?? 'license.lic');
      writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);
      console.log(`Licence written to ${out}`);
      console.log(`  organisation : ${file.payload.licensedOrgName}`);
      console.log(`  profiles     : ${file.payload.maxActiveProfiles}`);
      console.log(`  support until: ${file.payload.slaExpiresAt}`);
      return;
    }

    case 'verify': {
      const file: unknown = JSON.parse(readFileSync(need(values.file, 'file'), 'utf8'));
      const result = verifyLicenseFile(
        file,
        readTextOrLiteral(need(values['public-key'], 'public-key')),
        values.fingerprint,
      );
      console.log(JSON.stringify(result, null, 2));
      if (!result.signatureValid || result.fingerprintMatches === false) process.exit(2);
      return;
    }

    default:
      fail(`unknown command "${command}". Run with --help.`);
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  fail((error as Error).message);
}
