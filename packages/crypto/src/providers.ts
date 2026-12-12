import { KEY_BYTES } from './aead';

/** Supplies master keys. Only the API and worker hold them, and only in memory. */
export interface KeyProvider {
  /** The key new user keys are wrapped with. */
  current(): Promise<{ kekId: string; key: Buffer }>;
  /** A key by id, for unwrapping keys made earlier (before a rotation). */
  get(kekId: string): Promise<Buffer>;
}

export { EXAMPLE_MASTER_KEY } from '@sealdoc/shared';

export function parseMasterKey(base64: string): Buffer {
  const key = Buffer.from(base64.trim(), 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `master key must be ${KEY_BYTES} bytes, base64-encoded (openssl rand -base64 32)`,
    );
  }
  return key;
}

/**
 * Master key from an environment variable. On Cloud Run that variable is itself filled from
 * Secret Manager (`--set-secrets`), so the key is never in the repo or the image.
 */
export class EnvKeyProvider implements KeyProvider {
  private readonly key: Buffer;

  constructor(
    base64Key: string,
    private readonly kekId = 'env:v1',
  ) {
    this.key = parseMasterKey(base64Key);
  }

  current() {
    return Promise.resolve({ kekId: this.kekId, key: this.key });
  }

  get(kekId: string) {
    if (kekId !== this.kekId) return Promise.reject(new Error(`unknown master key ${kekId}`));
    return Promise.resolve(this.key);
  }
}

/** The part of the Secret Manager client this provider uses; a fake stands in for it in tests. */
export interface SecretVersionReader {
  accessSecretVersion(request: {
    name: string;
  }): Promise<
    [{ payload?: { data?: Uint8Array | string | null } | null; name?: string | null }, ...unknown[]]
  >;
}

/**
 * Master key read from Google Secret Manager at startup and kept in memory.
 * `secretName` is `projects/<p>/secrets/<s>/versions/<v>`; the resolved version becomes the kekId,
 * so after a rotation older wrapped keys still name the version that opens them.
 */
export class SecretManagerKeyProvider implements KeyProvider {
  private readonly cache = new Map<string, Promise<Buffer>>();
  private currentId: Promise<string> | null = null;

  constructor(
    private readonly secretName: string,
    private readonly client?: SecretVersionReader,
  ) {}

  private async reader(): Promise<SecretVersionReader> {
    if (this.client) return this.client;
    const { SecretManagerServiceClient } = await import('@google-cloud/secret-manager');
    return new SecretManagerServiceClient() as unknown as SecretVersionReader;
  }

  private async fetch(name: string): Promise<{ id: string; key: Buffer }> {
    const [version] = await (await this.reader()).accessSecretVersion({ name });
    const data = version.payload?.data;
    if (!data) throw new Error('master key secret is empty');
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    return { id: `gsm:${version.name ?? name}`, key: parseMasterKey(text) };
  }

  async current() {
    this.currentId ??= this.fetch(this.secretName).then(({ id, key }) => {
      this.cache.set(id, Promise.resolve(key));
      return id;
    });
    const kekId = await this.currentId;
    return { kekId, key: await this.get(kekId) };
  }

  get(kekId: string): Promise<Buffer> {
    if (!kekId.startsWith('gsm:')) return Promise.reject(new Error(`unknown master key ${kekId}`));
    let hit = this.cache.get(kekId);
    if (!hit) {
      hit = this.fetch(kekId.slice(4)).then(({ key }) => key);
      this.cache.set(kekId, hit);
    }
    return hit;
  }
}

export interface KeyProviderConfig {
  KEY_PROVIDER: 'env' | 'secret-manager';
  MASTER_KEY?: string | undefined;
  MASTER_KEY_ID?: string | undefined;
  MASTER_KEY_SECRET?: string | undefined;
}

export function keyProviderFromEnv(env: KeyProviderConfig): KeyProvider {
  if (env.KEY_PROVIDER === 'secret-manager') {
    if (!env.MASTER_KEY_SECRET) throw new Error('MASTER_KEY_SECRET is required for secret-manager');
    return new SecretManagerKeyProvider(env.MASTER_KEY_SECRET);
  }
  if (!env.MASTER_KEY) throw new Error('MASTER_KEY is required for the env key provider');
  return new EnvKeyProvider(env.MASTER_KEY, env.MASTER_KEY_ID ?? 'env:v1');
}
