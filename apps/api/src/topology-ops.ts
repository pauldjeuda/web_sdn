import { controllerClient, infraClient } from './integrations.js';
import { sequelize } from './db.js';
import { config } from './config.js';
import { checkNewLink } from './topology-rules.js';
import {
  RefusedError,
  inspect,
  jsonObject,
  machineById,
  putMachine,
  rows,
  waitForVm,
} from './infra-helpers.js';

/**
 * Opérations de topologie (CU4) : switchs, liens, suppression et modification de machines.
 * Chaque type fournit validation (RG3), application, vérification par relecture de l'état réel et compensation (RG4).
 * Les suppressions sont logiques (`supprime_le`) afin de pouvoir être compensées.
 */
export type TopologyOperation = {
  id: string;
  type: string;
  cible_id: string;
  parametres: Record<string, unknown> | string;
};
export const TOPOLOGY_TYPES = [
  'creer_switch',
  'supprimer_switch',
  'creer_lien',
  'supprimer_lien',
  'supprimer_machine',
  'modifier_machine',
] as const;
export const isTopologyType = (type: string): boolean =>
  (TOPOLOGY_TYPES as readonly string[]).includes(type);

type SwitchRow = {
  id: string;
  hote_id: string;
  nom: string;
  dpid: string;
  supprime_le: string | null;
};
type LinkRow = {
  id: string;
  type: string;
  extremite_a_id: string;
  extremite_b_id: string;
  debit_max_mbps: number | null;
  supprime_le: string | null;
};
const params = (item: TopologyOperation): Record<string, unknown> =>
  jsonObject(item.parametres) ?? {};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const ignore404 = (error: unknown): void => {
  if (!(error instanceof Error && error.message === 'ADAPTER_404')) throw error;
};

export async function switchById(id: string, includeDeleted = false): Promise<SwitchRow> {
  const [found] = await rows<SwitchRow>(
    `SELECT id,hote_id,nom,dpid,supprime_le FROM switches WHERE id=:id ${includeDeleted ? '' : 'AND supprime_le IS NULL'} LIMIT 1`,
    { id },
  );
  if (!found) throw new RefusedError('SWITCH_NOT_FOUND');
  return found;
}
export async function linkById(id: string, includeDeleted = false): Promise<LinkRow> {
  const [found] = await rows<LinkRow>(
    `SELECT id,type,extremite_a_id,extremite_b_id,debit_max_mbps,supprime_le FROM liens WHERE id=:id ${includeDeleted ? '' : 'AND supprime_le IS NULL'} LIMIT 1`,
    { id },
  );
  if (!found) throw new RefusedError('LINK_NOT_FOUND');
  return found;
}
/** Noms de ports patch (≤ 15 caractères) dérivés de l'identifiant du lien. */
export const linkPorts = (linkId: string): { name: string; a: string; b: string } => ({
  name: `l-${linkId.slice(0, 8)}`,
  a: `pa-${linkId.slice(0, 8)}`,
  b: `pb-${linkId.slice(0, 8)}`,
});

export async function putBridge(sw: SwitchRow): Promise<void> {
  await infraClient.request(`/bridges/${encodeURIComponent(sw.nom)}`, {
    method: 'PUT',
    body: JSON.stringify({
      dpid: sw.dpid,
      controller_target: config.OVS_CONTROLLER_TARGET,
      fail_mode: 'secure',
      protocols: 'OpenFlow13',
    }),
  });
}
export async function putLink(link: LinkRow): Promise<void> {
  const a = await switchById(link.extremite_a_id, true);
  const b = await switchById(link.extremite_b_id, true);
  const ports = linkPorts(link.id);
  await infraClient.request(`/links/${ports.name}`, {
    method: 'PUT',
    body: JSON.stringify({ bridge_a: a.nom, port_a: ports.a, bridge_b: b.nom, port_b: ports.b }),
  });
}
async function deleteLink(link: LinkRow): Promise<void> {
  const ports = linkPorts(link.id);
  await infraClient
    .request(`/links/${ports.name}?port_a=${ports.a}&port_b=${ports.b}`, { method: 'DELETE' })
    .catch(ignore404);
}
async function waitFor(
  check: () => Promise<boolean>,
  failure: string,
  attempts = 20,
): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error(`VERIFICATION_FAILED:${failure}`);
}
const controllerSees = async (dpid: string): Promise<boolean> =>
  (await controllerClient.request<Array<{ dpid: string; connected: boolean }>>('/switches')).some(
    (item) => item.dpid === dpid && item.connected,
  );
async function bridgeExists(name: string): Promise<boolean> {
  return (await inspect()).bridges.some((bridge) => bridge.name === name);
}
async function linkObserved(link: LinkRow): Promise<boolean> {
  const ports = linkPorts(link.id);
  const bridges = (await inspect()).bridges;
  return bridges.some((bridge) =>
    bridge.ports.some((port) => port.name === ports.a && port.peer === ports.b),
  );
}

export async function validateTopology(item: TopologyOperation): Promise<void> {
  const p = params(item);
  switch (item.type) {
    case 'creer_switch':
      await switchById(item.cible_id);
      return;
    case 'supprimer_switch': {
      await switchById(item.cible_id);
      const [machines] = await rows<{ total: number }>(
        'SELECT COUNT(*) AS total FROM machines WHERE switch_id=:id AND supprime_le IS NULL',
        { id: item.cible_id },
      );
      const [links] = await rows<{ total: number }>(
        'SELECT COUNT(*) AS total FROM liens WHERE supprime_le IS NULL AND (extremite_a_id=:id OR extremite_b_id=:id)',
        { id: item.cible_id },
      );
      const [flows] = await rows<{ total: number }>(
        "SELECT COUNT(*) AS total FROM regles_flux WHERE switch_id=:id AND etat<>'supprime'",
        { id: item.cible_id },
      );
      if (machines?.total) throw new RefusedError('SWITCH_HAS_MACHINES');
      if (links?.total) throw new RefusedError('SWITCH_HAS_LINKS');
      if (flows?.total) throw new RefusedError('SWITCH_HAS_FLOWS');
      return;
    }
    case 'creer_lien': {
      const link = await linkById(item.cible_id);
      const a = await switchById(link.extremite_a_id);
      const b = await switchById(link.extremite_b_id);
      if (a.hote_id !== b.hote_id) throw new RefusedError('LINK_CROSS_HOST');
      const others = await rows<{ extremite_a_id: string; extremite_b_id: string }>(
        "SELECT extremite_a_id,extremite_b_id FROM liens WHERE supprime_le IS NULL AND type='switch_switch' AND id<>:id",
        { id: link.id },
      );
      const check = checkNewLink(
        others.map((edge) => ({ a: edge.extremite_a_id, b: edge.extremite_b_id })),
        a.id,
        b.id,
      );
      if (!check.ok) throw new RefusedError(check.code);
      return;
    }
    case 'supprimer_lien':
      await linkById(item.cible_id);
      return;
    case 'supprimer_machine':
      await machineById(item.cible_id).catch(() => {
        throw new RefusedError('MACHINE_NOT_FOUND');
      });
      return;
    case 'modifier_machine': {
      const machine = await machineById(item.cible_id).catch(() => {
        throw new RefusedError('MACHINE_NOT_FOUND');
      });
      if (machine.etat === 'demarree') throw new RefusedError('MACHINE_RUNNING');
      if (p.action === 'rattacher') {
        const target = await switchById(String(p.switch_id));
        if (target.hote_id !== machine.hote_id) throw new RefusedError('LINK_CROSS_HOST');
      }
      return;
    }
    default:
      throw new RefusedError(`UNSUPPORTED_OPERATION:${item.type}`);
  }
}

export async function applyTopology(item: TopologyOperation): Promise<void> {
  const p = params(item);
  switch (item.type) {
    case 'creer_switch':
      await putBridge(await switchById(item.cible_id));
      return;
    case 'supprimer_switch': {
      const sw = await switchById(item.cible_id);
      await infraClient
        .request(`/bridges/${encodeURIComponent(sw.nom)}`, { method: 'DELETE' })
        .catch(ignore404);
      return;
    }
    case 'creer_lien':
      await putLink(await linkById(item.cible_id));
      return;
    case 'supprimer_lien':
      await deleteLink(await linkById(item.cible_id));
      return;
    case 'supprimer_machine': {
      const machine = await machineById(item.cible_id);
      if (machine.etat === 'demarree') {
        await infraClient
          .request(`/vms/${encodeURIComponent(machine.nom)}/stop`, { method: 'POST', body: '{}' })
          .catch(ignore404);
        await waitForVm(machine.id, 'shutoff').catch(() => undefined);
      }
      await infraClient
        .request(`/vms/${encodeURIComponent(machine.nom)}`, { method: 'DELETE' })
        .catch(ignore404);
      return;
    }
    case 'modifier_machine': {
      const machine = await machineById(item.cible_id);
      if (p.action === 'rattacher') {
        const target = await switchById(String(p.switch_id));
        await sequelize.query(
          "UPDATE machines SET switch_id=:sw, statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
          { replacements: { sw: target.id, id: machine.id } },
        );
        await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/attachment`, {
          method: 'PUT',
          body: JSON.stringify({
            bridge: target.nom,
            port_name: machine.port_ovs ?? `v-${machine.nom}`,
            mac: machine.adresse_mac,
          }),
        });
      } else {
        await sequelize.query(
          "UPDATE machines SET vcpu=:vcpu, memoire_mo=:mem, disque_go=:disk, statut_sync='a_appliquer', modifie_le=NOW(3) WHERE id=:id",
          {
            replacements: {
              vcpu: Number(p.vcpu ?? machine.vcpu),
              mem: Number(p.memoire_mo ?? machine.memoire_mo),
              disk: Number(p.disque_go ?? machine.disque_go),
              id: machine.id,
            },
          },
        );
        await putMachine(await machineById(machine.id));
      }
      return;
    }
    default:
      throw new Error(`UNSUPPORTED_OPERATION:${item.type}`);
  }
}

/** RG3 : l'état réel est relu avant de déclarer l'opération appliquée. */
export async function verifyTopology(item: TopologyOperation): Promise<void> {
  const p = params(item);
  switch (item.type) {
    case 'creer_switch': {
      const sw = await switchById(item.cible_id);
      await waitFor(() => bridgeExists(sw.nom), 'bridge_absent');
      await waitFor(() => controllerSees(sw.dpid), 'switch_non_connecte');
      await sequelize.query(
        "UPDATE switches SET etat='actif', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
        { replacements: { id: sw.id } },
      );
      return;
    }
    case 'supprimer_switch': {
      const sw = await switchById(item.cible_id);
      await waitFor(async () => !(await bridgeExists(sw.nom)), 'bridge_present');
      await sequelize.query(
        'UPDATE switches SET supprime_le=NOW(3), modifie_le=NOW(3) WHERE id=:id',
        { replacements: { id: sw.id } },
      );
      return;
    }
    case 'creer_lien': {
      const link = await linkById(item.cible_id);
      await waitFor(() => linkObserved(link), 'lien_absent');
      await sequelize.query(
        "UPDATE liens SET etat='actif', statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
        { replacements: { id: link.id } },
      );
      return;
    }
    case 'supprimer_lien': {
      const link = await linkById(item.cible_id);
      await waitFor(async () => !(await linkObserved(link)), 'lien_present');
      await sequelize.query('UPDATE liens SET supprime_le=NOW(3), modifie_le=NOW(3) WHERE id=:id', {
        replacements: { id: link.id },
      });
      return;
    }
    case 'supprimer_machine': {
      const machine = await machineById(item.cible_id);
      await waitForVm(machine.id, 'absent');
      await sequelize.query(
        "UPDATE machines SET supprime_le=NOW(3), etat='arretee', modifie_le=NOW(3) WHERE id=:id",
        { replacements: { id: machine.id } },
      );
      return;
    }
    case 'modifier_machine': {
      const machine = await machineById(item.cible_id);
      const observed = (await inspect()).vms.find((vm) => vm.id === machine.id);
      if (!observed) throw new Error('VERIFICATION_FAILED:vm_absente');
      if (
        p.action === 'rattacher'
          ? observed.bridge !== machine.switch_nom
          : observed.vcpu !== machine.vcpu || observed.memoire_mo !== machine.memoire_mo
      )
        throw new Error('VERIFICATION_FAILED:modification_non_observee');
      await sequelize.query(
        "UPDATE machines SET statut_sync='applique', modifie_le=NOW(3) WHERE id=:id",
        { replacements: { id: machine.id } },
      );
      return;
    }
    default:
      return;
  }
}

/** RG4 : rétablit l'état précédent ; chaque étape est idempotente. */
export async function compensateTopology(item: TopologyOperation): Promise<boolean> {
  const p = params(item);
  switch (item.type) {
    case 'creer_switch': {
      const sw = await switchById(item.cible_id, true);
      await infraClient
        .request(`/bridges/${encodeURIComponent(sw.nom)}`, { method: 'DELETE' })
        .catch(ignore404);
      await sequelize.query(
        "UPDATE switches SET supprime_le=NOW(3), statut_sync='erreur', modifie_le=NOW(3) WHERE id=:id AND supprime_le IS NULL",
        { replacements: { id: sw.id } },
      );
      return true;
    }
    case 'supprimer_switch': {
      const sw = await switchById(item.cible_id, true);
      await sequelize.query(
        'UPDATE switches SET supprime_le=NULL, modifie_le=NOW(3) WHERE id=:id',
        { replacements: { id: sw.id } },
      );
      await putBridge({ ...sw, supprime_le: null });
      return true;
    }
    case 'creer_lien': {
      const link = await linkById(item.cible_id, true);
      await deleteLink(link);
      await sequelize.query(
        "UPDATE liens SET supprime_le=NOW(3), statut_sync='erreur', modifie_le=NOW(3) WHERE id=:id AND supprime_le IS NULL",
        { replacements: { id: link.id } },
      );
      return true;
    }
    case 'supprimer_lien': {
      const link = await linkById(item.cible_id, true);
      await sequelize.query('UPDATE liens SET supprime_le=NULL, modifie_le=NOW(3) WHERE id=:id', {
        replacements: { id: link.id },
      });
      await putLink({ ...link, supprime_le: null });
      return true;
    }
    case 'supprimer_machine': {
      const [row] = await rows<{ id: string }>('SELECT id FROM machines WHERE id=:id LIMIT 1', {
        id: item.cible_id,
      });
      if (!row) return true;
      await sequelize.query(
        'UPDATE machines SET supprime_le=NULL, modifie_le=NOW(3) WHERE id=:id',
        { replacements: { id: row.id } },
      );
      const machine = await machineById(row.id);
      await putMachine(machine);
      if (p.etat_avant === 'demarree') {
        await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/start`, {
          method: 'POST',
          body: '{}',
        });
        await waitForVm(machine.id, 'running');
      }
      return true;
    }
    case 'modifier_machine': {
      const before = (p.avant ?? {}) as Record<string, unknown>;
      const machine = await machineById(item.cible_id);
      if (p.action === 'rattacher') {
        const previous =
          typeof before.switch_id === 'string' ? await switchById(before.switch_id) : null;
        await sequelize.query('UPDATE machines SET switch_id=:sw, modifie_le=NOW(3) WHERE id=:id', {
          replacements: { sw: previous?.id ?? null, id: machine.id },
        });
        if (previous)
          await infraClient.request(`/vms/${encodeURIComponent(machine.nom)}/attachment`, {
            method: 'PUT',
            body: JSON.stringify({
              bridge: previous.nom,
              port_name: machine.port_ovs ?? `v-${machine.nom}`,
              mac: machine.adresse_mac,
            }),
          });
        else
          await infraClient
            .request(`/vms/${encodeURIComponent(machine.nom)}/attachment`, { method: 'DELETE' })
            .catch(ignore404);
      } else {
        await sequelize.query(
          'UPDATE machines SET vcpu=:vcpu, memoire_mo=:mem, disque_go=:disk, modifie_le=NOW(3) WHERE id=:id',
          {
            replacements: {
              vcpu: Number(before.vcpu ?? machine.vcpu),
              mem: Number(before.memoire_mo ?? machine.memoire_mo),
              disk: Number(before.disque_go ?? machine.disque_go),
              id: machine.id,
            },
          },
        );
        await putMachine(await machineById(machine.id));
      }
      return true;
    }
    default:
      return false;
  }
}

/** Verrous (RG8) : l'élément, plus les switchs voisins afin qu'on ne supprime pas un switch pendant qu'on y branche quelque chose. */
export async function lockTargetsTopology(
  item: TopologyOperation,
): Promise<Array<[string, string]>> {
  const p = params(item);
  const keys: Array<[string, string]> = [];
  if (item.type === 'creer_lien' || item.type === 'supprimer_lien') {
    const link = await linkById(item.cible_id, true);
    keys.push(
      ['liens', link.id],
      ['switches', link.extremite_a_id],
      ['switches', link.extremite_b_id],
    );
  } else if (item.type === 'modifier_machine' && p.action === 'rattacher') {
    keys.push(['machines', item.cible_id], ['switches', String(p.switch_id)]);
    if (typeof (p.avant as { switch_id?: string } | undefined)?.switch_id === 'string')
      keys.push(['switches', (p.avant as { switch_id: string }).switch_id]);
  } else if (item.type === 'supprimer_machine' || item.type === 'modifier_machine')
    keys.push(['machines', item.cible_id]);
  else keys.push(['switches', item.cible_id]);
  return keys;
}
