const RESERVED_NAMES = new Set(["all", "coordinator", "monitor", "narrator"]);
const MEMBER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const CHANNEL_NAME_RE = /^#[a-z][a-z0-9-]{0,23}$/;

export const MAX_POST_BYTES = 64 * 1024;
export const MAX_BRIEF_BYTES = 256 * 1024;
export const MAX_READ_BYTES = 48 * 1024;
export const RATE_LIMIT_POSTS_PER_MIN = 60;

export function validateMemberName(name: string): { ok: true } | { ok: false; error: string } {
  if (!MEMBER_NAME_RE.test(name)) {
    return {
      ok: false,
      error: "Member name must be lowercase, 1-24 chars of [a-z0-9_-], starting with a letter or digit.",
    };
  }
  if (RESERVED_NAMES.has(name) || name.startsWith("coordinator-")) {
    return { ok: false, error: `Member name "${name}" is reserved.` };
  }
  return { ok: true };
}

export function normalizeChannel(channel?: string): string {
  if (!channel || channel.trim() === "") return "#general";
  const c = channel.trim().toLowerCase();
  const withHash = c.startsWith("#") ? c : `#${c}`;
  if (!CHANNEL_NAME_RE.test(withHash)) {
    throw new Error(`Invalid channel name "${channel}". Expected #[a-z][a-z0-9-]{0,23}.`);
  }
  return withHash;
}

/** Strip fenced code blocks and inline code so mentions in code never trigger wakeups. */
export function stripCodeForMentions(text: string): string {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text.startsWith("```", i)) {
      const end = text.indexOf("```", i + 3);
      if (end === -1) break;
      out += " ";
      i = end + 3;
      continue;
    }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end === -1) {
        out += text[i++];
        continue;
      }
      out += " ";
      i = end + 1;
      continue;
    }
    out += text[i++];
  }
  return out;
}

export interface ParsedMentions {
  mentions: string[];
  channelMentions: string[];
  isAll: boolean;
}

export function parseMentions(body: string): ParsedMentions {
  const stripped = stripCodeForMentions(body);
  const mentionSet = new Set<string>();
  const channelSet = new Set<string>();
  let isAll = false;

  const mentionRe = /(?:^|[\s(])@([a-z0-9][a-z0-9_-]{0,23})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = mentionRe.exec(stripped)) !== null) {
    const name = m[1].toLowerCase();
    if (name === "all") isAll = true;
    else mentionSet.add(name);
  }

  const channelRe = /(?:^|[\s(])(#[a-z][a-z0-9-]{0,23})\b/gi;
  while ((m = channelRe.exec(stripped)) !== null) {
    channelSet.add(m[1].toLowerCase());
  }

  return { mentions: [...mentionSet], channelMentions: [...channelSet], isAll };
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_API_KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[REDACTED_GH_TOKEN]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[REDACTED_GOOGLE_KEY]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/gi, "Bearer [REDACTED_TOKEN]"],
  [/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
];

export function redactSecrets(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function isVerifierRole(role: string): boolean {
  const r = role.trim().toLowerCase();
  return r === "verifier" || r === "reviewer";
}

/** Glob matcher supporting *, **, and ? for file claim checks. */
export function matchGlob(pattern: string, filePath: string): boolean {
  const normPattern = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const normPath = filePath.replace(/\\/g, "/").replace(/^\.\//, "");

  let regexStr = "^";
  let i = 0;
  while (i < normPattern.length) {
    const ch = normPattern[i];
    if (ch === "*") {
      if (normPattern[i + 1] === "*") {
        if (normPattern[i + 2] === "/") {
          regexStr += "(?:.*/)?";
          i += 3;
        } else {
          regexStr += ".*";
          i += 2;
        }
      } else {
        regexStr += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexStr += "\\" + ch;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += "$";
  return new RegExp(regexStr).test(normPath);
}
