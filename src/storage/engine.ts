export const GRID_COLS = 10;
export const GRID_ROWS = 6;
export const MAX_LAYER = 100; // technical input bound, not a physical safety limit
export type SelectorType = "code" | "group" | "all";
export type RuleKind = "same_cell" | "adjacent" | "stack" | "distance" | "group";
export type Severity = "block" | "warning";
export type Grid={cols:number;rows:number};
export const DEFAULT_GRID:Grid={cols:GRID_COLS,rows:GRID_ROWS};
export interface CatalogEntry {
  code: string;
  description: string;
  color: string;
  wasteGroup: string | null;
  name?:string;
  hazard?:string;
  disposalDays?:number|null;
  hasImage?:boolean;
}
export interface RuleInput {
  name: string;
  description: string;
  sourceType: SelectorType;
  sourceValue: string;
  targetType: SelectorType;
  targetValue: string;
  kind: RuleKind;
  distanceCells: number | null;
  severity: Severity;
  active: boolean;
}
export interface Rule extends RuleInput { id: number; version: number; updatedAt?: string }
export interface Bag {
  id: number;
  code: string;
  description: string;
  eerCode: string | null;
  color: string | null;
  positionX: number;
  positionY: number;
  positionZ: number;
  weightKg?:number|null;
  sizeClass?:string|null;
  packagingDate?:string|null;
  operatorName?:string|null;
  notes?:string|null;
}
export interface Violation {
  key: string;
  ruleId: number | null;
  ruleName: string;
  severity: Severity;
  bagIds: number[];
  message: string;
}
const normalize = (s: string) => s.trim().toUpperCase();
export const normalizeCode = normalize;
const sameCell = (a: Bag, b: Bag) => a.positionX === b.positionX && a.positionY === b.positionY;
const nearby = (a: Bag, b: Bag) => Math.max(Math.abs(a.positionX-b.positionX), Math.abs(a.positionY-b.positionY)) <= 1;
const location = (b: Bag) => `(${b.positionX+1}, ${b.positionY+1}, livello ${b.positionZ})`;
export function evaluate(bags: Bag[], catalog: CatalogEntry[], rules: Rule[], grid:Grid=DEFAULT_GRID): Violation[] {
  const out: Violation[] = [];
  const byCode = new Map(catalog.map(c => [normalize(c.code), c]));
  const cells = new Map<string, Bag[]>();
  const add = (key: string, ruleName: string, severity: Severity, bagIds: number[], message: string, ruleId: number | null = null) =>
    out.push({ key, ruleId, ruleName, severity, bagIds, message });
  for (const b of bags) {
    if (!Number.isInteger(b.positionX) || !Number.isInteger(b.positionY) || !Number.isInteger(b.positionZ) ||
      b.positionX < 0 || b.positionX >= grid.cols || b.positionY < 0 || b.positionY >= grid.rows || b.positionZ < 1 || b.positionZ > MAX_LAYER)
      add(`bounds:${b.id}`, "Posizione fuori griglia", "block", [b.id], `${b.code}: posizione non rappresentabile.`);
    const key = `${b.positionX}:${b.positionY}`;
    const cell = cells.get(key) ?? [];
    cell.push(b);
    cells.set(key, cell);
    if (!b.eerCode || !byCode.has(normalize(b.eerCode)))
      add(`catalog:${b.id}`, "Codice non censito", "warning", [b.id], `${b.code}: codice rifiuto non presente nella legenda.`);
  }
  for (const cell of cells.values()) {
    const layers = new Map<number, Bag[]>();
    for (const b of cell) {
      const current = layers.get(b.positionZ) ?? [];
      current.push(b);
      layers.set(b.positionZ, current);
    }
    for (const group of layers.values()) {
      if (group.length > 1) for (let i=0;i<group.length;i++) for (let j=i+1;j<group.length;j++) {
        const ids = [group[i].id, group[j].id].sort((a,b)=>a-b);
        add(`overlap:${ids.join(":")}`, "Volume già occupato", "block", ids, `${group[i].code} e ${group[j].code} occupano lo stesso livello.`);
      }
    }
    for (const b of cell) if (b.positionZ > 1 && !layers.has(b.positionZ-1))
      add(`support:${b.id}`, "Strato senza supporto", "block", [b.id], `${b.code} non ha un sacco al livello sottostante.`);
  }
  function matches(b: Bag, type: SelectorType, value: string) {
    if (type === "all") return true;
    if (!b.eerCode) return false;
    if (type === "code") return normalize(b.eerCode) === normalize(value);
    return normalize(byCode.get(normalize(b.eerCode))?.wasteGroup ?? "") === normalize(value);
  }
  for (const rule of rules.filter(r=>r.active)) {
    const sources = bags.filter(b=>matches(b,rule.sourceType,rule.sourceValue));
    const targets = bags.filter(b=>matches(b,rule.targetType,rule.targetValue));
    const seen = new Set<string>();
    for (const a of sources) {
      const others = targets.filter(b=>b.id!==a.id);
      if (rule.kind === "group") {
        // Directional: if other matching target bags exist, each source must be in their cell or a neighbouring cell.
        if (others.length && !others.some(b=>nearby(a,b)))
          add(`rule:${rule.id}:group:${a.id}`, rule.name, rule.severity,[a.id],`${a.code} ${location(a)} non è vicino ad alcun rifiuto del gruppo richiesto.`,rule.id);
        continue;
      }
      for (const b of others) {
        const d = Math.hypot(a.positionX-b.positionX,a.positionY-b.positionY);
        const conflict = rule.kind==="same_cell" ? sameCell(a,b)
          : rule.kind==="adjacent" ? nearby(a,b)
          : rule.kind==="stack" ? sameCell(a,b) && Math.abs(a.positionZ-b.positionZ)===1
          : d < Number(rule.distanceCells);
        if (!conflict) continue;
        const ids = [a.id,b.id].sort((x,y)=>x-y);
        const key = `rule:${rule.id}:${ids.join(":")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        add(key,rule.name,rule.severity,ids,`${a.code} ${location(a)} e ${b.code} ${location(b)} violano la regola.`,rule.id);
      }
    }
  }
  return out;
}
export function newBlockingViolations(before: Violation[], after: Violation[], changedBagId?: number) {
  const prior = new Set(before.filter(v=>v.severity==="block").map(v=>v.key));
  return after.filter(v=>v.severity==="block" && (!prior.has(v.key) || (changedBagId!==undefined && v.bagIds.includes(changedBagId))));
}
