import { execFile, type ExecFileException } from 'child_process';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** Marker present in every SOPS-encrypted file (the AES256-GCM data key / mac). */
const ENCRYPTED_MARKER = 'ENC[AES256_GCM';

/** Hard timeout for a single sops invocation (KMS/KMS-less providers may be slow). */
const SOPS_TIMEOUT_MS = 120_000;

export class SopsError extends Error {
  constructor(message: string, readonly stderr?: string) {
    super(stderr ? `${message}: ${stderr.trim()}` : message);
    this.name = 'SopsError';
  }
}

export function isEncrypted(content: string): boolean {
  return content.includes(ENCRYPTED_MARKER);
}

/**
 * Reads the tail of a file. SOPS metadata (with the ENC marker) sits at the
 * end of YAML/JSON/dotenv files, so the tail is enough to detect encryption.
 */
export async function readTail(fsPath: string, maxBytes = 64 * 1024): Promise<string> {
  const handle = await fsp.open(fsPath, 'r');
  try {
    const st = await handle.stat();
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    await handle.read(buf, 0, len, st.size - len);
    return buf.toString('utf8');
  } finally {
    await handle.close();
  }
}

function sopsExecutable(fsPath: string): string {
  const config = vscode.workspace.getConfiguration('vscode-sops', vscode.Uri.file(fsPath));
  return config.get<string>('executablePath', 'sops');
}

function additionalArgs(fsPath: string): string[] {
  const config = vscode.workspace.getConfiguration('vscode-sops', vscode.Uri.file(fsPath));
  return config.get<string[]>('additionalArgs', []);
}

/**
 * Extra environment variables for the sops child process, e.g.
 * `{"SOPS_AGE_KEY_FILE": "${workspaceFolder}/keys.txt"}`. Needed because VS Code
 * launched from the Dock does not inherit shell profile exports.
 */
function extraEnv(fsPath: string): Record<string, string> {
  const config = vscode.workspace.getConfiguration('vscode-sops', vscode.Uri.file(fsPath));
  const raw = config.get<Record<string, string>>('env', {});
  const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(fsPath))?.uri.fsPath;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    let result = value;
    if (workspaceFolder) {
      result = result.split('${workspaceFolder}').join(workspaceFolder);
    }
    if (result.startsWith('~')) {
      result = path.join(os.homedir(), result.slice(1));
    } else if (
      workspaceFolder &&
      !path.isAbsolute(result) &&
      /_FILE$|_PATH$/i.test(key) &&
      !result.includes('://')
    ) {
      // Path-like variables (…_FILE / …_PATH) written as bare relative names
      // (e.g. "key.txt") resolve against the workspace root.
      result = path.join(workspaceFolder, result);
    }
    resolved[key] = result;
  }
  return resolved;
}

/**
 * SOPS format inferred from the file name, used when encrypting from a temp
 * file (the temp file has no meaningful extension, so we pass it explicitly).
 */
function sopsFormatFor(fsPath: string): string | undefined {
  const ext = path.extname(fsPath).toLowerCase();
  const base = path.basename(fsPath).toLowerCase();
  if (ext === '.yaml' || ext === '.yml') return 'yaml';
  if (ext === '.json') return 'json';
  if (ext === '.ini') return 'ini';
  if (base.includes('.env')) return 'dotenv';
  return undefined; // sops falls back to binary
}

function run(
  executablePath: string,
  args: string[],
  cwd: string,
  fsPath: string,
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      executablePath,
      args,
      {
        cwd,
        timeout: SOPS_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, ...extraEnv(fsPath) },
      },
      (err: ExecFileException | null, stdout, stderr) => {
        if (err) {
          if (err.code === 'ENOENT') {
            reject(new SopsError(
              `Could not run "${executablePath}" — is sops installed? ` +
              'Set "vscode-sops.executablePath" if it is not on PATH.',
            ));
          } else {
            reject(new SopsError(`sops failed (exit code ${err.code ?? 'unknown'})`, stderr || err.message));
          }
          return;
        }
        resolve({ stdout });
      },
    );
  });
}

/** Decrypts a file on disk, returning its plaintext. */
export async function decryptFile(fsPath: string): Promise<string> {
  const executablePath = sopsExecutable(fsPath);
  const args = [...additionalArgs(fsPath), '--decrypt', fsPath];
  try {
    const { stdout } = await run(executablePath, args, path.dirname(fsPath), fsPath);
    return stdout;
  } catch (err) {
    if (err instanceof SopsError) throw err;
    throw new SopsError(`Failed to run "${executablePath}"`, String(err));
  }
}

/**
 * Encrypts plaintext *as if* it were the target file: writes it to a temp
 * sibling (so sops picks up the surrounding .sops.yaml rules), encrypts to
 * stdout and removes the temp file. The plaintext never replaces the target.
 */
export async function encryptContent(targetFsPath: string, plaintext: Buffer): Promise<Buffer> {
  const executablePath = sopsExecutable(targetFsPath);
  const dir = path.dirname(targetFsPath);
  // The temp name must END with the target basename so `.sops.yaml`
  // creation rules like `path_regex: secrets\.yaml$` still match.
  const tmp = path.join(
    dir,
    `.${process.pid}-${Date.now()}.${path.basename(targetFsPath)}`,
  );
  const format = sopsFormatFor(targetFsPath);
  const args = [...additionalArgs(targetFsPath)];
  if (format) {
    args.push('--input-type', format, '--output-type', format);
  }
  args.push('--encrypt', tmp);

  await fsp.writeFile(tmp, plaintext);
  try {
    const { stdout } = await run(executablePath, args, dir, targetFsPath);
    return Buffer.from(stdout, 'utf8');
  } catch (err) {
    if (err instanceof SopsError) throw err;
    throw new SopsError(`Failed to run "${executablePath}"`, String(err));
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}
