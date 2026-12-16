// Builds the tiny Relay VS Code Bridge extension (.vsix) in memory so Relay can
// install it into VS Code on demand with zero Marketplace dependency or bundled
// binary blobs.
import { strToU8, zipSync } from "fflate";

export const BRIDGE_PUBLISHER = "relaycode";
export const BRIDGE_NAME = "relay-vscode-bridge";
export const BRIDGE_ID = `${BRIDGE_PUBLISHER}.${BRIDGE_NAME}`;
export const BRIDGE_VERSION = "0.1.0";

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".txt" ContentType="text/plain"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
`;

const VSIX_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${BRIDGE_NAME}" Version="${BRIDGE_VERSION}" Publisher="${BRIDGE_PUBLISHER}"/>
    <DisplayName>Relay VS Code Bridge</DisplayName>
    <Description>Lets Relay reload this VS Code window so Codex can hand chats back cleanly.</Description>
    <Categories>Other</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
  </Assets>
</PackageManifest>
`;

const EXTENSION_PACKAGE_JSON = JSON.stringify(
  {
    name: BRIDGE_NAME,
    displayName: "Relay VS Code Bridge",
    description:
      "Lets Relay reload this VS Code window so Codex can hand chats back cleanly.",
    version: BRIDGE_VERSION,
    publisher: BRIDGE_PUBLISHER,
    engines: { vscode: "^1.80.0" },
    activationEvents: ["onUri"],
    main: "./extension.js",
  },
  null,
  2,
);

/** CommonJS entrypoint run inside VS Code's extension host. */
export const EXTENSION_JS = `"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

function normalizeFolder(p) {
  if (!p) return "";
  let resolved = p;
  try {
    resolved = fs.realpathSync(p);
  } catch {}
  resolved = path.resolve(resolved).replace(/[\\\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function tokenMatches(actual, expected) {
  if (!actual || !expected) return false;
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function folderMatchesWindow(target) {
  const want = normalizeFolder(target);
  if (!want) return false;
  const folders = vscode.workspace.workspaceFolders || [];
  return folders.some((f) => normalizeFolder(f.uri.fsPath) === want);
}

function activate(context) {
  const tokenPath = path.join(context.extensionPath, "token.txt");
  let expectedToken = "";
  try {
    expectedToken = fs.readFileSync(tokenPath, "utf8").trim();
  } catch {}

  context.subscriptions.push(
    vscode.window.registerUriHandler({
      async handleUri(uri) {
        if (uri.path !== "/reload") return;
        const params = new URLSearchParams(uri.query);
        if (!tokenMatches(params.get("token"), expectedToken)) return;
        const folder = params.get("folder");
        if (!folderMatchesWindow(folder)) return;
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
      },
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
`;

/** Packs the Relay VS Code Bridge extension as a ready-to-install `.vsix` zip. */
export function buildBridgeVsix(token: string): Uint8Array {
  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES_XML),
      "extension.vsixmanifest": strToU8(VSIX_MANIFEST),
      "extension/package.json": strToU8(EXTENSION_PACKAGE_JSON),
      "extension/extension.js": strToU8(EXTENSION_JS),
      "extension/token.txt": strToU8(`${token}\n`),
    },
    { level: 6 },
  );
}

/** URI that asks the bridge extension in VS Code to reload `folder`'s window. */
export function bridgeReloadUrl(folder: string, token: string): string {
  const params = new URLSearchParams({ folder, token });
  return `vscode://${BRIDGE_ID}/reload?${params.toString()}`;
}
