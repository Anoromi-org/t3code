import { isLocalEditorFileUrl } from "@t3tools/contracts/editor";
import { fileBasename, isAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import {
  inlineCodeFilePathCandidate,
  isRelativeFilePath,
  normalizeMarkdownLinkDestination,
  parseMarkdownFileLink,
  resolveMarkdownFileLink,
} from "@t3tools/shared/markdownLinks";
import { parseFileUrlHref, splitFilePathPosition } from "@t3tools/shared/fileLinks";

import { formatWorkspaceRelativePath } from "./filePathDisplay";
import { isTerminalLinkActivation } from "@t3tools/terminal-ghostty/links";

export interface MarkdownFileLinkMeta {
  filePath: string;
  workspaceLookupPath: string | null;
  targetPath: string;
  displayPath: string;
  workspaceRelativePath: string | null;
  basename: string;
  search?: string;
  hash?: string;
  line?: number;
  column?: number;
  endLine?: number;
}

function extractLinkSearchAndHash(href: string): {
  readonly search: string;
  readonly hash: string;
} {
  const normalized = normalizeMarkdownLinkDestination(href);
  if (normalized.toLowerCase().startsWith("file:")) {
    try {
      const parsed = new URL(normalized);
      return { search: parsed.search, hash: parsed.hash };
    } catch {
      return { search: "", hash: "" };
    }
  }
  const hashIndex = normalized.indexOf("#");
  const withoutHash = hashIndex >= 0 ? normalized.slice(0, hashIndex) : normalized;
  const hash = hashIndex >= 0 ? normalized.slice(hashIndex) : "";
  const queryIndex = withoutHash.indexOf("?");
  const search = queryIndex >= 0 ? withoutHash.slice(queryIndex) : "";
  return { search, hash };
}

export function shouldOpenMarkdownFileLinkInEditor(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform?: string,
): boolean {
  return isTerminalLinkActivation(event, platform);
}

export function rewriteMarkdownFileUriHref(href: string | undefined): string | null {
  if (!href) return null;
  const normalized = normalizeMarkdownLinkDestination(href);
  const target = parseFileUrlHref(normalized);
  if (!target) return null;
  const { search } = extractLinkSearchAndHash(normalized);
  const rewritten = `${target.path}${search}${target.hash}`;
  // Only the scheme marks some host paths, like `/nix/store/x/bin/tool`, as files.
  return parseMarkdownFileLink(rewritten) || !parseMarkdownFileLink(normalized)
    ? rewritten
    : normalized;
}

const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;

export function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref = rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

export function isLocalEditorFileHref(href: string): boolean {
  try {
    return isLocalEditorFileUrl(new URL(href));
  } catch {
    return false;
  }
}

// Every message resolves its links and code spans more than once while rendering.
const MAX_MEMOIZED = 4_000;
const inlineCodeMetas = new Map<string, MarkdownFileLinkMeta | null>();
const linkMetas = new Map<string, MarkdownFileLinkMeta | null>();

function memoized(
  cache: Map<string, MarkdownFileLinkMeta | null>,
  key: string,
  resolve: () => MarkdownFileLinkMeta | null,
): MarkdownFileLinkMeta | null {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  if (cache.size >= MAX_MEMOIZED) cache.clear();
  const meta = resolve();
  cache.set(key, meta);
  return meta;
}

export function resolveInlineCodeFileLinkMeta(
  codeText: string,
  cwd?: string,
  baseDir: string | undefined = cwd,
  homeDirectory?: string,
): MarkdownFileLinkMeta | null {
  return memoized(
    inlineCodeMetas,
    `${cwd ?? ""}\u0000${baseDir ?? ""}\u0000${homeDirectory ?? ""}\u0000${codeText}`,
    () => resolveInlineCodeFileLinkMetaUncached(codeText, cwd, baseDir, homeDirectory),
  );
}

function resolveInlineCodeFileLinkMetaUncached(
  codeText: string,
  cwd: string | undefined,
  baseDir: string | undefined,
  homeDirectory: string | undefined,
): MarkdownFileLinkMeta | null {
  const candidate = inlineCodeFilePathCandidate(codeText);
  if (candidate === null) return null;

  return resolveMarkdownFileLinkMeta(
    candidate,
    cwd,
    inlineCodePathNamesFromWorkspaceRoot(candidate, cwd, baseDir) ? cwd : baseDir,
    homeDirectory,
  );
}

function inlineCodePathNamesFromWorkspaceRoot(
  candidate: string,
  cwd: string | undefined,
  baseDir: string | undefined,
): boolean {
  if (!cwd || !baseDir || !isRelativeFilePath(candidate)) return false;
  if (/^(?:~|\.{1,2})\//.test(candidate)) return false;
  if (!splitFilePathPosition(candidate).path.includes("/")) return false;
  return workspaceRelativeFilePath(baseDir, cwd) !== null;
}

export function resolveMarkdownFileLinkMeta(
  href: string | undefined,
  cwd?: string,
  baseDir: string | undefined = cwd,
  homeDirectory?: string,
): MarkdownFileLinkMeta | null {
  if (href === undefined) return null;
  return memoized(
    linkMetas,
    `${cwd ?? ""}\u0000${baseDir ?? ""}\u0000${homeDirectory ?? ""}\u0000${href}`,
    () => resolveMarkdownFileLinkMetaUncached(href, cwd, baseDir, homeDirectory),
  );
}

function resolveMarkdownFileLinkMetaUncached(
  href: string | undefined,
  cwd: string | undefined,
  baseDir: string | undefined,
  homeDirectory: string | undefined,
): MarkdownFileLinkMeta | null {
  const resolved = resolveMarkdownFileLink(href, cwd, baseDir, homeDirectory);
  if (!resolved) return null;
  const {
    sourcePath,
    targetPath,
    position: { path, ...lines },
  } = resolved;
  const { search, hash } = href ? extractLinkSearchAndHash(href) : { search: "", hash: "" };
  return {
    filePath: path,
    targetPath,
    displayPath: formatWorkspaceRelativePath(targetPath, cwd),
    workspaceRelativePath: workspaceRelativeFilePath(path, cwd),
    basename: fileBasename(path),
    ...(search.length > 0 ? { search } : {}),
    ...(hash.length > 0 && lines.line === undefined ? { hash } : {}),
    ...lines,
    workspaceLookupPath:
      !isAbsolutePath(sourcePath) &&
      baseDir !== undefined &&
      workspaceRelativeFilePath(baseDir, cwd) === "."
        ? sourcePath
        : null,
  };
}
