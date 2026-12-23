#!/usr/bin/env node
/*
 * Deterministic fake LSP server for nuke-python language server tests.
 * Speaks Content-Length JSON-RPC over stdio, never writes files and never
 * executes user code. Behavior flags are passed via the launch environment.
 */
'use strict';

const { pathToFileURL } = require('node:url');
const path = require('node:path');

const MARKER = process.env.NUKE_FAKE_LSP_MARKER || 'fake';
const SERVER_VERSION = process.env.NUKE_FAKE_LSP_VERSION || '1.0.0';
const HANG_INIT = process.env.NUKE_FAKE_LSP_HANG_INIT === '1';
const INIT_DELAY_MS = Number(process.env.NUKE_FAKE_LSP_INIT_DELAY_MS || '0');
const CRASH_INIT = process.env.NUKE_FAKE_LSP_CRASH_INIT === '1';
const INVALID_INIT = process.env.NUKE_FAKE_LSP_INVALID_INIT === '1';
const IGNORE_SHUTDOWN = process.env.NUKE_FAKE_LSP_IGNORE_SHUTDOWN === '1';
const IGNORE_SIGTERM = process.env.NUKE_FAKE_LSP_IGNORE_SIGTERM === '1';
const HOVER_DELAY_MS = Number(process.env.NUKE_FAKE_LSP_HOVER_DELAY_MS || '0');
const HOVER_ERROR = process.env.NUKE_FAKE_LSP_HOVER_ERROR === '1';
const EXIT_ON_HOVER = process.env.NUKE_FAKE_LSP_EXIT_ON_HOVER === '1';
const RENAME_MODE = process.env.NUKE_FAKE_LSP_RENAME_MODE || 'changes';
const EXPECT_PYTHON_PATH = process.env.NUKE_FAKE_LSP_EXPECT_PYTHON_PATH;
const PROBE_APPLY_EDIT = process.env.NUKE_FAKE_LSP_PROBE_APPLY_EDIT === '1';
const DIAG_DELAY_MS = Number(process.env.NUKE_FAKE_LSP_DIAG_DELAY_MS || '0');
const DEFINITION_LINK = process.env.NUKE_FAKE_LSP_DEFINITION_LINK === '1';

let buffer = Buffer.alloc(0);
let nextServerRequestId = 1000;
const pendingServerRequests = new Map();
const documents = new Map();

function writeMessage(message) {
    const json = JSON.stringify(message);
    const payload = Buffer.from(json, 'utf8');
    try {
        process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, 'ascii'), payload]));
    } catch {
        process.exit(0);
    }
}

function sendResponse(id, result) {
    writeMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
    writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

function sendNotification(method, params) {
    writeMessage({ jsonrpc: '2.0', method, params });
}

function sendServerRequest(method, params) {
    return new Promise((resolve) => {
        const id = nextServerRequestId++;
        pendingServerRequests.set(id, resolve);
        writeMessage({ jsonrpc: '2.0', id, method, params });
    });
}

function publish(uri, delay) {
    const doc = documents.get(uri);
    if (!doc) {
        return;
    }
    const version = doc.version;
    const publishNow = () => {
        const current = documents.get(uri);
        const text = current ? current.text : '';
        const diagnostics = [];
        const markerIndex = text.indexOf('FAKE_ERROR');
        if (markerIndex >= 0) {
            const before = text.slice(0, markerIndex);
            const lines = before.split('\n');
            const line = lines.length - 1;
            const character = lines[lines.length - 1].length;
            diagnostics.push({
                range: {
                    start: { line, character },
                    end: { line, character: character + 'FAKE_ERROR'.length }
                },
                severity: 1,
                code: 'fakeError',
                source: 'fake-lsp',
                message: `Fake error ${MARKER} version ${version}`
            });
        }
        const warningIndex = text.indexOf('FAKE_WARNING');
        if (warningIndex >= 0) {
            const before = text.slice(0, warningIndex);
            const lines = before.split('\n');
            const line = lines.length - 1;
            const character = lines[lines.length - 1].length;
            diagnostics.push({
                range: {
                    start: { line, character },
                    end: { line, character: character + 'FAKE_WARNING'.length }
                },
                severity: 2,
                code: 'fakeWarning',
                source: 'fake-lsp',
                message: `Fake warning ${MARKER} version ${version}`
            });
        }
        sendNotification('textDocument/publishDiagnostics', {
            uri,
            ...(current && current.version === version ? { version } : {}),
            diagnostics
        });
    };
    if (delay > 0) {
        setTimeout(publishNow, delay);
    } else {
        publishNow();
    }
}

function wordAt(text, position) {
    if (!position || typeof position.line !== 'number') {
        return '';
    }
    const lines = text.split('\n');
    const line = lines[position.line] || '';
    const character = Math.max(0, Math.min(line.length, position.character || 0));
    let start = character;
    let end = character;
    while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1])) {
        start -= 1;
    }
    while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) {
        end += 1;
    }
    return line.slice(start, end);
}

function textEdit(newName) {
    return [
        {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            newText: newName
        },
        {
            range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } },
            newText: newName
        }
    ];
}

async function handleInitialize(id) {
    if (CRASH_INIT) {
        process.stderr.write('fake language server crashed during initialization\n');
        process.exit(2);
        return;
    }
    if (HANG_INIT) {
        return;
    }
    if (INVALID_INIT) {
        sendResponse(id, 'not-an-object');
        return;
    }
    if (INIT_DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, INIT_DELAY_MS));
    }
    let configFlag = '';
    if (EXPECT_PYTHON_PATH) {
        const configuration = await sendServerRequest('workspace/configuration', {
            items: [{ section: 'python.pythonPath' }, { section: 'basedpyright.analysis.diagnosticMode' }, { section: 'unknown.section' }]
        });
        const ok =
            Array.isArray(configuration) &&
            configuration[0] === EXPECT_PYTHON_PATH &&
            configuration[1] === 'openFilesOnly' &&
            configuration[2] === null;
        configFlag = ok ? ' config-ok' : ' config-bad';
    }
    let applyFlag = '';
    if (PROBE_APPLY_EDIT) {
        const probeUri = pathToFileURL(path.join(process.cwd(), 'must-not-be-edited.py')).href;
        const result = await sendServerRequest('workspace/applyEdit', {
            edit: {
                changes: {
                    [probeUri]: [
                        {
                            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                            newText: '# must not be applied'
                        }
                    ]
                }
            }
        });
        applyFlag = result && result.applied === false ? ' apply-edit-refused' : ' apply-edit-accepted';
    }
    sendResponse(id, {
        capabilities: {
            textDocumentSync: 1,
            hoverProvider: true,
            definitionProvider: true,
            referencesProvider: true,
            renameProvider: true
        },
        serverInfo: { name: 'fake-basedpyright', version: `${SERVER_VERSION}${configFlag}${applyFlag}` }
    });
}

async function handleMessage(message) {
    if (!message || typeof message !== 'object') {
        return;
    }
    if (Object.prototype.hasOwnProperty.call(message, 'id') && typeof message.method !== 'string') {
        const resolve = pendingServerRequests.get(message.id);
        if (resolve) {
            pendingServerRequests.delete(message.id);
            if (message.error) {
                resolve(undefined);
            } else {
                resolve(message.result);
            }
        }
        return;
    }
    const { id, method, params } = message;
    switch (method) {
        case 'initialize':
            await handleInitialize(id);
            return;
        case 'initialized':
        case 'workspace/didChangeConfiguration':
        case '$/cancelRequest':
            return;
        case 'shutdown':
            if (!IGNORE_SHUTDOWN) {
                sendResponse(id, null);
            }
            return;
        case 'exit':
            if (!IGNORE_SHUTDOWN) {
                process.exit(0);
            }
            return;
        case 'textDocument/didOpen': {
            const td = params && params.textDocument;
            if (td && typeof td.uri === 'string') {
                documents.set(td.uri, { text: String(td.text || ''), version: Number(td.version) || 1 });
                publish(td.uri, DIAG_DELAY_MS);
            }
            return;
        }
        case 'textDocument/didChange': {
            const td = params && params.textDocument;
            const changes = params && Array.isArray(params.contentChanges) ? params.contentChanges : [];
            if (td && typeof td.uri === 'string') {
                const current = documents.get(td.uri) || { text: '', version: 0 };
                const source =
                    changes.length > 0 && typeof changes[changes.length - 1].text === 'string'
                        ? changes[changes.length - 1].text
                        : current.text;
                documents.set(td.uri, { text: source, version: Number(td.version) || current.version + 1 });
                publish(td.uri, DIAG_DELAY_MS);
            }
            return;
        }
        case 'textDocument/didClose': {
            const td = params && params.textDocument;
            if (td && typeof td.uri === 'string') {
                documents.delete(td.uri);
                sendNotification('textDocument/publishDiagnostics', { uri: td.uri, diagnostics: [] });
            }
            return;
        }
        case 'textDocument/hover': {
            if (EXIT_ON_HOVER) {
                process.exit(3);
                return;
            }
            const respond = () => {
                if (HOVER_ERROR) {
                    sendError(id, -32000, 'fake hover failed');
                    return;
                }
                const td = params && params.textDocument;
                const uri = td && td.uri;
                const doc = documents.get(uri);
                if (!doc) {
                    sendResponse(id, null);
                    return;
                }
                sendResponse(id, {
                    contents: {
                        kind: 'markdown',
                        value: `fake hover ${MARKER} version=${doc.version} word=${wordAt(doc.text, params.position)}`
                    }
                });
            };
            if (HOVER_DELAY_MS > 0) {
                setTimeout(respond, HOVER_DELAY_MS);
            } else {
                respond();
            }
            return;
        }
        case 'textDocument/definition': {
            const td = params && params.textDocument;
            const uri = td && td.uri;
            if (DEFINITION_LINK) {
                sendResponse(id, [
                    {
                        targetUri: uri,
                        targetRange: {
                            start: { line: 0, character: 0 },
                            end: { line: 0, character: 4 }
                        },
                        targetSelectionRange: {
                            start: { line: 0, character: 2 },
                            end: { line: 0, character: 4 }
                        }
                    }
                ]);
            } else {
                sendResponse(id, [
                    {
                        uri,
                        range: {
                            start: { line: 0, character: 0 },
                            end: { line: 0, character: 2 }
                        }
                    }
                ]);
            }
            return;
        }
        case 'textDocument/references': {
            const td = params && params.textDocument;
            const uri = td && td.uri;
            sendResponse(id, [
                {
                    uri,
                    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }
                },
                {
                    uri,
                    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } }
                }
            ]);
            return;
        }
        case 'textDocument/rename': {
            const td = params && params.textDocument;
            const uri = td && td.uri;
            const doc = documents.get(uri);
            const newName = params && typeof params.newName === 'string' ? params.newName : 'renamed';
            if (RENAME_MODE === 'null') {
                sendResponse(id, null);
                return;
            }
            if (RENAME_MODE === 'outside') {
                const outsideUri = pathToFileURL(path.join(process.cwd(), '..', 'outside.py')).href;
                sendResponse(id, { changes: { [outsideUri]: textEdit(newName) } });
                return;
            }
            if (RENAME_MODE === 'fileOperation') {
                sendResponse(id, {
                    documentChanges: [{ kind: 'create', uri: pathToFileURL(path.join(process.cwd(), 'new.py')).href }]
                });
                return;
            }
            if (RENAME_MODE === 'stale') {
                sendResponse(id, {
                    documentChanges: [
                        {
                            textDocument: { uri, version: (doc ? doc.version : 1) + 5 },
                            edits: textEdit(newName)
                        }
                    ]
                });
                return;
            }
            if (RENAME_MODE === 'documentChanges') {
                sendResponse(id, {
                    documentChanges: [
                        {
                            textDocument: { uri, version: doc ? doc.version : undefined },
                            edits: textEdit(newName)
                        }
                    ]
                });
                return;
            }
            sendResponse(id, { changes: { [uri]: textEdit(newName) } });
            return;
        }
        default:
            if (typeof id !== 'undefined') {
                sendError(id, -32601, 'Method not found');
            }
    }
}

function processBuffer() {
    for (;;) {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) {
            return;
        }
        const header = buffer.subarray(0, headerEnd).toString('ascii');
        const match = /content-length:\s*(\d+)/i.exec(header);
        if (!match) {
            process.exit(1);
        }
        const length = Number(match[1]);
        const start = headerEnd + 4;
        if (buffer.length < start + length) {
            return;
        }
        const payload = buffer.subarray(start, start + length).toString('utf8');
        buffer = Buffer.from(buffer.subarray(start + length));
        let message;
        try {
            message = JSON.parse(payload);
        } catch {
            process.exit(1);
            return;
        }
        void handleMessage(message);
    }
}

process.stdin.on('data', (chunk) => {
    buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, Buffer.from(chunk)]);
    processBuffer();
});
process.stdin.on('end', () => process.exit(0));
if (IGNORE_SIGTERM) {
    process.on('SIGTERM', () => undefined);
}
process.on('uncaughtException', () => process.exit(1));
process.on('unhandledRejection', () => process.exit(1));
