import { lookup } from 'dns/promises';
import { existsSync, realpathSync } from 'fs';
import { isIP } from 'net';
import { isAbsolute, relative, resolve } from 'path';
import { InvalidImageError } from './errors';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
]);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal'];

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    .toLowerCase();
  const version = isIP(ip);
  if (version === 4) {
    return isPrivateIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    const mappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDotted) {
      return isPrivateIpv4(mappedDotted[1]);
    }
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export async function assertSafeImageUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InvalidImageError(`Invalid image URL: ${rawUrl}`, { url: rawUrl });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new InvalidImageError(`Blocked image URL with unsupported protocol: ${parsed.protocol}`, {
      url: rawUrl,
    });
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new InvalidImageError(
      `Blocked image URL targeting private or loopback host: ${hostname}`,
      { url: rawUrl }
    );
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new InvalidImageError(
        `Blocked image URL targeting private or loopback IP: ${hostname}`,
        { url: rawUrl }
      );
    }
    return parsed;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new InvalidImageError(
      `Failed to resolve image URL host: ${hostname}`,
      { url: rawUrl },
      error as Error
    );
  }

  if (addresses.length === 0) {
    throw new InvalidImageError(`Image URL host did not resolve to any IP: ${hostname}`, {
      url: rawUrl,
    });
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new InvalidImageError(
        `Blocked image URL resolving to private or loopback IP: ${hostname} -> ${entry.address}`,
        { url: rawUrl }
      );
    }
  }

  return parsed;
}

function isPathInsideDir(candidatePath: string, rootDir: string): boolean {
  const rel = relative(rootDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function normalizeRoot(dir: string): string {
  const resolved = resolve(dir);
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved;
  } catch {
    return resolved;
  }
}

export interface SafeLocalMediaPathOptions {
  baseDir?: string;
  extraAllowedDirs?: string[];
  errorFactory?: (message: string) => Error;
}

export function resolveSafeLocalMediaPath(
  inputPath: string,
  options: SafeLocalMediaPathOptions = {}
): string {
  const createError = options.errorFactory ?? ((msg: string): Error => new InvalidImageError(msg));
  if (!inputPath || inputPath.includes('\0')) {
    throw createError(`Invalid media path: ${inputPath}`);
  }

  const baseDir = resolve(options.baseDir ?? process.cwd());
  const envDirs = (process.env.XHS_ALLOWED_MEDIA_DIRS ?? '')
    .split(process.platform === 'win32' ? ';' : ':')
    .map((d) => d.trim())
    .filter(Boolean);

  const allowedRoots = [baseDir, ...(options.extraAllowedDirs ?? []), ...envDirs].map(
    normalizeRoot
  );

  const resolvedPath = resolve(baseDir, inputPath);
  const canonicalTarget = existsSync(resolvedPath)
    ? ((): string => {
        try {
          return realpathSync(resolvedPath);
        } catch {
          return resolvedPath;
        }
      })()
    : resolvedPath;

  const isAllowed = allowedRoots.some(
    (root) => isPathInsideDir(resolvedPath, root) && isPathInsideDir(canonicalTarget, root)
  );

  if (!isAllowed) {
    throw createError(`Path traversal blocked: media path escapes allowed directory: ${inputPath}`);
  }

  return canonicalTarget;
}
