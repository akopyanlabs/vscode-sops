import * as fsp from 'fs/promises';
import * as vscode from 'vscode';
import { decryptFile, encryptContent, isEncrypted, readTail, SopsError } from './sopsCli';
import { SopsFileSystemProvider, SOPS_SCHEME } from './sopsFileSystemProvider';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(SOPS_SCHEME, new SopsFileSystemProvider(), {
      isCaseSensitive: true,
    }),
    vscode.commands.registerCommand('vscode-sops.openDecrypted', (...args: unknown[]) => openDecrypted(args)),
    vscode.commands.registerCommand('vscode-sops.encryptInPlace', (...args: unknown[]) => encryptInPlace(args)),
    vscode.commands.registerCommand('vscode-sops.decryptInPlace', (...args: unknown[]) => decryptInPlace(args)),
    autoDecryptOnOpen(),
    statusBar(),
  );
}

function showError(err: unknown): void {
  const message =
    err instanceof SopsError || err instanceof Error ? err.message : String(err);
  vscode.window.showErrorMessage(`SOPS: ${message}`);
}

function resolveTargetUri(commandArgs: readonly unknown[]): vscode.Uri | undefined {
  for (const arg of commandArgs) {
    if (arg instanceof vscode.Uri) return arg;
  }
  return vscode.window.activeTextEditor?.document.uri;
}

function toSopsUri(uri: vscode.Uri): vscode.Uri {
  return uri.with({ scheme: SOPS_SCHEME });
}

async function assertEncrypted(uri: vscode.Uri): Promise<void> {
  const tail = await readTail(uri.fsPath);
  if (!isEncrypted(tail)) {
    throw new Error(`"${vscode.workspace.asRelativePath(uri)}" does not look like a SOPS-encrypted file.`);
  }
}

/** Closes all file-scheme tabs currently showing `uri`. */
async function closeTabsFor(uri: vscode.Uri): Promise<void> {
  const target = uri.toString();
  for (const group of vscode.window.tabGroups.all) {
    const matches = group.tabs.filter(
      (tab) =>
        tab.input instanceof vscode.TabInputText &&
        tab.input.uri.scheme === 'file' &&
        tab.input.uri.toString() === target,
    );
    if (matches.length > 0) {
      await vscode.window.tabGroups.close(matches, true);
    }
  }
}

/** Reloads the active editor if it shows `uri` (clean docs reload on their own). */
async function revertStaleEditors(uri: vscode.Uri): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (editor && editor.document.uri.toString() === uri.toString()) {
    await vscode.commands.executeCommand('workbench.action.files.revert');
  }
}

async function openDecrypted(commandArgs: readonly unknown[]): Promise<void> {
  const uri = resolveTargetUri(commandArgs);
  if (!uri || uri.scheme !== 'file') {
    vscode.window.showInformationMessage('SOPS: open a file on disk first.');
    return;
  }
  try {
    await assertEncrypted(uri);
    const doc = await vscode.workspace.openTextDocument(toSopsUri(uri));
    await vscode.window.showTextDocument(doc, { preview: false });
    await closeTabsFor(uri);
  } catch (err) {
    showError(err);
  }
}

async function decryptInPlace(commandArgs: readonly unknown[]): Promise<void> {
  const uri = resolveTargetUri(commandArgs);
  if (!uri || uri.scheme !== 'file') {
    vscode.window.showInformationMessage('SOPS: this command works on files on disk.');
    return;
  }
  try {
    await assertEncrypted(uri);
    const plaintext = await decryptFile(uri.fsPath);
    const answer = await vscode.window.showWarningMessage(
      `Decrypt "${vscode.workspace.asRelativePath(uri)}" in place?`,
      {
        modal: true,
        detail: 'The decrypted file will be written to disk. Make sure it is not tracked by git or shared.',
      },
      'Decrypt',
    );
    if (answer !== 'Decrypt') return;

    await fsp.writeFile(uri.fsPath, plaintext, 'utf8');
    await revertStaleEditors(uri);
  } catch (err) {
    showError(err);
  }
}

async function encryptInPlace(commandArgs: readonly unknown[]): Promise<void> {
  const rawUri = resolveTargetUri(commandArgs);
  if (!rawUri || (rawUri.scheme !== 'file' && rawUri.scheme !== SOPS_SCHEME)) {
    vscode.window.showInformationMessage('SOPS: open a file first.');
    return;
  }
  const uri = rawUri.scheme === SOPS_SCHEME ? rawUri.with({ scheme: 'file' }) : rawUri;
  try {
    const tail = await readTail(uri.fsPath);
    if (isEncrypted(tail)) {
      vscode.window.showInformationMessage(
        `"${vscode.workspace.asRelativePath(uri)}" is already encrypted.`,
      );
      return;
    }

    const editor = vscode.window.activeTextEditor;
    const hasDirtyBuffer =
      !!editor &&
      editor.document.uri.toString() === uri.toString() &&
      editor.document.isDirty;
    const plaintext = hasDirtyBuffer
      ? Buffer.from(editor!.document.getText(), 'utf8')
      : await fsp.readFile(uri.fsPath);

    const answer = await vscode.window.showWarningMessage(
      `Encrypt "${vscode.workspace.asRelativePath(uri)}" with sops?`,
      { modal: true },
      'Encrypt',
    );
    if (answer !== 'Encrypt') return;

    const encrypted = await encryptContent(uri.fsPath, plaintext);
    await fsp.writeFile(uri.fsPath, encrypted);
    if (hasDirtyBuffer) {
      // The buffer still holds plaintext; drop it in favour of the encrypted file.
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  } catch (err) {
    showError(err);
  }
}

/**
 * When an encrypted file is opened, automatically show its decrypted editor
 * instead (closing the encrypted tab). Failures (e.g. missing key) leave the
 * encrypted file open as-is.
 */
function autoDecryptOnOpen(): vscode.Disposable {
  const inFlight = new Set<string>();
  return vscode.workspace.onDidOpenTextDocument(async (doc) => {
    if (doc.uri.scheme !== 'file') return;
    if (!vscode.workspace.getConfiguration('vscode-sops').get('enableAutoDecryptOnOpen', true)) {
      return;
    }
    const key = doc.uri.toString();
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      const tail = await readTail(doc.uri.fsPath);
      if (!isEncrypted(tail)) return;
      const sopsDoc = await vscode.workspace.openTextDocument(toSopsUri(doc.uri));
      await vscode.window.showTextDocument(sopsDoc, { preview: false, preserveFocus: true });
      await closeTabsFor(doc.uri);
    } catch (err) {
      showError(err);
    } finally {
      inFlight.delete(key);
    }
  });
}

function statusBar(): vscode.Disposable {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);

  async function update(): Promise<void> {
    const enabled = vscode.workspace
      .getConfiguration('vscode-sops')
      .get('showStatusBarItem', true);
    const uri = vscode.window.activeTextEditor?.document.uri;
    if (!enabled || !uri) {
      item.hide();
      return;
    }

    if (uri.scheme === SOPS_SCHEME) {
      item.text = '$(unlock) SOPS';
      item.tooltip = 'Decrypted SOPS view — saving encrypts the file';
      item.command = undefined;
      item.show();
      return;
    }
    if (uri.scheme !== 'file') {
      item.hide();
      return;
    }
    try {
      const tail = await readTail(uri.fsPath);
      if (isEncrypted(tail)) {
        item.text = '$(lock) SOPS';
        item.tooltip = 'SOPS-encrypted file — click to open decrypted';
        item.command = {
          command: 'vscode-sops.openDecrypted',
          title: 'Open Decrypted',
          arguments: [uri],
        };
        item.show();
      } else {
        item.hide();
      }
    } catch {
      item.hide();
    }
  }

  return vscode.Disposable.from(
    item,
    vscode.window.onDidChangeActiveTextEditor(() => update()),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (
        vscode.window.activeTextEditor?.document.uri.toString() === doc.uri.toString()
      ) {
        void update();
      }
    }),
    { dispose: () => void update() },
  );
}
