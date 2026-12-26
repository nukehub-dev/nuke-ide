import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/**
 * Disposable real JupyterLab server and nbformat validation helpers for
 * standard `.ipynb` interoperability evidence.
 *
 * Every launch owns an isolated temp root (Jupyter config/runtime/data,
 * IPython, HOME, XDG dirs and kernel spec), binds loopback only, disables the
 * token for the disposable test server, and kills only its own process group.
 */

export const NUKE_JUPYTERLAB_PYTHON_ENV = 'NUKE_JUPYTERLAB_PYTHON';
export const DEFAULT_JUPYTERLAB_PYTHON = path.join(os.homedir(), '.cache', 'nuke-jupyterlab-verify-venv', 'bin', 'python');
const JUPYTERLAB_TEMP_PREFIX = 'nuke-jupyterlab-interop-';

export class JupyterLabHarnessPrerequisiteError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'JupyterLabHarnessPrerequisiteError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export interface JupyterLabInteropVersions {
    readonly python: string;
    readonly jupyterlab: string;
    readonly jupyter_server: string;
    readonly jupyter_client: string;
    readonly ipykernel: string;
    readonly nbformat: string;
    readonly nbclient: string;
}

export interface JupyterLabInteropRuntime {
    readonly executable: string;
    readonly versions: JupyterLabInteropVersions;
}

export type NotebookOutputSummary =
    | { type: 'stream'; name: string; text: string }
    | {
          type: 'display_data' | 'execute_result';
          data: Record<string, unknown>;
          metadata: Record<string, unknown>;
          execution_count?: number | null;
      }
    | { type: 'error'; ename: string; evalue: string; traceback: string[] }
    | { type: 'other'; output_type: string; raw: unknown };

export interface NotebookSummary {
    readonly nbformat: number;
    readonly nbformat_minor: number;
    readonly cell_ids: (string | null)[];
    readonly cell_types: string[];
    readonly sources: string[];
    readonly cell_metadata: Record<string, unknown>[];
    readonly attachments: (Record<string, Record<string, unknown>> | null)[];
    readonly notebook_metadata: Record<string, unknown>;
    readonly execution_counts: (number | null)[];
    readonly outputs: NotebookOutputSummary[][];
}

export interface NotebookValidationResult {
    readonly path: string;
    readonly versions: JupyterLabInteropVersions;
    readonly notebook: NotebookSummary;
}

const VERSIONS_SCRIPT = `
import json, platform
from importlib import metadata
import nbformat, nbclient, jupyter_client, ipykernel, jupyterlab, jupyter_server

def version(name):
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return "unavailable"

print(json.dumps({
    "python": platform.python_version(),
    "jupyterlab": version("jupyterlab"),
    "jupyter_server": version("jupyter-server"),
    "jupyter_client": version("jupyter-client"),
    "ipykernel": version("ipykernel"),
    "nbformat": version("nbformat"),
    "nbclient": version("nbclient"),
}))
`;

const VALIDATE_NOTEBOOK_SCRIPT = `
import json, platform, sys
from importlib import metadata
import nbformat, nbclient, jupyter_client, ipykernel, jupyterlab, jupyter_server

def version(name):
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return "unavailable"

def text(value):
    if isinstance(value, list):
        return "".join(str(part) for part in value)
    if isinstance(value, str):
        return value
    if value is None:
        return ""
    return json.dumps(value, sort_keys=True)

def json_value(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except Exception:
            return value
    return value

def base64_value(value):
    return "".join(text(value).split())

def normalize_output(output):
    output_type = output["output_type"]
    if output_type == "stream":
        return {"type": "stream", "name": output.get("name", "stdout"), "text": text(output.get("text", ""))}
    if output_type in ("display_data", "execute_result"):
        data = {}
        for mime, value in sorted(output.get("data", {}).items()):
            if mime.startswith("image/"):
                data[mime] = base64_value(value)
            elif mime.endswith("+json") or mime == "application/json":
                data[mime] = json_value(value)
            else:
                data[mime] = text(value)
        result = {
            "type": output_type,
            "data": data,
            "metadata": json.loads(json.dumps(output.get("metadata", {}))),
        }
        if output_type == "execute_result":
            result["execution_count"] = output.get("execution_count")
        return result
    if output_type == "error":
        return {
            "type": "error",
            "ename": output.get("ename"),
            "evalue": output.get("evalue"),
            "traceback": [text(line) for line in output.get("traceback", [])],
        }
    return {"type": "other", "output_type": output_type, "raw": json.loads(json.dumps(output))}

path = sys.argv[1]
node = nbformat.read(path, as_version=nbformat.NO_CONVERT)
nbformat.validate(node)
cells = node["cells"]
summary = {
    "nbformat": node["nbformat"],
    "nbformat_minor": node["nbformat_minor"],
    "cell_ids": [cell.get("id") for cell in cells],
    "cell_types": [cell["cell_type"] for cell in cells],
    "sources": [text(cell.get("source", "")) for cell in cells],
    "cell_metadata": [json.loads(json.dumps(cell.get("metadata", {}))) for cell in cells],
    "attachments": [json.loads(json.dumps(cell["attachments"])) if "attachments" in cell else None for cell in cells],
    "notebook_metadata": json.loads(json.dumps(node.get("metadata", {}))),
    "execution_counts": [cell.get("execution_count") for cell in cells if cell["cell_type"] == "code"],
    "outputs": [
        [normalize_output(output) for output in cell.get("outputs", [])] if cell["cell_type"] == "code" else []
        for cell in cells
    ],
}
print(json.dumps({
    "versions": {
        "python": platform.python_version(),
        "jupyterlab": version("jupyterlab"),
        "jupyter_server": version("jupyter-server"),
        "jupyter_client": version("jupyter-client"),
        "ipykernel": version("ipykernel"),
        "nbformat": version("nbformat"),
        "nbclient": version("nbclient"),
    },
    "notebook": summary,
}))
`;

function resolvePythonExecutable(executable?: string): string {
    const requested = (executable ?? process.env[NUKE_JUPYTERLAB_PYTHON_ENV] ?? DEFAULT_JUPYTERLAB_PYTHON).trim();
    return path.resolve(requested);
}

function bounded(value: string, maxLength = 1200): string {
    const normalized = value.replace(/\s+/g, ' ').trim();
    return normalized.length <= maxLength ? normalized : `...${normalized.slice(-(maxLength - 3))}`;
}

function runPythonScript(
    executable: string,
    script: string,
    args: string[] = [],
    options: { timeoutMs?: number } = {}
): { stdout: string; stderr: string; status: number | null; error?: Error } {
    const result = spawnSync(executable, ['-c', script, ...args], {
        shell: false,
        encoding: 'utf-8',
        timeout: options.timeoutMs ?? 30_000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    });
    return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        status: result.status,
        error: result.error
    };
}

/** Verify the configured interpreter packages JupyterLab and the notebook stack. */
export function ensureJupyterLabInteropReady(executable?: string): JupyterLabInteropRuntime {
    const resolved = resolvePythonExecutable(executable);
    let stats: fs.Stats;
    try {
        stats = fs.statSync(resolved);
    } catch {
        throw new JupyterLabHarnessPrerequisiteError(
            `JupyterLab verification Python does not exist: ${resolved}. Set ${NUKE_JUPYTERLAB_PYTHON_ENV} to a Python ` +
                'environment with jupyterlab, ipykernel, jupyter_server, jupyter_client, nbformat and nbclient.'
        );
    }
    if (!stats.isFile()) {
        throw new JupyterLabHarnessPrerequisiteError(`JupyterLab verification Python is not a file: ${resolved}`);
    }
    const probe = runPythonScript(resolved, VERSIONS_SCRIPT);
    if (probe.error) {
        throw new JupyterLabHarnessPrerequisiteError(
            `Could not execute JupyterLab verification Python ${resolved}: ${probe.error.message}`
        );
    }
    if (probe.status !== 0) {
        throw new JupyterLabHarnessPrerequisiteError(
            `Python ${resolved} cannot import the JupyterLab interoperability stack: ${bounded(probe.stderr || probe.stdout) || 'no output'}. ` +
                `Install jupyterlab, ipykernel, nbformat, nbclient and jupyter_client or set ${NUKE_JUPYTERLAB_PYTHON_ENV}.`
        );
    }
    try {
        const versions = JSON.parse(probe.stdout.trim().split(/\r?\n/).pop() ?? '') as JupyterLabInteropVersions;
        if (!versions.jupyterlab || !versions.nbformat || !versions.ipykernel) {
            throw new Error('incomplete version JSON');
        }
        return { executable: resolved, versions };
    } catch (error) {
        throw new JupyterLabHarnessPrerequisiteError(
            `Could not parse JupyterLab version probe output: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/** Validate a saved `.ipynb` with nbformat and return a normalized semantic summary. */
export function validateNotebookWithNbformat(pythonExecutable: string, notebookPath: string): NotebookValidationResult {
    const resolved = path.resolve(notebookPath);
    const result = runPythonScript(pythonExecutable, VALIDATE_NOTEBOOK_SCRIPT, [resolved], { timeoutMs: 45_000 });
    if (result.error) {
        throw new Error(`nbformat validation failed to start for ${resolved}: ${result.error.message}`);
    }
    if (result.status !== 0) {
        throw new Error(
            `nbformat validation failed for ${resolved} (status ${String(result.status)}): ${bounded(result.stderr || result.stdout, 2400)}`
        );
    }
    try {
        const parsed = JSON.parse(result.stdout.trim().split(/\r?\n/).pop() ?? '') as {
            versions: JupyterLabInteropVersions;
            notebook: NotebookSummary;
        };
        return { path: resolved, versions: parsed.versions, notebook: parsed.notebook };
    } catch (error) {
        throw new Error(
            `Could not parse nbformat validation output for ${resolved}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = address && typeof address === 'object' ? address.port : undefined;
            server.close((error) => {
                if (error) {
                    reject(error);
                } else if (!port) {
                    reject(new Error('Could not allocate a free loopback port for JupyterLab'));
                } else {
                    resolve(port);
                }
            });
        });
    });
}

function probeHttpStatus(url: string, timeoutMs = 1500): Promise<number | undefined> {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (status?: number) => {
            if (!settled) {
                settled = true;
                resolve(status);
            }
        };
        const request = http.get(url, { timeout: timeoutMs }, (response) => {
            response.resume();
            finish(response.statusCode);
        });
        request.on('timeout', () => {
            request.destroy();
            finish(undefined);
        });
        request.on('error', () => finish(undefined));
    });
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        let settled = false;
        const finish = (exited: boolean) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                child.removeListener('exit', onExit);
                resolve(exited);
            }
        };
        const onExit = () => finish(true);
        const timer = setTimeout(() => finish(false), timeoutMs);
        timer.unref?.();
        child.once('exit', onExit);
    });
}

export interface JupyterLabInteropServerOptions {
    readonly workspace: string;
    readonly pythonExecutable: string;
    readonly readinessTimeoutMs?: number;
    readonly stopTimeoutMs?: number;
}

export interface JupyterLabInteropServer {
    readonly url: string;
    readonly port: number;
    readonly workspace: string;
    readonly rootDir: string;
    readonly logPath: string;
    readonly pythonExecutable: string;
    logs(): string;
    stop(): Promise<void>;
}

/**
 * Launch a disposable JupyterLab Server on a free loopback port with isolated
 * config/runtime/data/home directories and a python3 kernelspec pointing at
 * the verification interpreter.
 */
export async function launchJupyterLabInteropServer(options: JupyterLabInteropServerOptions): Promise<JupyterLabInteropServer> {
    const workspace = path.resolve(options.workspace);
    fs.mkdirSync(workspace, { recursive: true });
    const pythonExecutable = path.resolve(options.pythonExecutable);
    const pythonBinDir = path.dirname(pythonExecutable);
    const jupyterLabScript = path.join(pythonBinDir, 'jupyter-lab');
    if (!fs.existsSync(jupyterLabScript)) {
        throw new JupyterLabHarnessPrerequisiteError(
            `jupyter-lab executable is missing next to ${pythonExecutable} (${jupyterLabScript}). ` +
                `Set ${NUKE_JUPYTERLAB_PYTHON_ENV} to a JupyterLab virtualenv interpreter.`
        );
    }
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), JUPYTERLAB_TEMP_PREFIX));
    const makeDir = (relative: string, mode?: number): string => {
        const dir = path.join(rootDir, relative);
        fs.mkdirSync(dir, { recursive: true, mode });
        if (mode !== undefined) {
            fs.chmodSync(dir, mode);
        }
        return dir;
    };
    const configDir = makeDir('config');
    const runtimeDir = makeDir('runtime', 0o700);
    const dataDir = makeDir('data');
    const ipythonDir = makeDir('ipython');
    const homeDir = makeDir('home');
    const tmpDir = makeDir('tmp');
    const xdgConfig = makeDir('xdg/config');
    const xdgData = makeDir('xdg/data');
    const xdgCache = makeDir('xdg/cache');
    const kernelspecDir = path.join(dataDir, 'kernels', 'python3');
    fs.mkdirSync(kernelspecDir, { recursive: true });
    fs.writeFileSync(
        path.join(kernelspecDir, 'kernel.json'),
        JSON.stringify({
            argv: [pythonExecutable, '-m', 'ipykernel_launcher', '-f', '{connection_file}'],
            display_name: 'Python 3 (ipykernel)',
            language: 'python'
        }),
        'utf-8'
    );
    const port = await findFreePort();
    const logPath = path.join(rootDir, 'jupyterlab-server.log');
    const logFd = fs.openSync(logPath, 'a');
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.JUPYTER_TOKEN;
    delete env.JUPYTER_PASSWORD;
    Object.assign(env, {
        JUPYTER_CONFIG_DIR: configDir,
        JUPYTER_RUNTIME_DIR: runtimeDir,
        JUPYTER_DATA_DIR: dataDir,
        IPYTHONDIR: ipythonDir,
        HOME: homeDir,
        USERPROFILE: homeDir,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: xdgData,
        XDG_CACHE_HOME: xdgCache,
        TMPDIR: tmpDir,
        TMP: tmpDir,
        TEMP: tmpDir,
        MPLCONFIGDIR: path.join(xdgConfig, 'matplotlib'),
        PYTHONDONTWRITEBYTECODE: '1',
        PATH: `${pythonBinDir}${path.delimiter}${process.env.PATH ?? ''}`
    });
    const args = [
        '--no-browser',
        '--ServerApp.ip=127.0.0.1',
        `--ServerApp.port=${port}`,
        '--ServerApp.port_retries=0',
        `--ServerApp.root_dir=${workspace}`,
        '--IdentityProvider.token=',
        '--ServerApp.password=',
        '--ServerApp.disable_check_xsrf=True',
        '--ServerApp.open_browser=False'
    ];
    const child = spawn(jupyterLabScript, args, {
        env,
        stdio: ['ignore', logFd, logFd],
        detached: process.platform !== 'win32'
    });
    fs.closeSync(logFd);
    const logText = (): string => {
        try {
            const content = fs.readFileSync(logPath, 'utf-8');
            return content.length <= 16_000 ? content : `...${content.slice(-16_000)}`;
        } catch {
            return '';
        }
    };
    let stopped = false;
    let exitInfo: string | undefined;
    child.once('exit', (code, signal) => {
        exitInfo = `JupyterLab server exited early (code=${String(code)}, signal=${String(signal)})`;
    });
    child.once('error', (error) => {
        exitInfo = `JupyterLab server spawn failed: ${error.message}`;
    });
    const stop = async (): Promise<void> => {
        if (stopped) {
            return;
        }
        stopped = true;
        if (child.exitCode === null && child.signalCode === null) {
            const signalTree = (signal: NodeJS.Signals) => {
                if (!child.pid) {
                    return;
                }
                try {
                    if (process.platform !== 'win32') {
                        process.kill(-child.pid, signal);
                    } else {
                        child.kill(signal);
                    }
                } catch {
                    // already gone
                }
            };
            signalTree('SIGTERM');
            const exited = await waitForChildExit(child, options.stopTimeoutMs ?? 8_000);
            if (!exited) {
                signalTree('SIGKILL');
                await waitForChildExit(child, 3_000);
            }
        }
        child.removeAllListeners();
        if (path.basename(rootDir).startsWith(JUPYTERLAB_TEMP_PREFIX)) {
            fs.rmSync(rootDir, { recursive: true, force: true });
        }
    };

    try {
        const url = `http://127.0.0.1:${port}`;
        const deadline = Date.now() + (options.readinessTimeoutMs ?? 60_000);
        let ready = false;
        while (Date.now() < deadline) {
            if (exitInfo) {
                throw new Error(`${exitInfo}\n${logText()}`);
            }
            const status = await probeHttpStatus(`${url}/api`);
            if (status !== undefined && status >= 200 && status < 400) {
                ready = true;
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (!ready) {
            throw new Error(`JupyterLab server did not become ready at ${url}\n${logText()}`);
        }
        return {
            url,
            port,
            workspace,
            rootDir,
            logPath,
            pythonExecutable,
            logs: logText,
            stop
        };
    } catch (error) {
        await stop();
        throw error;
    }
}
