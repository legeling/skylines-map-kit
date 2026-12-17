import type { GameVersion } from '../../types/planner';
export interface Location {
  id: string;
  city: string;
  subtitle: string;
  latin: string;
  tag: string;
  lat: number;
  lon: number;
  game: GameVersion;
  water: number;
  difficulty: '入门' | '进阶' | '挑战';
  intro: string;
  first: string;
}
export const locations = [
  {
    id: 'xiamen',
    city: '厦门',
    subtitle: '鹭岛海湾',
    latin: 'XIAMEN',
    tag: '海岛',
    lat: 24.487,
    lon: 118.105,
    game: 'cs2',
    water: 0,
    difficulty: '入门',
    intro: '沿内湾串起车站与商圈，让货车从北港直接出岛。南岸的沙滩和山脊留给慢行道。',
    first: '先接通北港和西侧主干道，再沿内湾布置第一片住宅。',
  },
  {
    id: 'chongqing',
    city: '重庆',
    subtitle: '两江山城',
    latin: 'CHONGQING',
    tag: '山地',
    lat: 29.566,
    lon: 106.559,
    game: 'cs2',
    water: 155,
    difficulty: '挑战',
    intro: '用两座客运桥串联三片台地。货运绕开半岛，陡坡上的街区交给轨道接驳。',
    first: '先选定两岸的桥头，再沿等高线调整引桥。过江交通不要全压在半岛尖端。',
  },
  {
    id: 'hangzhou',
    city: '杭州',
    subtitle: '西湖与钱塘',
    latin: 'HANGZHOU',
    tag: '湖泊',
    lat: 30.236,
    lon: 120.154,
    game: 'cs2',
    water: 3,
    difficulty: '入门',
    intro: '把换乘和商务区放在湖东平原。穿城车辆走东侧通道，湖岸留一圈连续的公共空间。',
    first: '先铺湖东走廊，留出滨水步道，再向东南隔江发展。',
  },
  {
    id: 'hongkong',
    city: '香港',
    subtitle: '维港双岸',
    latin: 'HONG KONG',
    tag: '海峡',
    lat: 22.301,
    lon: 114.178,
    game: 'cs2',
    water: 0,
    difficulty: '挑战',
    intro: '在山海之间做一座紧凑的双城。通勤客流靠轨道和轮渡，两条过海通道分担车流。',
    first: '沿九龙的平地开局，保留海港视线，再到对岸设置换乘点。',
  },
  {
    id: 'kobe',
    city: '神户',
    subtitle: '六甲山麓',
    latin: 'KOBE',
    tag: '港口',
    lat: 34.681,
    lon: 135.202,
    game: 'cs1',
    water: 0,
    difficulty: '进阶',
    intro: '在狭长海岸铺开平行的山脚生活轴和港口货运轴。两条进岛线分别服务居民与港区。',
    first: '从山麓的东西向走廊开工，港岛桥头给集卡留出独立进出车道。',
  },
  {
    id: 'seattle',
    city: '西雅图',
    subtitle: '双湖都会',
    latin: 'SEATTLE',
    tag: '湖湾',
    lat: 47.617,
    lon: -122.324,
    game: 'cs1',
    water: 1,
    difficulty: '进阶',
    intro: '用南北骨架连接海湾和双湖。跨湖桥落在不同干道上，避开市中心密集路口。',
    first: '先在两湖西侧建立走廊，码头朝南接高速，把跨湖通勤分到两条线路。',
  },
] as const satisfies readonly Location[];
export type LocationId = (typeof locations)[number]['id'];
export function locationFor(id: string): Location | undefined {
  return locations.find((l) => l.id === id);
}
