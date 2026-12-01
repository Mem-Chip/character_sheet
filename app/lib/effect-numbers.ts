/**
 * 卡面上的数叠上身上的效应（CARD-LIVE.md §五）：法师护甲的 AC、力竭的速度、援助术的生命值上限…
 *
 * 和战斗页用同一个算法：把这张卡放进一场只有他自己的临时遭遇，带上身上的效应，读 effectiveView。
 * 静态管线（人物卡计算）本身不读效应，算的是「没有任何效应时」的数，进战斗用的也是那份，所以效应只叠一次。
 * 灵光这类要别人在场的效应算不进来（遭遇外本来就没人在旁边）。
 */
import { carriedEffectsOf, combatantFromSheet } from '../../src/bridge/from-sheet';
import { Session, createEncounter } from '../../src/combat';
import type { CharData, Json } from '../../src/sheet';
import type { Engine } from './engine';

/** 叠了效应之后的数：[卡上的, 叠了之后的] */
export interface EffectNumbers {
  ac?: [number, number];
  speed?: [number, number];
  hpMax?: [number, number];
  dc?: [number, number];
  /** 起作用的效应名（悬停提示用） */
  names: string[];
}

/** 返回把 AC / 速度 / 生命值上限 / 法术 DC 换成叠了效应之后的 sheet 副本（`_fx` 记着原来的数）；身上没效应就原样返回 */
export function withEffectNumbers(engine: Engine, char: CharData, sheet: Json): Json {
  const list = char.effects || [];
  if (!list.length) return sheet;
  try {
    const s = new Session(createEncounter('card'), { rules: engine.rules, diceFor: () => ({ id: 'confirm', roll: () => null }) });
    const r = s.dispatch({ type: 'addCombatant', combatant: combatantFromSheet(engine.env, char, sheet, { id: 'me' }), effects: carriedEffectsOf(char, 'me') });
    if (r.status !== 'done') return sheet;
    const v = s.view('me');
    const out: Json = { ...sheet };
    const fx: EffectNumbers = { names: list.map((e: { name: string }) => e.name) };
    if (v.ac !== sheet.ac) { fx.ac = [sheet.ac, v.ac]; out.ac = v.ac; }
    if (v.speed !== sheet.speed) { fx.speed = [sheet.speed, v.speed]; out.speed = v.speed; }
    if (v.hpMax !== sheet.hpMax) { fx.hpMax = [sheet.hpMax, v.hpMax]; out.hpMax = v.hpMax; }
    if (sheet.spell?.dc != null && v.spell && v.spell.dc !== sheet.spell.dc) { fx.dc = [sheet.spell.dc, v.spell.dc]; out.spell = { ...sheet.spell, dc: v.spell.dc }; }
    out._fx = fx;
    return out;
  } catch (e) {
    console.warn('叠效应算不出来，卡面先显示不含效应的数', e);
    return sheet;
  }
}

/** 悬停提示：「卡上 12，效应后 15（法师护甲）」 */
export function fxTitle(fx: EffectNumbers | undefined, k: 'ac' | 'speed' | 'hpMax' | 'dc'): string | undefined {
  const p = fx?.[k];
  return p ? `不算效应是 ${p[0]}，现在 ${p[1]}（身上的效应：${fx!.names.join('、')}）` : undefined;
}
