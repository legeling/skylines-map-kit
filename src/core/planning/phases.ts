import type { MapPlan, Phase } from '../../types/planner';
import { derivePlanGeometry, districtGroups, type PlanGeometry } from '../plan-geometry';
import { metresPerUnit } from '../scale';
import { units } from './analyze';

export const PHASES = Object.freeze([1, 2, 3, 4] as const);

/**
 * 未标期的既有设施始终作为参考，不能把旧工程误判为一期。
 * @throws 无。
 */
export function visibleAtPhase(phase: Phase | undefined, through?: Phase): boolean {
  return through === undefined || phase === undefined || phase <= through;
}

/**
 * 检查全部六类要素，供界面决定是否显示分期控件。
 * @throws 无。
 */
export function hasPhasing(plan: MapPlan): boolean {
  return [
    plan.roads,
    plan.interchanges,
    plan.zones,
    plan.landmarks ?? [],
    plan.transit,
    plan.notes,
  ].some((items) => items.some((item) => item.phase !== undefined));
}

/**
 * 先固定全图锚点、切线及匝道，再筛选可见图元，避免提前删除远期接入路改变本期线形。
 * @throws 派生道路几何失败时透传原始错误。
 */
export function geometryAtPhase(
  plan: MapPlan & { maxPhase?: Phase },
  through: Phase | undefined = plan.maxPhase,
): PlanGeometry {
  const full = derivePlanGeometry(plan);
  if (through === undefined) {
    return full;
  }
  const visible = (item: { phase?: Phase }): boolean => visibleAtPhase(item.phase, through);
  return {
    ...full,
    roads: full.roads.filter(visible),
    interchanges: full.interchanges.filter(visible),
    junctions: full.junctions.filter((j) => visible(j.node)),
    zones: full.zones.filter(visible),
    transit: full.transit.filter(visible),
    landmarks: full.landmarks?.filter(visible),
    notes: full.notes.filter(visible),
  };
}

interface PhaseTotals {
  roadKm: number;
  logicalDistricts: number;
  facilities: number;
  transitLines: number;
}

/**
 * 分片首次出现才记为新增片区，未指定期次的总览只计累计值。
 * @throws 派生道路几何失败时透传原始错误。
 */
export function summarizePhase(
  plan: MapPlan,
  through?: Phase,
): { added: PhaseTotals; cumulative: PhaseTotals } {
  const geometry = geometryAtPhase(plan, through);
  const groups = districtGroups(geometry.zones);
  const count = (added: boolean): PhaseTotals => {
    const include = (item: { phase?: Phase }): boolean =>
      !added || (through !== undefined && item.phase === through);
    return {
      roadKm:
        (geometry.roads
          .filter(include)
          .reduce((sum, road) => sum + road.points.at(-1)!.distance, 0) *
          metresPerUnit(plan)) /
        units.metresPerKm,
      logicalDistricts: groups.filter((group) => group.every(include)).length,
      facilities: geometry.landmarks?.filter(include).length ?? 0,
      transitLines: geometry.transit.filter(include).length,
    };
  };
  return { added: count(true), cumulative: count(false) };
}
