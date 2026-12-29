import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Check, ResourceDef, Step } from './catalog.js';

export type CheckDetail = { verification: string; ok: boolean; message: string };
export type CheckOutcome = { ok: boolean; details: CheckDetail[] };
export type Log = (line: string) => void;

/** Ce que la plateforme demande à l'hôte : vérifier et installer une ressource du catalogue, rien d'autre. */
export interface ResourceHost {
  readonly name: 'simulated' | 'local' | 'remote';
  check(def: ResourceDef): Promise<CheckOutcome>;
  install(def: ResourceDef, log: Log): Promise<void>;
  restart(unit: string, log: Log): Promise<void>;
}

export type Exec = (
  file: string,
  args: readonly string[],
  env?: Record<string, string>,
) => Promise<{ code: number; output: string }>;
export const realExec: Exec = (file, args, env) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { env: { ...process.env, ...env }, maxBuffer: 8 * 1024 * 1024, timeout: 30 * 60_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, output: `${stdout}${stderr}`.trim() });
      },
    );
  });

const exists = async (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );
const GIB = 1024 ** 3;

export type LocalOptions = {
  exec?: Exec;
  hypervisorDir?: string;
  fetchImpl?: typeof fetch;
  paths?: { cpuinfo?: string; kvm?: string; bin?: readonly string[] };
};

/** Hôte réel : s'exécute en root dans le service privilégié. Toutes les commandes viennent du catalogue, avec des arguments fixes. */
export class LocalHost implements ResourceHost {
  readonly name = 'local' as const;
  private readonly exec: Exec;
  private readonly dir: string;
  private readonly doFetch: typeof fetch;
  private readonly cpuinfo: string;
  private readonly kvm: string;
  private readonly bin: readonly string[];
  constructor(options: LocalOptions = {}) {
    this.exec = options.exec ?? realExec;
    this.dir = options.hypervisorDir ?? '/opt/sdn/hypervisor';
    this.doFetch = options.fetchImpl ?? fetch;
    this.cpuinfo = options.paths?.cpuinfo ?? '/proc/cpuinfo';
    this.kvm = options.paths?.kvm ?? '/dev/kvm';
    this.bin = options.paths?.bin ?? [
      '/usr/local/sbin',
      '/usr/local/bin',
      '/usr/sbin',
      '/usr/bin',
      '/sbin',
      '/bin',
    ];
  }

  private async one(check: Check): Promise<CheckDetail> {
    switch (check.kind) {
      case 'kvm': {
        const flags = /\b(vmx|svm)\b/.test(await readFile(this.cpuinfo, 'utf8').catch(() => ''));
        const device = await exists(this.kvm);
        return {
          verification: 'KVM',
          ok: flags && device,
          message: !flags
            ? 'Aucun indicateur vmx/svm : virtualisation désactivée ou absente.'
            : !device
              ? '/dev/kvm absent (module kvm non chargé).'
              : 'Virtualisation matérielle disponible.',
        };
      }
      case 'command': {
        for (const dir of this.bin)
          if (await exists(join(dir, check.name)))
            return { verification: check.name, ok: true, message: `${check.name} présent.` };
        return { verification: check.name, ok: false, message: `${check.name} introuvable.` };
      }
      case 'service': {
        const { code } = await this.exec('systemctl', ['is-active', '--quiet', check.unit]);
        return {
          verification: check.unit,
          ok: code === 0,
          message: code === 0 ? `${check.unit} actif.` : `${check.unit} inactif ou absent.`,
        };
      }
      case 'file': {
        const info = await stat(check.path).catch(() => null);
        const ok = info !== null && (check.min_bytes === undefined || info.size >= check.min_bytes);
        return {
          verification: check.path,
          ok,
          message:
            info === null
              ? 'Absent.'
              : ok
                ? 'Présent.'
                : 'Présent mais incomplet (taille insuffisante).',
        };
      }
      case 'disk': {
        const fs = await statfs(check.path).catch(() => null);
        const free = fs ? (fs.bavail * fs.bsize) / GIB : 0;
        return {
          verification: `Disque ${check.path}`,
          ok: free >= check.min_gib,
          message: `${free.toFixed(1)} Gio libres (minimum ${check.min_gib}).`,
        };
      }
      case 'memory': {
        const total = totalmem() / GIB;
        return {
          verification: 'Mémoire',
          ok: total >= check.min_gib,
          message: `${total.toFixed(1)} Gio (minimum ${check.min_gib}).`,
        };
      }
    }
  }

  async check(def: ResourceDef): Promise<CheckOutcome> {
    const details = await Promise.all(def.verifier.map((check) => this.one(check)));
    return { ok: details.every((item) => item.ok), details };
  }

  async install(def: ResourceDef, log: Log): Promise<void> {
    for (const step of def.installer) await this.step(step, log);
    const after = await this.check(def);
    if (!after.ok)
      throw new Error(
        `Vérification après installation : ${after.details
          .filter((item) => !item.ok)
          .map((item) => `${item.verification} — ${item.message}`)
          .join(' ; ')}`,
      );
  }

  async restart(unit: string, log: Log): Promise<void> {
    await this.run('systemctl', ['restart', unit], log);
  }

  private async run(
    file: string,
    args: readonly string[],
    log: Log,
    env?: Record<string, string>,
  ): Promise<void> {
    log(`$ ${file} ${args.join(' ')}`);
    const { code, output } = await this.exec(file, args, env);
    for (const line of output.split('\n').slice(-40)) if (line.trim()) log(line.slice(0, 300));
    if (code !== 0) throw new Error(`${file} a échoué (code ${code}).`);
  }

  private async step(step: Step, log: Log): Promise<void> {
    switch (step.kind) {
      case 'apt':
        await this.run('apt-get', ['-o', 'DPkg::Lock::Timeout=600', 'update'], log);
        return this.run(
          'apt-get',
          [
            '-o',
            'DPkg::Lock::Timeout=600',
            'install',
            '-y',
            '--no-install-recommends',
            ...step.packages,
          ],
          log,
          { DEBIAN_FRONTEND: 'noninteractive' },
        );
      case 'service':
        return this.run(
          'systemctl',
          step.action === 'restart' ? ['restart', step.unit] : ['enable', '--now', step.unit],
          log,
        );
      case 'script':
        return this.run('bash', [join(this.dir, 'scripts', 'real', step.name)], log, {
          DEBIAN_FRONTEND: 'noninteractive',
        });
      case 'mkdir':
        await mkdir(step.path, { recursive: true, mode: 0o755 });
        await chmod(step.path, 0o755);
        log(`Dossier ${step.path} prêt.`);
        return;
      case 'download':
        return this.download(step, log);
    }
  }

  /** Une panne réseau est expliquée à l'utilisateur, pas renvoyée brute (« fetch failed »). */
  private async get(address: string): Promise<Response> {
    try {
      return await this.doFetch(address);
    } catch {
      throw new Error(
        `Impossible de joindre ${new URL(address).host} : vérifiez la connexion à Internet de l’hôte, puis réessayez.`,
      );
    }
  }

  private async download(step: Extract<Step, { kind: 'download' }>, log: Log): Promise<void> {
    for (const address of [step.url, step.checksum_url])
      if (!address.startsWith('https://'))
        throw new Error('Téléchargement refusé : seule une adresse https:// est acceptée.');
    log(`Récupération de l’empreinte (${step.algo}) depuis ${new URL(step.checksum_url).host}…`);
    const sums = await this.get(step.checksum_url);
    if (!sums.ok) throw new Error(`Empreintes indisponibles (HTTP ${sums.status}).`);
    const line = (await sums.text())
      .split('\n')
      .map((entry) => entry.trim().split(/\s+/))
      .find((parts) => parts[1]?.replace(/^\*/, '') === step.checksum_name);
    const expected = line?.[0]?.toLowerCase();
    if (!expected || !/^[0-9a-f]{64,128}$/.test(expected))
      throw new Error(`Empreinte de ${step.checksum_name} introuvable dans le fichier de somme.`);
    log(`Téléchargement de ${step.checksum_name} (peut prendre plusieurs minutes)…`);
    const response = await this.get(step.url);
    if (!response.ok || !response.body)
      throw new Error(`Téléchargement impossible (HTTP ${response.status}).`);
    await mkdir(dirname(step.dest), { recursive: true, mode: 0o755 });
    const partial = `${step.dest}.part`;
    const hash = createHash(step.algo);
    let bytes = 0;
    let lastLog = 0;
    const source = Readable.fromWeb(response.body as never);
    source.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      bytes += chunk.length;
      if (bytes - lastLog >= 50 * 1024 * 1024) {
        lastLog = bytes;
        log(`${Math.round(bytes / 1024 / 1024)} Mio reçus…`);
      }
    });
    try {
      await pipeline(source, createWriteStream(partial, { mode: 0o644 }));
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    const actual = hash.digest('hex');
    if (actual !== expected) {
      await rm(partial, { force: true });
      throw new Error(
        'Empreinte différente de celle publiée : fichier supprimé, image non installée.',
      );
    }
    await chmod(partial, 0o644);
    await rename(partial, step.dest);
    log(`Image vérifiée (${step.algo} conforme) et installée : ${step.dest}`);
  }
}

/** Hôte simulé : aucun effet sur la machine. Utilisé en mode simulé et pour les tests. */
export class SimulatedHost implements ResourceHost {
  readonly name = 'simulated' as const;
  private readonly present: Set<string>;
  constructor(
    initiallyPresent: readonly string[] = ['kvm', 'memoire', 'disque'],
    private readonly delayMs = 0,
    private readonly failing: ReadonlySet<string> = new Set(),
  ) {
    this.present = new Set(initiallyPresent);
  }
  private pause = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, this.delayMs);
    });
  async check(def: ResourceDef): Promise<CheckOutcome> {
    const ok = this.present.has(def.id);
    return {
      ok,
      details: def.verifier.map((check) => ({
        verification:
          check.kind === 'command'
            ? check.name
            : check.kind === 'service'
              ? check.unit
              : check.kind === 'file'
                ? check.path
                : check.kind,
        ok,
        message: ok ? 'Présent (simulé).' : 'Absent (simulé).',
      })),
    };
  }
  async install(def: ResourceDef, log: Log): Promise<void> {
    if (def.installer.length === 0)
      throw new Error('Cette ressource ne peut pas être installée automatiquement.');
    for (const step of def.installer) {
      log(
        `[simulé] ${step.kind}${'name' in step ? ` ${step.name}` : ''}${'packages' in step ? ` ${step.packages.join(' ')}` : ''}${'unit' in step ? ` ${step.unit}` : ''}`,
      );
      await this.pause();
    }
    if (this.failing.has(def.id)) throw new Error('Échec simulé de l’installation.');
    this.present.add(def.id);
  }
  async restart(unit: string, log: Log): Promise<void> {
    log(`[simulé] redémarrage de ${unit}`);
    await this.pause();
  }
}
