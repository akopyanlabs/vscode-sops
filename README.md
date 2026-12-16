# vscode-sops

[![build](https://github.com/akopyanlabs/vscode-sops/actions/workflows/build.yml/badge.svg)](https://github.com/akopyanlabs/vscode-sops/actions/workflows/build.yml)

VS Code extension for transparently editing [SOPS (Secrets OPerationS)](https://github.com/getsops/sops)-encrypted files: they open **decrypted**, and saving encrypts them back.

The extension wraps the `sops` CLI — your existing key stack (AWS KMS, GCP KMS, Azure Key Vault, HashiCorp Vault, age, PGP) and `.sops.yaml` rules work exactly as they do in the terminal.

## Features

- 🔓 **Decrypted editing** — encrypted files open (automatically or via a command) in a `sops://` editor showing plaintext.
- 🔐 **Encrypt on save** — `Ctrl+S` / `⌘S` in the decrypted editor encrypts the file back on disk; the tab stays decrypted for further edits.
- 🛡 **Guard rails** — in-place encrypt/decrypt require a modal confirmation; saving already-encrypted content (double encryption) is refused; the temporary plaintext file is removed immediately.
- 📊 **Status bar indicator** — 🔒 shown on encrypted files (click opens the decrypted editor).

## Requirements

The following must be installed for the extension to work correctly:

1. **VS Code** ≥ 1.80.
2. **[sops](https://github.com/getsops/sops)** ≥ 3.9 available on `PATH` (or set a custom path via the `vscode-sops.executablePath` setting):

   ```bash
   # macOS
   brew install sops
   # Debian/Ubuntu
   apt install sops        # or: snap install sops
   # Any platform: download a binary from
   # https://github.com/getsops/sops/releases
   ```

3. **Credentials for whichever key backend your files use** — the same setup as for running `sops` in a terminal:
   - `age`: an identity file. Default location picked up automatically: `~/.config/sops/age/keys.txt`; otherwise point `SOPS_AGE_KEY_FILE` at it via the `vscode-sops.env` setting.
   - AWS KMS / GCP KMS / Azure Key Vault / HashiCorp Vault: the usual CLI credentials (`aws configure`, `GOOGLE_APPLICATION_CREDENTIALS`, `az login`, `VAULT_TOKEN`, …).
   - PGP: the private key present in your keyring.
4. **`.sops.yaml`** with creation rules in the repository root — needed when encrypting files (save in a decrypted editor, `SOPS: Encrypt File`).

Docker is only needed to build the extension package (`./package.sh`); no Node.js tooling is required on the host.

## Install

From a VSIX build:

```bash
code --install-extension vscode-sops-<version>.vsix
```

Or in VS Code: `Extensions` → `⋯` → **Install from VSIX...**

## Usage

1. Open an encrypted file (e.g. `secrets.enc.yaml`) and run **SOPS: Open Decrypted File** from the Command Palette, or click 🔒 in the status bar. To open encrypted files decrypted automatically, enable `enableAutoDecryptOnOpen`.
2. Edit the values.
3. `Ctrl+S` / `⌘S` — the file on disk is encrypted again; the editor stays decrypted.

## Commands

| Command | Where | What it does |
|---|---|---|
| `SOPS: Open Decrypted File` | Command Palette, status bar | Opens the file decrypted without touching the disk; saving encrypts it back |
| `SOPS: Encrypt File` | Palette, editor & explorer context menu | Encrypts a plaintext file on disk in place (uses the active editor buffer if it has unsaved changes) |
| `SOPS: Decrypt File` | Palette, editor & explorer context menu | Decrypts a file on disk in place — ⚠️ writes plaintext to disk, do not commit it |

## Settings

| Setting | Default | Description |
|---|---|---|
| `vscode-sops.executablePath` | `sops` | Path to the sops binary |
| `vscode-sops.additionalArgs` | `[]` | Extra arguments for every sops invocation, e.g. `["--config", "/path/.sops.yaml"]` |
| `vscode-sops.env` | `{}` | Environment variables for sops invocations. Supports `${workspaceFolder}`, a leading `~`, and bare relative paths for `…_FILE` / `…_PATH` variables (resolved against the file's workspace root) |
| `vscode-sops.enableContextMenu` | `true` | Show `SOPS: Encrypt File` / `SOPS: Decrypt File` in the editor and explorer context menus. Turn off to call them from the Command Palette only |
| `vscode-sops.enableAutoDecryptOnOpen` | `false` | Automatically open encrypted files in a decrypted editor (off by default — use `SOPS: Open Decrypted File` or click the 🔒 status bar item) |
| `vscode-sops.showStatusBarItem` | `true` | Show the status bar indicator |

## Keys & environment

`sops` launched from VS Code is a child process of a GUI application and does **not** inherit variables from `~/.zshrc` / `~/.zprofile`. If `sops -d` works in the terminal but not in the editor, pick one:

1. Put the age key where sops looks by default: `~/.config/sops/age/keys.txt`.
2. Start VS Code from a terminal (`code .`) — child processes inherit your shell environment.
3. Set variables via `vscode-sops.env` (user or workspace scope):
   ```json
   {
     "vscode-sops.env": {
       "SOPS_AGE_KEY_FILE": "~/.sops/keys.txt",
       "AWS_PROFILE": "prod"
     }
   }
   ```
4. `launchctl setenv SOPS_AGE_KEY_FILE /path/to/keys.txt` + a full VS Code restart (for Dock launches on macOS).

### Different keys per project

`vscode-sops.env` has `resource` scope — set it per project in `.vscode/settings.json`, and `${workspaceFolder}` resolves to the workspace containing the opened file:

```jsonc
// project A: <project-a>/.vscode/settings.json
{
  "vscode-sops.env": {
    "SOPS_AGE_KEY_FILE": "${workspaceFolder}/.sops/age-keys.txt"
  }
}

// project B: <project-b>/.vscode/settings.json
{
  "vscode-sops.env": {
    "SOPS_AGE_KEY_FILE": "${workspaceFolder}/secrets/keys.txt"
  }
}
```

Notes:
- **Never commit the key file itself** — add its path to the project's `.gitignore` (`.vscode/settings.json` is safe to commit: it contains only a path, not a secret).
- In a multi-root workspace (`.code-workspace`), set `vscode-sops.env` in the `settings` section of the respective folder.
- Alternative that also fixes the terminal: **concatenate all identities into one file** `~/.config/sops/age/keys.txt` — age supports multiple identities per file, and sops tries them all. Downside: every project can then decrypt everything.

## Supported formats

`yaml` / `yml`, `json`, `ini`, `*.env` (dotenv); anything else is treated as `binary`. For unusual extensions add `--input-type` to `vscode-sops.additionalArgs`.

## How it works

- **Reading via `sops://`**: the extension registers a `FileSystemProvider` with the `sops` scheme. Reads run `sops --decrypt <file>` (in the file's directory, so `.sops.yaml` rules apply).
- **Saving**: the plaintext is written to a temporary sibling file, `sops --encrypt` encrypts it to stdout, the temp file is removed, and the result replaces the encrypted file on disk. Plaintext never replaces the target directly.
- **Encrypted detection**: the `ENC[AES256_GCM` marker is searched in the tail of the file (it is present in the metadata of every sops file).

## Publishing & updates

How extension updates reach users depends on where it is installed from:

| Install source | Auto-updates | Notes |
|---|---|---|
| **VS Code Marketplace** | ✅ yes | VS Code checks the marketplace and updates automatically |
| **Open VSX** | ✅ yes | Same for VSCodium / Cursor / Windsurf (they default to Open VSX) |
| **GitHub Releases (VSIX)** | ❌ no | VS Code does not watch GitHub Releases; update = install the newer VSIX manually |

GitHub Releases alone are therefore a manual distribution channel (the CI attaches a VSIX to every `v*` release). To get automatic updates, the extension must be published to a marketplace:

1. **VS Code Marketplace** — published by the [publish workflow](.github/workflows/publish.yml) using **OIDC / Trusted Publishing** (no Personal Access Token stored anywhere). One-time setup on the publisher page at [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage):
   - Open the `akopyanlabs` publisher → **Trusted Publishing** → **Create**
   - Repository owner: `akopyanlabs`, repository: `vscode-sops`, workflow filename: `publish.yml`, environment: *(empty)*
   - Requires `@vscode/vsce` ≥ 4.0 (Node 22+, already pinned in the workflow). The OIDC token is exchanged for a short-lived credential that expires after 15 minutes.
2. **Open VSX** (optional, PAT-based): create the `akopyanlabs` publisher at [open-vsx.org](https://open-vsx.org), create a PAT in its settings, add it as the repo secret `OVSX_PAT`. Without the secret the step is skipped.

Then every tag ships to users of the corresponding marketplace:

```bash
git tag v0.8.0 && git push origin v0.8.0
# build workflow:  verifies tag == package.json version → VSIX → GitHub Release (+ ovsx if OVSX_PAT set)
# publish workflow: vsce publish --oidc → VS Code Marketplace
```

## Development

```bash
npm install
npm run compile        # or: npm run watch
# F5 in VS Code launches the Extension Development Host
```

To build a VSIX without installing any tooling locally:

```bash
./package.sh           # runs npm ci + compile + vsce package inside Docker
```

## CI

[`.github/workflows/build.yml`](.github/workflows/build.yml) builds the extension inside a `node:20-bookworm-slim` container on every push and PR, uploading the VSIX as an artifact. Pushing a `v*` tag (e.g. `v0.3.0`) additionally creates a GitHub Release with the VSIX attached; the tag must match `version` in `package.json`.

## Known limitations

- `SOPS: Decrypt File` writes plaintext to disk — use deliberately.
- The `sops://` provider exposes single files only (no directory listing).
- Large binary sops files are decrypted/encrypted in full on every read/save.
