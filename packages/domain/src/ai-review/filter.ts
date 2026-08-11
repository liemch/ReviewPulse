/**
 * Secret/file filter before AI provider payloads.
 * Never log filtered raw content.
 */

import type { FilteredDiffFile } from "./types.js";

const EXCLUDED_PATH_PATTERNS: RegExp[] = [
  /(^|\/)\.env$/i,
  /(^|\/)\.env\.[^/]+$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /(^|\/)id_rsa[^/]*$/i,
  /(^|\/)id_ed25519[^/]*$/i,
  /(^|\/)id_dsa[^/]*$/i,
  /(^|\/)\.aws\/credentials$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.yarnrc(?:\.yml)?$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)\.kube\/config$/i,
  /(^|\/)credentials\.json$/i,
  /(^|\/)service-account\.json$/i,
  /(^|\/)terraform\.tfvars$/i,
  /\.auto\.tfvars$/i,
  /(^|\/)secrets?\.[^/]+$/i,
  /(^|\/)secrets?\//i,
  /(^|\/)private[_-]?key[^/]*$/i,
  /\.(min|bundle)\.(js|css)$/i,
  /\.(png|jpg|jpeg|gif|webp|ico|pdf|zip|gz|tgz|bin|exe|dll|so|dylib|wasm)$/i,
  /(^|\/)package-lock\.json$/i,
  /(^|\/)yarn\.lock$/i,
  /(^|\/)pnpm-lock\.yaml$/i,
];

const SECRET_ASSIGNMENT =
  /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|bearer|glpat)\b\s*[:=]\s*['"`]?[^\s'"`]+['"`]?/gi;

const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const AWS_ACCESS_KEY_ID = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const GITHUB_TOKEN = /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g;

/**
 * Entropy backstop candidates. Path/identifier separators (`/`, `_`, `-`, `.`)
 * are excluded so import paths and CONSTANT_CASE names are scanned segment by
 * segment instead of as one long token — over-redaction destroys the diff and
 * knowledge text the model has to reason about.
 */
const ENTROPY_CANDIDATE = /(?<![A-Za-z0-9+=])[A-Za-z0-9+=]{32,}(?![A-Za-z0-9+=])/g;

function shannonEntropyPerChar(token: string): number {
  const counts = new Map<string, number>();
  for (const char of token) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / token.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function looksLikeSecretToken(token: string): boolean {
  // Git object ids are quoted constantly in diffs and are not credentials.
  if (/^[0-9a-f]{40}$/.test(token) || /^[0-9a-f]{64}$/.test(token)) {
    return false;
  }
  const entropy = shannonEntropyPerChar(token);
  // Digit-free tokens are usually long camelCase/PascalCase identifiers.
  if (!/[0-9]/.test(token)) {
    return entropy >= 4.0;
  }
  return entropy >= 3.6;
}

function languageFromPath(path: string): string | null {
  const ext = path.includes(".") ? path.split(".").pop()?.toLowerCase() : null;
  if (!ext) {
    return null;
  }
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    py: "python",
    go: "go",
    rs: "rust",
    java: "java",
    md: "markdown",
    json: "json",
    yml: "yaml",
    yaml: "yaml",
  };
  return map[ext] ?? ext;
}

export function shouldExcludePath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  for (const pattern of EXCLUDED_PATH_PATTERNS) {
    if (pattern.test(normalized)) {
      return `excluded_path:${normalized}`;
    }
  }
  return null;
}

export function redactSecretContent(text: string): string {
  return text
    .replace(/glpat-[A-Za-z0-9_-]{10,}/g, "[REDACTED_PAT]")
    .replace(/sk-[A-Za-z0-9]{20,}/g, "[REDACTED_KEY]")
    .replace(JWT, "[REDACTED_JWT]")
    .replace(AWS_ACCESS_KEY_ID, "[REDACTED_KEY]")
    .replace(GITHUB_TOKEN, "[REDACTED_KEY]")
    .replace(SECRET_ASSIGNMENT, (match) => {
      const idx = Math.max(match.indexOf("="), match.indexOf(":"));
      if (idx < 0) {
        return "[REDACTED]";
      }
      return `${match.slice(0, idx + 1)} [REDACTED]`;
    })
    .replace(ENTROPY_CANDIDATE, (token) =>
      looksLikeSecretToken(token) ? "[REDACTED_ENTROPY]" : token,
    );
}

export function filterDiffFiles(
  files: readonly {
    path: string;
    diff: string;
  }[],
): FilteredDiffFile[] {
  return files.map((file) => {
    const reason = shouldExcludePath(file.path);
    if (reason !== null) {
      return {
        path: file.path,
        language: languageFromPath(file.path),
        diff: "",
        excluded: true,
        excludeReason: reason,
      };
    }
    return {
      path: file.path,
      language: languageFromPath(file.path),
      diff: redactSecretContent(file.diff),
      excluded: false,
      excludeReason: null,
    };
  });
}

/** Assert helpers for security tests — scan provider-bound text. */
export function containsSecretLikeValue(text: string): boolean {
  if (/glpat-[A-Za-z0-9_-]{10,}/.test(text)) {
    return true;
  }
  if (/Bearer\s+[A-Za-z0-9._-]{16,}/i.test(text)) {
    return true;
  }
  if (/PRIVATE-TOKEN\s*[:=]/i.test(text)) {
    return true;
  }
  if (/sk-[A-Za-z0-9]{20,}/.test(text)) {
    return true;
  }
  return false;
}

/** Drop or scrub finding text fields before DB/UI persistence. */
export function sanitizeFindingText(text: string): string {
  const redacted = redactSecretContent(text);
  if (containsSecretLikeValue(redacted)) {
    return "[REDACTED]";
  }
  return redacted;
}
