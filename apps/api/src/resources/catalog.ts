/**
 * Catalogue des ressources annexes que la plateforme sait vérifier, installer et configurer.
 * Il est la SEULE source de ce que le service privilégié peut exécuter : l'API ne lui transmet jamais qu'un identifiant
 * de ressource, jamais une commande, un paquet ou une adresse.
 */
export type Check =
  | { kind: 'kvm' }
  | { kind: 'command'; name: string }
  | { kind: 'service'; unit: string }
  | { kind: 'file'; path: string; min_bytes?: number }
  | { kind: 'disk'; path: string; min_gib: number }
  | { kind: 'memory'; min_gib: number };

/** Scripts d'installation fournis par le paquet (dossier `scripts/real`) : liste fermée. */
export const SCRIPTS = ['install-ovs.sh', 'install-libvirt.sh'] as const;
export type ScriptName = (typeof SCRIPTS)[number];

export type Step =
  | { kind: 'apt'; packages: readonly string[] }
  | { kind: 'service'; unit: string; action: 'enable-now' | 'restart' }
  | { kind: 'script'; name: ScriptName }
  | { kind: 'mkdir'; path: string }
  | {
      kind: 'download';
      url: string;
      checksum_url: string;
      checksum_name: string;
      dest: string;
      algo: 'sha512' | 'sha256';
    };

export type Category = 'materiel' | 'logiciel' | 'service' | 'image';
export type ResourceDef = {
  id: string;
  nom: string;
  categorie: Category;
  description: string;
  /** Nécessaire au fonctionnement du mode réel (sinon : facultatif). */
  requis: boolean;
  depend: readonly string[];
  verifier: readonly Check[];
  /** Vide : la ressource ne s'installe pas automatiquement (voir `manuel`). */
  installer: readonly Step[];
  manuel?: string;
  /** Unité systemd que l'administrateur peut redémarrer depuis l'interface. */
  unite?: string;
};

export const IMAGES_DIR = '/var/lib/sdn/images';

export const CATALOG: readonly ResourceDef[] = [
  {
    id: 'kvm',
    nom: 'Virtualisation matérielle (KVM)',
    categorie: 'materiel',
    requis: true,
    depend: [],
    description:
      'Processeur compatible VT-x/AMD-V et périphérique /dev/kvm : sans lui, les machines virtuelles seraient émulées, trop lentes.',
    verifier: [{ kind: 'kvm' }],
    installer: [],
    manuel:
      'Activer la virtualisation (VT-x / AMD-V) dans le BIOS de l’hôte, ou la virtualisation imbriquée si l’hôte est une machine virtuelle, puis redémarrer l’hôte.',
  },
  {
    id: 'memoire',
    nom: 'Mémoire vive (8 Gio)',
    categorie: 'materiel',
    requis: true,
    depend: [],
    description: 'Mémoire minimale conseillée pour la plateforme et quelques machines virtuelles.',
    verifier: [{ kind: 'memory', min_gib: 7 }],
    installer: [],
    manuel: 'Ajouter de la mémoire à l’hôte ou réduire le nombre de machines simultanées.',
  },
  {
    id: 'disque',
    nom: 'Espace disque (20 Gio libres)',
    categorie: 'materiel',
    requis: true,
    depend: [],
    description: 'Espace nécessaire aux images et aux disques des machines (/var/lib/sdn).',
    verifier: [{ kind: 'disk', path: '/var/lib', min_gib: 20 }],
    installer: [],
    manuel: 'Libérer de l’espace sur /var/lib ou y monter un disque plus grand.',
  },
  {
    id: 'ovs',
    nom: 'Open vSwitch',
    categorie: 'logiciel',
    requis: true,
    depend: [],
    description: 'Commutateur virtuel piloté par le contrôleur OpenFlow.',
    unite: 'openvswitch-switch',
    verifier: [
      { kind: 'command', name: 'ovs-vsctl' },
      { kind: 'service', unit: 'openvswitch-switch' },
    ],
    installer: [
      { kind: 'script', name: 'install-ovs.sh' },
      { kind: 'service', unit: 'openvswitch-switch', action: 'enable-now' },
    ],
  },
  {
    id: 'libvirt',
    nom: 'libvirt et QEMU',
    categorie: 'logiciel',
    requis: true,
    depend: [],
    description: 'Gestion des machines virtuelles.',
    unite: 'libvirtd',
    verifier: [
      { kind: 'command', name: 'virsh' },
      { kind: 'command', name: 'qemu-img' },
      { kind: 'service', unit: 'libvirtd' },
    ],
    installer: [
      { kind: 'script', name: 'install-libvirt.sh' },
      { kind: 'service', unit: 'libvirtd', action: 'enable-now' },
    ],
  },
  {
    id: 'iperf3',
    nom: 'iperf3 (mesures de débit)',
    categorie: 'logiciel',
    requis: false,
    depend: [],
    description: 'Outil de mesure de débit utilisé par les tests de performance.',
    verifier: [{ kind: 'command', name: 'iperf3' }],
    installer: [{ kind: 'apt', packages: ['iperf3'] }],
  },
  {
    id: 'controleur',
    nom: 'Contrôleur OpenFlow',
    categorie: 'service',
    requis: true,
    depend: ['ovs'],
    unite: 'sdn-controller',
    description: 'Contrôleur os-ken qui programme les règles de circulation.',
    verifier: [{ kind: 'service', unit: 'sdn-controller' }],
    installer: [{ kind: 'service', unit: 'sdn-controller', action: 'enable-now' }],
  },
  {
    id: 'agent',
    nom: 'Agent d’infrastructure',
    categorie: 'service',
    requis: true,
    depend: ['ovs', 'libvirt'],
    unite: 'sdn-agent',
    description: 'Agent qui pilote libvirt et Open vSwitch.',
    verifier: [{ kind: 'service', unit: 'sdn-agent' }],
    installer: [{ kind: 'service', unit: 'sdn-agent', action: 'enable-now' }],
  },
  {
    id: 'dossier-images',
    nom: 'Dossier des images',
    categorie: 'image',
    requis: true,
    depend: ['libvirt'],
    description: 'Emplacement des images de machines et des disques.',
    verifier: [{ kind: 'file', path: IMAGES_DIR }],
    installer: [{ kind: 'mkdir', path: IMAGES_DIR }],
  },
  {
    id: 'image-debian12',
    nom: 'Image Debian 12 (cloud)',
    categorie: 'image',
    requis: true,
    depend: ['dossier-images', 'disque'],
    description:
      'Image qcow2 officielle Debian 12 pour créer des machines ; l’empreinte est vérifiée à partir du fichier SHA512SUMS du même site.',
    verifier: [{ kind: 'file', path: `${IMAGES_DIR}/debian-12.qcow2`, min_bytes: 100_000_000 }],
    installer: [
      {
        kind: 'download',
        url: 'https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2',
        checksum_url: 'https://cloud.debian.org/images/cloud/bookworm/latest/SHA512SUMS',
        checksum_name: 'debian-12-genericcloud-amd64.qcow2',
        dest: `${IMAGES_DIR}/debian-12.qcow2`,
        algo: 'sha512',
      },
    ],
  },
];

export const byId = (id: string): ResourceDef | undefined => CATALOG.find((item) => item.id === id);
/** Unités systemd redémarrables depuis l'interface : celles du catalogue, rien d'autre. */
export const RESTARTABLE_UNITS: readonly string[] = [
  ...new Set(CATALOG.flatMap((item) => (item.unite ? [item.unite] : []))),
];
