import { Client, type Entry } from 'ldapts';

export interface LdapRuntimeConfig {
  host: string;
  port: number;
  useLdaps: boolean;
  verifyCertificate: boolean;
  baseDn: string;
  bindDn: string;
  bindPassword: string;
  userFilter: string;
  /** Attribute names to request (mapping values) */
  attributes: string[];
  pageSize?: number;
}

/** One directory entry with every attribute flattened to a string (or list of strings). */
export type LdapEntry = Record<string, string | string[]>;

export interface LdapDirectory {
  /** Streams every matching user; returns how many were read. */
  fetchUsers(
    config: LdapRuntimeConfig,
    onEntry: (entry: LdapEntry) => Promise<void> | void,
  ): Promise<number>;
  /** Connects, binds and counts a small sample — used by the "Test connection" button. */
  test(config: LdapRuntimeConfig): Promise<{ sampleCount: number }>;
}

export const LDAP_DIRECTORY = Symbol('LDAP_DIRECTORY');

/** Active Directory `objectGUID` (16 raw bytes, mixed endian) → canonical GUID string. */
export function guidFromBuffer(buf: Buffer): string {
  if (buf.length !== 16) return buf.toString('hex');
  const hex = buf.toString('hex');
  const swap = (s: string) => s.match(/../g)!.reverse().join('');
  return [
    swap(hex.slice(0, 8)),
    swap(hex.slice(8, 12)),
    swap(hex.slice(12, 16)),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function normalize(entry: Entry, bufferAttributes: Set<string>): LdapEntry {
  const out: LdapEntry = { dn: entry.dn };
  for (const [key, raw] of Object.entries(entry)) {
    if (key === 'dn') continue;
    const toText = (v: unknown) =>
      Buffer.isBuffer(v)
        ? bufferAttributes.has(key.toLowerCase())
          ? guidFromBuffer(v)
          : v.toString('utf8')
        : String(v);
    out[key] = Array.isArray(raw) ? raw.map(toText) : toText(raw);
  }
  return out;
}

export class LdaptsDirectory implements LdapDirectory {
  private client(config: LdapRuntimeConfig): Client {
    return new Client({
      url: `${config.useLdaps ? 'ldaps' : 'ldap'}://${config.host}:${config.port}`,
      timeout: 30_000,
      connectTimeout: 10_000,
      // Never silently disable validation: the operator must opt out explicitly in the connector settings.
      tlsOptions: config.useLdaps ? { rejectUnauthorized: config.verifyCertificate } : undefined,
    });
  }

  async fetchUsers(
    config: LdapRuntimeConfig,
    onEntry: (entry: LdapEntry) => Promise<void> | void,
  ): Promise<number> {
    const client = this.client(config);
    const guidAttributes = new Set(['objectguid']);
    let count = 0;
    try {
      await client.bind(config.bindDn, config.bindPassword);
      const pages = client.searchPaginated(config.baseDn, {
        scope: 'sub',
        filter: config.userFilter,
        attributes: config.attributes,
        explicitBufferAttributes: ['objectGUID'],
        paged: { pageSize: config.pageSize ?? 500 },
      });
      for await (const page of pages) {
        for (const entry of page.searchEntries) {
          await onEntry(normalize(entry, guidAttributes));
          count++;
        }
      }
    } finally {
      await client.unbind().catch(() => undefined);
    }
    return count;
  }

  async test(config: LdapRuntimeConfig): Promise<{ sampleCount: number }> {
    const client = this.client(config);
    try {
      await client.bind(config.bindDn, config.bindPassword);
      const { searchEntries } = await client.search(config.baseDn, {
        scope: 'sub',
        filter: config.userFilter,
        attributes: ['dn'],
        sizeLimit: 10,
      });
      return { sampleCount: searchEntries.length };
    } finally {
      await client.unbind().catch(() => undefined);
    }
  }
}
