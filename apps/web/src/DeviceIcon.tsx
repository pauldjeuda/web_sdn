import { useId } from 'react';
import type { MachineModel } from './topology-layout';

export type DeviceKind = 'switch' | MachineModel | 'cable';
type P3 = [number, number, number];
/** Projection isométrique : x vers la droite, y vers l'avant, z vers le haut. */
const iso = ([x, y, z]: P3): string =>
  `${((x - y) * 0.866).toFixed(1)},${((x + y) * 0.5 - z).toFixed(1)}`;
const path = (points: P3[]): string => points.map(iso).join(' ');

type Tone = { top: [string, string]; front: [string, string]; side: [string, string] };
const TONES: Record<'dark' | 'cream' | 'taupe' | 'yellow', Tone> = {
  dark: {
    top: ['#5a5d69', '#3d3f49'],
    front: ['#33353e', '#1e2027'],
    side: ['#24262d', '#14151a'],
  },
  cream: {
    top: ['#ffffff', '#ece6dc'],
    front: ['#efe9df', '#cfc6b8'],
    side: ['#d6cdbf', '#b3a896'],
  },
  taupe: {
    top: ['#e2d8c9', '#c9bca8'],
    front: ['#c7baa6', '#a29580'],
    side: ['#ab9e89', '#857963'],
  },
  yellow: {
    top: ['#ffe88a', '#ffd23a'],
    front: ['#ffcf2e', '#e8a90c'],
    side: ['#e5a70d', '#b9820a'],
  },
};

function Defs({ id }: { id: string }): React.JSX.Element {
  return (
    <defs>
      {Object.entries(TONES).flatMap(([name, tone]) =>
        (['top', 'front', 'side'] as const).map((face) => (
          <linearGradient
            key={`${name}-${face}`}
            id={`${id}-${name}-${face}`}
            x1="0"
            y1="0"
            x2={face === 'top' ? '1' : '0'}
            y2="1"
          >
            <stop offset="0" stopColor={tone[face][0]} />
            <stop offset="1" stopColor={tone[face][1]} />
          </linearGradient>
        )),
      )}
      <linearGradient id={`${id}-screen`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#3c4a63" />
        <stop offset="1" stopColor="#12151d" />
      </linearGradient>
      <radialGradient id={`${id}-shadow`}>
        <stop offset="0" stopColor="#3a3024" stopOpacity=".42" />
        <stop offset="1" stopColor="#3a3024" stopOpacity="0" />
      </radialGradient>
    </defs>
  );
}
/** Pavé aux arêtes adoucies : trois faces visibles, plus un filet de lumière sur l'arête avant. */
function Box({
  id,
  tone,
  at,
  size,
}: {
  id: string;
  tone: keyof typeof TONES;
  at: P3;
  size: P3;
}): React.JSX.Element {
  const [x, y, z] = at;
  const [w, d, h] = size;
  const X = x + w;
  const Y = y + d;
  const Z = z + h;
  const face = (name: string, points: P3[]): React.JSX.Element => (
    <polygon
      points={path(points)}
      fill={`url(#${id}-${tone}-${name})`}
      stroke={`url(#${id}-${tone}-${name})`}
      strokeWidth="2.4"
      strokeLinejoin="round"
    />
  );
  return (
    <g>
      {face('side', [
        [X, Y, z],
        [X, y, z],
        [X, y, Z],
        [X, Y, Z],
      ])}
      {face('front', [
        [x, Y, z],
        [X, Y, z],
        [X, Y, Z],
        [x, Y, Z],
      ])}
      {face('top', [
        [x, y, Z],
        [X, y, Z],
        [X, Y, Z],
        [x, Y, Z],
      ])}
      <polyline
        points={path([
          [x, Y, Z],
          [X, Y, Z],
          [X, y, Z],
        ])}
        fill="none"
        stroke="#fff"
        strokeOpacity={tone === 'dark' ? 0.3 : 0.75}
        strokeWidth="1"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </g>
  );
}
const onFront = (y: number, x0: number, z0: number, x1: number, z1: number): string =>
  path([
    [x0, y, z0],
    [x1, y, z0],
    [x1, y, z1],
    [x0, y, z1],
  ]);
const onTop = (z: number, points: Array<[number, number]>): string =>
  path(points.map(([x, y]): P3 => [x, y, z]));

const LED = { on: '#3ddc84', off: '#8d877d', error: '#ff5b45' };
export type DeviceState = keyof typeof LED;

function SwitchShape({ id, led }: { id: string; led: string }): React.JSX.Element {
  // Flèches croisées sur le dessus : le symbole habituel du switch.
  const arrow = (y: number, right: boolean): string => {
    const [a, b, t] = right ? [20, 60, 74] : [74, 34, 20];
    return onTop(20, [
      [a, y - 2],
      [b, y - 2],
      [b, y - 6],
      [t, y],
      [b, y + 6],
      [b, y + 2],
      [a, y + 2],
    ]);
  };
  return (
    <>
      <Box id={id} tone="dark" at={[0, 0, 0]} size={[94, 62, 20]} />
      {[10, 24, 38, 52].map((y, index) => (
        <polygon
          key={y}
          points={arrow(y, index % 2 === 0)}
          fill={index % 2 === 0 ? '#ffd23a' : '#fffaf0'}
        />
      ))}
      {Array.from({ length: 8 }, (_, index) => (
        <g key={index}>
          <polygon
            points={onFront(62, 7 + index * 8.6, 5, 13.4 + index * 8.6, 13)}
            fill="#0b0c10"
            stroke="#6d707c"
            strokeWidth=".7"
          />
          <polygon
            points={onFront(62, 8 + index * 8.6, 14.8, 10.6 + index * 8.6, 16.4)}
            fill={led}
          />
        </g>
      ))}
      <polygon points={onFront(62, 80, 5, 89, 13)} fill="#ffd23a" />
    </>
  );
}
function PcShape({ id, led }: { id: string; led: string }): React.JSX.Element {
  return (
    <>
      <Box id={id} tone="taupe" at={[14, 8, 0]} size={[44, 26, 3]} />
      <Box id={id} tone="taupe" at={[30, 16, 3]} size={[12, 7, 16]} />
      <Box id={id} tone="cream" at={[0, 14, 17]} size={[74, 8, 48]} />
      <polygon points={onFront(22, 4, 23, 70, 61)} fill={`url(#${id}-screen)`} />
      <polygon points={onFront(22, 10, 51, 34, 54)} fill="#ffd23a" />
      <polygon points={onFront(22, 10, 43, 50, 46)} fill="#fff" fillOpacity=".55" />
      <polygon points={onFront(22, 10, 35, 42, 38)} fill="#fff" fillOpacity=".35" />
      <polygon points={onFront(22, 64, 18.6, 69, 21)} fill={led} />
      <Box id={id} tone="cream" at={[4, 44, 0]} size={[60, 20, 4]} />
      {[48, 53, 58].map((y) => (
        <polygon
          key={y}
          points={onTop(4, [
            [8, y],
            [60, y],
            [60, y + 3],
            [8, y + 3],
          ])}
          fill="#a99c87"
        />
      ))}
    </>
  );
}
function LaptopShape({ id, led }: { id: string; led: string }): React.JSX.Element {
  return (
    <>
      <Box id={id} tone="cream" at={[0, 0, 4]} size={[78, 4, 50]} />
      <polygon points={onFront(4, 4, 11, 74, 50)} fill={`url(#${id}-screen)`} />
      <polygon points={onFront(4, 11, 40, 36, 43)} fill="#ffd23a" />
      <polygon points={onFront(4, 11, 32, 54, 35)} fill="#fff" fillOpacity=".5" />
      <Box id={id} tone="cream" at={[0, 6, 0]} size={[78, 50, 5]} />
      {[12, 18, 24].map((y) => (
        <polygon
          key={y}
          points={onTop(5, [
            [7, y],
            [71, y],
            [71, y + 4],
            [7, y + 4],
          ])}
          fill="#a99c87"
        />
      ))}
      <polygon
        points={onTop(5, [
          [28, 34],
          [50, 34],
          [50, 48],
          [28, 48],
        ])}
        fill="#c9bfae"
      />
      <polygon points={onFront(56, 66, 1.4, 72, 3.6)} fill={led} />
    </>
  );
}
function ServerShape({ id, led }: { id: string; led: string }): React.JSX.Element {
  return (
    <>
      <Box id={id} tone="dark" at={[0, 0, 0]} size={[52, 56, 84]} />
      {[8, 26, 44, 62].map((z, index) => (
        <g key={z}>
          <polygon
            points={onFront(56, 5, z, 47, z + 14)}
            fill="#4a4d59"
            stroke="#0f1014"
            strokeWidth="1"
            strokeLinejoin="round"
          />
          <polygon
            points={onFront(56, 9, z + 5, 30, z + 9)}
            fill={index === 3 ? '#ffd23a' : '#16171c'}
          />
          <polygon points={onFront(56, 38, z + 5, 42, z + 9)} fill={led} />
        </g>
      ))}
      <polygon
        points={onTop(84, [
          [8, 8],
          [44, 8],
          [44, 48],
          [8, 48],
        ])}
        fill="#fff"
        fillOpacity=".07"
      />
    </>
  );
}
function CableShape({ id }: { id: string }): React.JSX.Element {
  return (
    <>
      <path
        d="M -34 42 C -4 78, 8 4, 44 26"
        fill="none"
        stroke="#b9820a"
        strokeWidth="11"
        strokeLinecap="round"
        transform="translate(0 3)"
      />
      <path
        d="M -34 42 C -4 78, 8 4, 44 26"
        fill="none"
        stroke="#ffd23a"
        strokeWidth="10"
        strokeLinecap="round"
      />
      <path
        d="M -34 39 C -4 74, 8 1, 44 23"
        fill="none"
        stroke="#fff3bf"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <g transform="translate(-44 18)">
        <Box id={id} tone="cream" at={[0, 0, 0]} size={[16, 20, 13]} />
      </g>
      <g transform="translate(44 4)">
        <Box id={id} tone="cream" at={[0, 0, 0]} size={[16, 20, 13]} />
      </g>
    </>
  );
}
const FRAME: Record<DeviceKind, { box: string; shadow: [number, number, number, number] }> = {
  switch: { box: '-62 -30 152 118', shadow: [14, 52, 70, 30] },
  poste: { box: '-62 -62 146 118', shadow: [10, 34, 66, 27] },
  ordinateur: { box: '-66 -66 146 122', shadow: [6, 38, 62, 26] },
  serveur: { box: '-76 -94 152 154', shadow: [0, 34, 60, 27] },
  cable: { box: '-72 -14 152 100', shadow: [4, 60, 62, 18] },
};
/** Icône 3D d'un équipement, dessinée en SVG isométrique (nette à tous les zooms, sans image externe). */
export function DeviceIcon({
  kind,
  state = 'on',
  size = 88,
}: {
  kind: DeviceKind;
  state?: DeviceState;
  size?: number;
}): React.JSX.Element {
  const id = `d${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const frame = FRAME[kind];
  const led = LED[state];
  const [cx, cy, rx, ry] = frame.shadow;
  return (
    <svg
      className={`device-icon device-${kind} is-${state}`}
      viewBox={frame.box}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <Defs id={id} />
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={`url(#${id}-shadow)`} />
      {kind === 'switch' ? (
        <SwitchShape id={id} led={led} />
      ) : kind === 'ordinateur' ? (
        <PcShape id={id} led={led} />
      ) : kind === 'poste' ? (
        <LaptopShape id={id} led={led} />
      ) : kind === 'serveur' ? (
        <ServerShape id={id} led={led} />
      ) : (
        <CableShape id={id} />
      )}
    </svg>
  );
}
