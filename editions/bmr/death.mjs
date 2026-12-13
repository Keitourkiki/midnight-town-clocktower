// 假死者第二次被杀时直接真死。刺客可穿透免死，但不能跳过第一次假死。
export function bmrDeathOutcome(state, { assassin = false } = {}) {
  if (state.trulyDead) return { outcome: 'none', consumedFoolAbility: false };
  if (!state.feigning) {
    if (!assassin && (state.sailorSelfHealthy || state.protectedByTeaLady || state.protectedByInnkeeper)) {
      return { outcome: 'saved', consumedFoolAbility: false };
    }
    if (state.zombuulHealthyUnfed) return { outcome: 'feign', consumedFoolAbility: false };
    if (!assassin && state.foolHealthyUnused) return { outcome: 'saved', consumedFoolAbility: true };
  }
  return { outcome: 'death', consumedFoolAbility: false };
}
