import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as vscode from 'vscode';
import { decryptFile, encryptContent, isEncrypted } from './sopsCli';

export const SOPS_SCHEME = 'sops';

/**
 * Exposes SOPS-encrypted files under the `sops://` scheme:
 * reading decrypts through the sops CLI, writing encrypts back to the real
 * file. This makes the virtual documents normal editable editors — saving
 * (Ctrl+S) transparently encrypts.
 */
export class SopsFileSystemProvider implements vscode.FileSystemProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  stat(uri: vscode.Uri): vscode.FileStat {
    try {
      const st = fs.statSync(uri.fsPath);
      return {
        type: vscode.FileType.File,
        ctime: st.birthtimeMs,
        mtime: st.mtimeMs,
        size: st.size,
      };
    } catch {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const plaintext = await decryptFile(uri.fsPath);
    return Buffer.from(plaintext, 'utf8');
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    if (isEncrypted(Buffer.from(content).toString('utf8'))) {
      throw new Error('Refusing to save: the buffer already contains SOPS-encrypted data.');
    }
    const encrypted = await encryptContent(uri.fsPath, Buffer.from(content));
    await fsp.writeFile(uri.fsPath, encrypted);
    this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
  }

  readDirectory(_uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions('The sops provider only exposes single files.');
  }

  createDirectory(_uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions('The sops provider only exposes single files.');
  }

  delete(_uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions('Use the commands to decrypt or encrypt files in place.');
  }

  rename(_oldUri: vscode.Uri, _newUri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions('Renaming through the sops provider is not supported.');
  }

  watch(_uri: vscode.Uri): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }
}
